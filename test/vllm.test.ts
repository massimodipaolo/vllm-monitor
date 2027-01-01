import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Metrics, quantile, since } from '../src/collect/prometheus.js';
import { finishedBetween, readMetrics, restarted, spread, totalsSince } from '../src/collect/vllm.js';
import { metricsText, ZERO, type Counters } from './fake.js';

const real = readFileSync(new URL('./metrics.txt', import.meta.url), 'utf8');
const reading = (over: Partial<Counters>, at = 0) => readMetrics(metricsText({ ...ZERO, ...over }), at)!;

describe('Metrics', () => {
  it('reads labels with commas, quotes and braces in them', () => {
    const metrics = new Metrics('a{x="1,{2}",y="say \\"hi\\"\\n"} 4\na{x="other"} 1e+03\nb NaN\n# a comment\nnonsense\n\nc 7 1700000000\nd +Inf');
    expect(metrics.all('a')[0]!.labels).toEqual({ x: '1,{2}', y: 'say "hi"\n' });
    expect([metrics.sum('a'), metrics.sum('a', { x: 'other' }), metrics.mean('a'), metrics.sum('b'), metrics.sum('c'), metrics.sum('d')]).toEqual([1004, 1000, 502, null, 7, Infinity]);
    expect([metrics.sum('absent'), metrics.mean('absent'), metrics.histogram('absent')]).toEqual([null, null, null]);
  });

  it('adds histograms of several engines, and orders their ranges', () => {
    const text = [0, 1].map((engine) => `h_bucket{engine="${engine}",le="+Inf"} 4\nh_bucket{engine="${engine}",le="10.0"} 3\nh_bucket{engine="${engine}",le="2"} 1\nh_sum{engine="${engine}"} 20\nh_count{engine="${engine}"} 4`).join('\n');
    expect(new Metrics(text).histogram('h')).toEqual({ count: 8, sum: 40, buckets: [[2, 2], [10, 6], [Infinity, 8]] });
  });

  it('estimates inside a range, and only tells the bound at both ends', () => {
    const histogram = { count: 10, sum: 0, buckets: [[1, 2], [3, 6], [5, 6], [9, 8], [Infinity, 10]] as [number, number][] };
    expect([0.1, 0.4, 0.8, 0.99].map((share) => quantile(histogram, share))).toEqual([{ value: 1, side: 'below' }, { value: 2 }, { value: 9 }, { value: 9, side: 'above' }]);
    expect(quantile(since(histogram, histogram), 0.5)).toBeNull();
  });
});

describe('readMetrics', () => {
  it('reads what a real vLLM 0.36 published', () => {
    const now = readMetrics(real, 5)!;
    expect(now.names).toEqual(['example/model']);
    expect(now.total).toMatchObject({ requests: 85, refused: 1, preemptions: 0, reasons: { stop: 85, error: 0 } });
    expect(now.total.reused! / now.total.prompt!).toBeGreaterThan(0.9);
    expect(now.total.acceptedAt).toHaveLength(3);
    expect(now.cache).toMatchObject({ tokens: 2_154_139, prefixCaching: true, memoryShare: 0.65 });
    expect(now.cache!.fullRequests).toBeCloseTo(8.217, 3);
    expect(now.asleep).toBe(false);
    expect(now.http.map(({ path }) => path)).not.toContain('/metrics');
    expect(now.steps).toBe(362_524 + 7711);
    expect(spread('ttft', now)).toMatchObject({ count: 85 });
    expect(spread('ttft', now)!.p50!.value).toBeGreaterThan(1000); // in ms
  });

  it('is not fooled by the metrics of another program', () => expect(readMetrics('process_start_time_seconds 5\nhttp_requests_total 3', 0)).toBeNull());

  it('copes with an older vLLM', () => {
    const old = readMetrics('vllm:num_requests_running 1\nvllm:gpu_cache_usage_perc 0.5\nvllm:prefix_cache_hits_total 7\nvllm:cache_config_info{block_size="16",num_gpu_blocks="100",cache_dtype="auto"} 1\nvllm:spec_decode_num_drafts_total 10\nvllm:spec_decode_num_accepted_tokens_per_pos_total{position="0"} 4', 0)!;
    expect(old.queue).toMatchObject({ cacheUsed: 0.5, waiting: null });
    expect(old.total).toMatchObject({ reused: 7, prompt: null, acceptedAt: [0.4] });
    expect(old.cache).toEqual({ tokens: 1600, fullRequests: null, prefixCaching: null, memoryShare: null, dtype: null });
    expect([old.startedAt, old.steps, spread('ttft', old)]).toEqual([null, null, null]);
  });

  it('knows a sleeping engine', () => expect(readMetrics('vllm:num_requests_running 0\nvllm:engine_sleep_state{sleep_state="awake"} 0', 0)!.asleep).toBe(true));
});

describe('between two readings', () => {
  const before = { stop: 3, promptSum: 1000, computedSum: 500, outputSum: 90, reading: 1, writing: 10, total: 12 };

  it('finds the one request that finished', () => {
    const now = reading({ stop: 3, length: 1, promptSum: 9000, computedSum: 1000, outputSum: 191, reading: 1.5, writing: 14, total: 17 }, 77);
    expect(finishedBetween(now, reading(before))).toMatchObject({
      at: 77, count: 1, reason: 'length', prompt: 8000, reused: 7500, output: 101, readingMs: 500, writingMs: 4000, durationMs: 5000, tps: 25, promptTps: 1000, queuedMs: null, maxOutput: null,
    });
  });

  it('averages several, and says when they ended for different reasons', () => {
    const now = reading({ stop: 4, error: 1, promptSum: 3000, computedSum: 700, outputSum: 192, reading: 2, writing: 14, total: 20 });
    expect(finishedBetween(now, reading(before))).toMatchObject({ count: 2, reason: 'mixed', prompt: 1000, reused: 900, output: 51, tps: 25, durationMs: 4000 });
  });

  it('finds none when none finished', () => expect(finishedBetween(reading(before), reading(before))).toBeNull());

  it('takes differences of the totals, and notices a restart', () => {
    const [a, b] = [reading({ stop: 2, prompt: 100, reused: 20, refused: 1 }), reading({ stop: 5, prompt: 400, reused: 290, refused: 3 })];
    expect(totalsSince(b, a)).toMatchObject({ requests: 3, reasons: { stop: 3, length: 0 }, prompt: 300, reused: 270, refused: 2, drafted: null });
    expect(restarted(b, a)).toBe(false);
    expect(restarted(a, b)).toBe(true);
    expect(restarted(reading({ stop: 9, started: 2000 }), b)).toBe(true);
  });
});
