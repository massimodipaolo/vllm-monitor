import { emptyHistory, TIMINGS, type Snapshot, type Spread } from '../src/types.js';

const spread = (count: number): Spread => ({ count, mean: 1234, p50: { value: 300, side: 'below' }, p90: { value: 2500 }, p99: { value: 200_000, side: 'above' } });
const totals = { reasons: { stop: 118, length: 2, error: 0 }, refused: 3, preemptions: 0, drafted: 48_639, accepted: 21_868, acceptedAt: [0.66, 0.43, 0.26] };

/** A DGX Spark, whose GPU has no memory of its own. */
export const sample: Snapshot = {
  schema: 1, mode: 'full', at: 1_798_482_158_614, state: 'generating',
  vllm: { url: 'http://127.0.0.1:8000', version: '0.37.0', startedAt: 1_798_480_000_000 },
  models: [{ name: 'example/model', root: 'example/model', parent: null, maxContext: 262_144 }, { name: 'helper', root: '/models/helper', parent: 'example/model', maxContext: 262_144 }],
  queue: { running: 2, waiting: 0, waitingBy: { capacity: 0, deferred: 0 }, cacheUsed: 0.087 },
  cache: { tokens: 2_154_139, fullRequests: 8.217, prefixCaching: true, memoryShare: 0.65, dtype: 'fp8_ds_mla' },
  rates: { gen: 50, reading: 1300 },
  total: { ...totals, requests: 120, prompt: 11_812_455, reused: 11_104_000, output: 38_102 },
  recent: { ...totals, ms: 600_000, requests: 30, refused: 0, reasons: { stop: 30 }, prompt: 2_000_000, reused: 1_800_000, output: 9000 },
  timings: TIMINGS.map((name) => ({ name, all: spread(120), recent: spread(30) })),
  requests: Array.from({ length: 30 }, (_, i) => ({
    key: `1:${120 - i}`, at: 1_798_481_835_309 - i * 60_000, count: i === 1 ? 3 : 1, reason: i === 2 ? 'length' : 'stop', prompt: 99_063 + i, reused: 97_152, output: 777, maxOutput: 163_081,
    queuedMs: 0.03, readingMs: 1554, writingMs: 38_400, durationMs: 40_120, tps: 20.2, promptTps: 1229, preemptions: i === 2 ? 1 : 0,
  })),
  http: [{ method: 'POST', path: '/v1/chat/completions', status: '2xx', count: 120 }, { method: 'POST', path: '/v1/chat/completions', status: '4xx', count: 3 }],
  connections: { total: 5, clients: [{ address: '192.0.2.21', count: 5 }] },
  host: {
    name: 'spark', gpu: { name: 'NVIDIA GB10', util: 94, temp: 70, power: 59.4, clock: 2522, memUsed: null, memTotal: null },
    gpus: [{
      index: 0, name: 'NVIDIA GB10', util: 94, temp: 70, power: 59.4, powerLimit: null, clock: 2522, clockMax: 3003, memUsed: null, memTotal: null,
      fan: null, pstate: 'P0', driver: '580.196.07', bus: '0000000F:01:00.0', throttle: { reasons: [], powerMs: 593_434, heatMs: 0 },
    }],
    cpu: { load: 5.65, threads: 20 }, mem: { used: 66_027_253_760, total: 130_661_068_800 }, swap: { used: 0, total: 17_179_865_088 }, loadAverage: [2.23, 1.52, 1.29], disk: { read: 0, write: 1000 },
    processes: [
      { pid: 2186, kind: 'server', server: true, container: false, cpu: 2, memory: 1_227_026_432, gpuMemory: null, threads: 53, uptimeMs: 2_045_000 },
      { pid: 2400, kind: 'EngineCore', server: false, container: false, cpu: 103, memory: 3_589_332_992, gpuMemory: 97_047_805_952, threads: 111, uptimeMs: 2_024_000 },
    ],
    settings: { 'max-model-len': '262144', 'gpu-memory-utilization': '0.65', 'disable-access-log-for-endpoints': '/metrics' },
  },
  history: { ...emptyHistory(), gen: [10, 50, null, 50], gpu: [90, 94, 95, 94] },
  alerts: [], notes: [],
};

/** The same vLLM, read from another machine. */
export const remote: Snapshot = { ...sample, mode: 'basic', host: null, connections: null };

/** A vLLM that does not answer. */
export const down: Snapshot = {
  ...sample, state: 'down', vllm: { ...sample.vllm, version: null, startedAt: null }, models: [], queue: null, cache: null, rates: { gen: null, reading: null }, total: null, recent: null, timings: [], requests: [], http: [],
  notes: ['vLLM does not answer'],
};
