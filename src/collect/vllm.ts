import { fetchJson, fetchText } from '../http.js';
import type { CacheInfo, Estimate, HttpTotal, Model, Num, Queue, RequestRecord, Spread, TimingName, Totals } from '../types.js';
import { Metrics, quantile, since, type Histogram } from './prometheus.js';

/** vLLM's name of each timing, and what turns its unit into ours. */
const HISTOGRAMS: Record<TimingName, [name: string, factor: number]> = {
  ttft: ['vllm:time_to_first_token_seconds', 1000],
  queue: ['vllm:request_queue_time_seconds', 1000],
  reading: ['vllm:request_prefill_time_seconds', 1000],
  writing: ['vllm:request_decode_time_seconds', 1000],
  total: ['vllm:e2e_request_latency_seconds', 1000],
  gap: ['vllm:inter_token_latency_seconds', 1000],
  prompt: ['vllm:request_prompt_tokens', 1],
  output: ['vllm:request_generation_tokens', 1],
};

/** Sums that vLLM raises once, all together, when a request finishes. */
const PER_REQUEST = {
  prompt: 'vllm:request_prompt_tokens_sum',
  computed: 'vllm:request_prefill_kv_computed_tokens_sum',
  output: 'vllm:request_generation_tokens_sum',
  maxOutput: 'vllm:request_params_max_tokens_sum',
  maxOutputs: 'vllm:request_params_max_tokens_count',
  queued: 'vllm:request_queue_time_seconds_sum',
  reading: 'vllm:request_prefill_time_seconds_sum',
  writing: 'vllm:request_decode_time_seconds_sum',
  duration: 'vllm:e2e_request_latency_seconds_sum',
  preemptions: 'vllm:request_num_preemptions_sum',
} as const;

/** One answer of /metrics, reduced to what the monitor uses. Counters run since vLLM started. */
export interface Reading {
  at: number;
  startedAt: Num;
  asleep: boolean;
  names: string[];
  queue: Queue;
  cache: CacheInfo | null;
  total: Totals;
  /** Right and all guesses by position, to take differences of. */
  guesses: { accepted: number[]; drafted: number[] };
  /** Prompt tokens computed so far, those of unfinished prompts included. null when this vLLM does not count them. */
  steps: Num;
  sums: Record<keyof typeof PER_REQUEST, Num>;
  histograms: Partial<Record<TimingName, Histogram>>;
  http: HttpTotal[];
}

const number = (text: string | undefined): Num => {
  const value = Number.parseFloat(text ?? '');
  return Number.isFinite(value) ? value : null;
};

function cacheInfo(metrics: Metrics): CacheInfo | null {
  const engines = metrics.all('vllm:cache_config_info').map(({ labels }) => labels);
  const first = engines[0];
  if (!first) return null;
  const sum = (values: Num[]): Num => (values.every((value) => value !== null) ? values.reduce((a, b) => a! + b!, 0) : null);
  return {
    // Older versions leave the size out. Blocks times their size is the same, except for models that mix several kinds of cache.
    tokens: sum(engines.map((labels) => {
      const [blocks, size] = [number(labels.num_gpu_blocks), number(labels.block_size)];
      return number(labels.kv_cache_size_tokens) ?? (blocks === null || size === null ? null : blocks * size);
    })),
    fullRequests: sum(engines.map((labels) => number(labels.kv_cache_max_concurrency))),
    prefixCaching: first.enable_prefix_caching === undefined ? null : first.enable_prefix_caching === 'True',
    memoryShare: number(first.gpu_memory_utilization),
    dtype: first.cache_dtype && first.cache_dtype !== 'auto' && first.cache_dtype !== 'None' ? first.cache_dtype : null,
  };
}

const positions = (metrics: Metrics, name: string) =>
  Object.entries(metrics.by(name, 'position')).sort(([a], [b]) => Number(a) - Number(b)).map(([, value]) => value);

