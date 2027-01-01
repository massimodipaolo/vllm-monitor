// A made-up vLLM machine that serves a few agents, used by the README screenshots.
import { findAlerts } from '../src/collect/alerts.js';
import { HISTORY_LENGTH } from '../src/collect/collector.js';
import { summarize } from '../src/collect/host.js';
import type { GpuCard, Host, Model, Queue, Recent, RequestRecord, Snapshot, Spread, Timing, TimingName, Totals } from '../src/types.js';

/** The moment the data describes: run with the clock set to it. */
export const NOW = Date.UTC(2026, 11, 15, 14, 32, 10);
const SECOND = 1000, MIN = 60 * SECOND, HOUR = 60 * MIN;
const GIB = 1024 ** 3;

/** The same numbers at every run, so that the images only change with the interface. */
let seed = 7;
const random = (from: number, to: number) => {
  seed = (seed * 48271) % 0x7fffffff;
  return from + (seed / 0x7fffffff) * (to - from);
};
const whole = (from: number, to: number) => Math.floor(random(from, to + 1));

/** A wavy series of the last two minutes that ends at `end`. */
const wave = (end: number, swing: number, phase: number, most = Infinity) =>
  Array.from({ length: HISTORY_LENGTH }, (_, i) => {
    const left = HISTORY_LENGTH - 1 - i;
    return Math.min(most, Math.max(0, end + swing * (Math.sin(i / 5 + phase) * 0.6 + Math.sin(i / 1.9 + phase * 2) * 0.4) * Math.min(1, left / 5)));
  });

// ---------- what vLLM tells ----------

const MODEL = 'Qwen/Qwen3-Coder-30B-A3B-Instruct-FP8';
const models: Model[] = [
  { name: MODEL, root: MODEL, parent: null, maxContext: 262_144 },
  { name: 'sql-helper', root: 'example/qwen3-coder-sql-lora', parent: MODEL, maxContext: 262_144 },
];
const queue: Queue = { running: 6, waiting: 1, waitingBy: { capacity: 1, deferred: 0 }, cacheUsed: 0.58 };
const total: Totals = {
  requests: 1284, reasons: { stop: 1262, length: 14, abort: 8, error: 0, repetition: 0 }, refused: 2, prompt: 61_420_000, reused: 57_120_600, output: 742_300, preemptions: 3,
  drafted: 861_000, accepted: 473_550, acceptedAt: [0.74, 0.55, 0.36],
};
const recent: Recent = {
  ms: 10 * MIN, requests: 71, reasons: { stop: 70, length: 1, abort: 0, error: 0, repetition: 0 }, refused: 0, prompt: 4_210_000, reused: 3_957_400, output: 41_200, preemptions: 0,
  drafted: 47_100, accepted: 26_850, acceptedAt: [0.76, 0.57, 0.38],
};
const spread = (count: number, mean: number, p50: number, p90: number, p99: number): Spread => ({ count, mean, p50: { value: p50 }, p90: { value: p90 }, p99: { value: p99 } });
const timing = (name: TimingName, all: Parameters<typeof spread>, last: Parameters<typeof spread>): Timing => ({ name, all: spread(...all), recent: spread(...last) });
const timings = [
  timing('ttft', [1290, 1840, 820, 4300, 17_200], [72, 1420, 760, 3100, 11_800]),
  timing('queue', [1284, 210, 150, 290, 4100], [71, 120, 150, 270, 900]),
  timing('reading', [1284, 1610, 700, 3900, 15_800], [71, 1280, 640, 2800, 10_900]),
  timing('writing', [1284, 9700, 6400, 21_300, 58_000], [71, 9100, 6100, 19_800, 41_000]),
  timing('total', [1284, 11_540, 7900, 25_100, 66_000], [71, 10_560, 7300, 22_400, 48_000]),
  timing('gap', [338_000, 29, 26, 41, 180], [18_700, 27, 25, 38, 150]),
  timing('prompt', [1284, 47_835, 41_200, 96_400, 148_000], [71, 59_296, 52_800, 104_000, 151_000]),
  timing('output', [1284, 578, 340, 1290, 4100], [71, 580, 350, 1240, 3600]),
];
// Short waits all fall in vLLM's first range.
for (const own of [timings[1]!.all, timings[1]!.recent!]) own.p50 = own.p90 = { value: 300, side: 'below' };

const requests: RequestRecord[] = [];
for (let at = NOW - 4 * SECOND, i = 0; i < 71; i++) {
  const count = random(0, 1) < 0.12 ? 2 : 1;
  const prompt = whole(14_000, 118_000);
  const cold = random(0, 1) < 0.1;
  const reused = Math.floor(prompt * (cold ? random(0, 0.1) : random(0.93, 0.995)));
  const output = whole(80, 1500);
  const [tps, promptTps] = [random(41, 68), random(3600, 5200)];
  const [queuedMs, readingMs, writingMs] = [random(2, 90), ((prompt - reused) / promptTps) * SECOND + 120, (output / tps) * SECOND];
  requests.push({
    key: `sample:${1284 - i}`, at, count, reason: i === 9 ? 'length' : 'stop', prompt, reused, output, maxOutput: 262_144 - prompt, queuedMs, readingMs, writingMs,
    durationMs: queuedMs + readingMs + writingMs + random(4, 20), tps, promptTps, preemptions: 0,
  });
  at -= random(3, 14) * SECOND;
}

// ---------- the machine ----------

const card = (index: number, util: number, temp: number, power: number, clock: number, memUsed: number, fan: number, bus: string): GpuCard => ({
  index, name: 'NVIDIA GeForce RTX 4090', util, temp, power, powerLimit: 450, clock, clockMax: 3105, memUsed: memUsed * GIB, memTotal: 24564 * 1024 ** 2, fan, pstate: 'P2',
  driver: '580.95.05', bus, throttle: { reasons: [], powerMs: 0, heatMs: 0 },
});
const gpus = [card(0, 97, 71, 342, 2640, 21.4, 62, '00000000:01:00.0'), card(1, 95, 67, 329, 2685, 21.4, 57, '00000000:41:00.0')];
const gpu = summarize(gpus)!;
const host: Host = {
  name: 'gpu-01', gpu, gpus, cpu: { load: 11.6, threads: 32 }, mem: { used: 24.8 * GIB, total: 125.7 * GIB }, swap: { used: 0, total: 8 * GIB }, loadAverage: [3.91, 3.62, 3.3],
  disk: { read: 0.2e6, write: 1.1e6 },
  processes: [
    { pid: 51877, kind: 'server', server: true, container: true, cpu: 14, memory: 1.3 * GIB, gpuMemory: null, threads: 64, uptimeMs: 7.4 * HOUR },
    { pid: 51964, kind: 'EngineCore', server: false, container: true, cpu: 101, memory: 2.1 * GIB, gpuMemory: null, threads: 71, uptimeMs: 7.39 * HOUR },
    { pid: 52101, kind: 'Worker_TP0', server: false, container: true, cpu: 99, memory: 4.2 * GIB, gpuMemory: 21.1 * GIB, threads: 88, uptimeMs: 7.38 * HOUR },
    { pid: 52102, kind: 'Worker_TP1', server: false, container: true, cpu: 99, memory: 4.2 * GIB, gpuMemory: 21.1 * GIB, threads: 88, uptimeMs: 7.38 * HOUR },
  ],
  settings: {
    'max-model-len': '262144', 'gpu-memory-utilization': '0.90', 'tensor-parallel-size': '2', 'tool-call-parser': 'qwen3_coder', 'enable-auto-tool-choice': 'on',
    'speculative-config': 'eagle3, 3 tokens ahead', 'disable-access-log-for-endpoints': '/metrics',
  },
};

const rates = { gen: 312.4, reading: 2180 };
const history: Snapshot['history'] = {
  gen: wave(rates.gen, 70, 1), reading: wave(rates.reading, 2600, 2), running: wave(6, 3, 3).map(Math.round), waiting: wave(1, 1.6, 4).map(Math.round), cache: wave(0.58, 0.12, 5, 1),
  reuse: wave(0.94, 0.02, 6, 1), ttft: wave(1420, 300, 7), accepted: wave(0.57, 0.04, 8, 1), gpu: wave(gpu.util!, 7, 9, 100), mem: wave(gpu.memUsed!, 0.1 * GIB, 10), temp: wave(gpu.temp!, 4, 11),
  power: wave(gpu.power!, 70, 12), cpu: wave(11.6, 5, 13), disk: wave(0.2e6, 0.4e6, 14), conns: wave(9, 2, 15).map(Math.round),
};

export const sample: Snapshot = {
  schema: 1, mode: 'full', at: NOW, state: 'generating', vllm: { url: 'http://127.0.0.1:8000', version: '0.37.0', startedAt: NOW - 7.4 * HOUR },
  models, queue, cache: { tokens: 812_300, fullRequests: 3.1, prefixCaching: true, memoryShare: 0.9, dtype: null }, rates, total, recent, timings, requests,
  http: [
    { method: 'POST', path: '/v1/chat/completions', status: '2xx', count: 1289 }, { method: 'GET', path: '/v1/models', status: '2xx', count: 46 },
    { method: 'POST', path: '/v1/chat/completions', status: '4xx', count: 2 },
  ],
  connections: { total: 9, clients: [{ address: '192.0.2.21', count: 5 }, { address: '192.0.2.34', count: 3 }, { address: '127.0.0.1', count: 1 }] },
  host, history, alerts: findAlerts({ queue, total, recent, requests, models, history, host, now: NOW }), notes: [],
};