const shares = (accepted: number[], drafted: number[]) => accepted.map((value, i) => (drafted[i] ? value / drafted[i] : 0));

export function readMetrics(text: string, at: number): Reading | null {
  const metrics = new Metrics(text);
  const running = metrics.sum('vllm:num_requests_running');
  if (running === null) return null; // some other program's metrics
  const reasons = metrics.by('vllm:request_success_total', 'finished_reason');
  const guesses = {
    accepted: positions(metrics, 'vllm:spec_decode_num_accepted_tokens_per_pos_total'),
    drafted: positions(metrics, 'vllm:spec_decode_num_draft_tokens_per_pos_total'),
  };
  // Without the count by position every draft is as long as the configured one, so the number of drafts stands for each.
  if (!guesses.drafted.length) guesses.drafted = guesses.accepted.map(() => metrics.sum('vllm:spec_decode_num_drafts_total') ?? 0);
  const startedAt = metrics.sum('process_start_time_seconds');
  const http = metrics.all('http_requests_total')
    .map(({ labels, value }): HttpTotal => ({ method: labels.method ?? '', path: labels.handler ?? '', status: labels.status ?? '', count: value }))
    .filter(({ path }) => path !== '/metrics' && path !== 'none')
    .sort((a, b) => b.count - a.count);
  return {
    at,
    startedAt: startedAt === null ? null : startedAt * 1000,
    asleep: metrics.sum('vllm:engine_sleep_state', { sleep_state: 'awake' }) === 0,
    names: [...new Set(metrics.all('vllm:num_requests_running').flatMap(({ labels }) => labels.model_name ?? []))],
    queue: {
      running,
      waiting: metrics.sum('vllm:num_requests_waiting'),
      waitingBy: metrics.by('vllm:num_requests_waiting_by_reason', 'reason'),
      cacheUsed: metrics.mean('vllm:kv_cache_usage_perc') ?? metrics.mean('vllm:gpu_cache_usage_perc'), // the second is its old name
    },
    cache: cacheInfo(metrics),
    total: {
      requests: Object.values(reasons).reduce((a, b) => a + b, 0),
      reasons,
      refused: http.filter(({ method, status }) => method === 'POST' && /^[45]/.test(status)).reduce((sum, { count }) => sum + count, 0),
      prompt: metrics.sum('vllm:prompt_tokens_total'),
      reused: metrics.sum('vllm:prompt_tokens_cached_total') ?? metrics.sum('vllm:prefix_cache_hits_total'),
      output: metrics.sum('vllm:generation_tokens_total'),
      preemptions: metrics.sum('vllm:num_preemptions_total'),
      drafted: metrics.sum('vllm:spec_decode_num_draft_tokens_total'),
      accepted: metrics.sum('vllm:spec_decode_num_accepted_tokens_total'),
      acceptedAt: shares(guesses.accepted, guesses.drafted),
    },
    guesses,
    steps: metrics.sum('vllm:cudagraph_step_tokens_sum', { batch: 'prefill' }),
    sums: Object.fromEntries(Object.entries(PER_REQUEST).map(([key, name]) => [key, metrics.sum(name)])) as Reading['sums'],
    histograms: Object.fromEntries(Object.entries(HISTOGRAMS).map(([key, [name]]) => [key, metrics.histogram(name) ?? undefined])),
    http,
  };
}

const minus = (now: Num, before: Num): Num => (now === null || before === null ? null : now - before);

/** Counters only go up, unless vLLM was started again. */
export const restarted = (now: Reading, before: Reading) =>
  now.startedAt !== before.startedAt || now.total.requests < before.total.requests || (minus(now.total.output, before.total.output) ?? 0) < 0;

export function totalsSince(now: Reading, before: Reading): Totals {
  const [a, b] = [now.total, before.total];
  const less = (values: number[], old: number[]) => values.map((value, i) => value - (old[i] ?? 0));
  return {
    requests: a.requests - b.requests,
    reasons: Object.fromEntries(Object.entries(a.reasons).map(([reason, count]) => [reason, count - (b.reasons[reason] ?? 0)])),
    refused: a.refused - b.refused,
    prompt: minus(a.prompt, b.prompt), reused: minus(a.reused, b.reused), output: minus(a.output, b.output), preemptions: minus(a.preemptions, b.preemptions),
    drafted: minus(a.drafted, b.drafted), accepted: minus(a.accepted, b.accepted),
    acceptedAt: shares(less(now.guesses.accepted, before.guesses.accepted), less(now.guesses.drafted, before.guesses.drafted)),
  };
}

/** With `before`, only what was added since. */
export function spread(name: TimingName, now: Reading, before?: Reading): Spread | null {
  const [latest, old] = [now.histograms[name], before?.histograms[name]];
  if (!latest || (before && !old)) return null;
  const histogram = old ? since(latest, old) : latest;
  const factor = HISTOGRAMS[name][1];
  const at = (share: number): Estimate | null => {
    const found = quantile(histogram, share);
    return found && { ...found, value: found.value * factor };
  };
  return {
    count: histogram.count, mean: histogram.count > 0 ? (histogram.sum / histogram.count) * factor : null, p50: at(0.5), p90: at(0.9), p99: at(0.99),
  };
}

/**
 * vLLM lists no single requests, but raises all its per-request sums at once when one finishes. So the difference of two readings is
 * that request; when several finished in between, it is their average.
 */
export function finishedBetween(now: Reading, before: Reading): RequestRecord | null {
  const { requests: count, reasons } = totalsSince(now, before);
  if (count < 1) return null;
  const added = (key: keyof typeof PER_REQUEST) => minus(now.sums[key], before.sums[key]);
  const average = (value: Num, by = count) => (value === null || by < 1 ? null : value / by);
  const ms = (value: Num) => average(value === null ? null : value * 1000);
  const speed = (tokens: Num, seconds: Num) => (tokens === null || !seconds || tokens <= 0 || seconds < 0 ? null : tokens / seconds);
  const [prompt, computed, output] = [added('prompt'), added('computed'), added('output')];
  const ended = Object.entries(reasons).filter(([, number]) => number > 0).map(([reason]) => reason);
  return {
    key: `${now.startedAt ?? 0}:${now.total.requests}`,
    at: now.at, count, reason: ended.length === 1 ? ended[0]! : 'mixed',
    prompt: average(prompt), reused: average(minus(prompt, computed)), output: average(output),
    maxOutput: average(added('maxOutput'), added('maxOutputs') ?? 0),
    queuedMs: ms(added('queued')), readingMs: ms(added('reading')), writingMs: ms(added('writing')), durationMs: ms(added('duration')),
    // The first token comes out of reading the prompt, so the writing time does not include it.
    tps: speed(output === null ? null : output - count, added('writing')), promptTps: speed(computed, added('reading')),
    preemptions: added('preemptions'),
  };
}

export const fetchMetrics = (url: string) => fetchText(`${url}/metrics`);

export interface About {
  version: string | null;
  /** null when vLLM wants an API key for it. */
  models: Model[] | null;
}

interface ModelList {
  data?: { id?: unknown; root?: unknown; parent?: unknown; max_model_len?: unknown }[];
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

/** What does not change while vLLM runs. Asked for rarely, because it logs every call. */
export async function readAbout(url: string): Promise<About> {
  const [version, models] = await Promise.all([
    fetchJson<{ version?: unknown }>(`${url}/version`).then((answer) => text(answer?.version), () => null),
    fetchJson<ModelList>(`${url}/v1/models`).then(
      (answer) => (Array.isArray(answer?.data) ? answer.data : []).flatMap((model): Model[] => {
        const name = text(model.id);
        return name ? [{ name, root: text(model.root), parent: text(model.parent), maxContext: typeof model.max_model_len === 'number' ? model.max_model_len : null }] : [];
      }),
      () => null,
    ),
  ]);
  return { version, models };
}
