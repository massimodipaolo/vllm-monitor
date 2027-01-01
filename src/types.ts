/** Wire format shared by the collector, the HTTP server and the UI. `null` always means "not reported", never zero. */
export type Num = number | null;

/** A name vLLM answers to: the served model, or a LoRA adapter on it. */
export interface Model {
  name: string;
  /** Where it was loaded from: a repository or a folder. */
  root: string | null;
  /** For an adapter, the model it belongs to. */
  parent: string | null;
  maxContext: Num;
}

export interface Queue {
  running: Num;
  waiting: Num;
  /** Why they wait, in vLLM's own words: "capacity", "deferred". */
  waitingBy: Record<string, number>;
  /** 0 to 1. What running requests hold; text kept for reuse counts as free. */
  cacheUsed: Num;
}

export interface CacheInfo {
  tokens: Num;
  /** How many requests of the longest length fit at once. */
  fullRequests: Num;
  prefixCaching: boolean | null;
  /** Share of the GPU's memory vLLM may take, 0 to 1. */
  memoryShare: Num;
  dtype: string | null;
}

/** Counts over a period. Requests are the finished ones. */
export interface Totals {
  requests: number;
  /** By the reason vLLM gives: stop, length, abort, error, repetition. */
  reasons: Record<string, number>;
  /** Calls vLLM answered with an error before they became requests, such as a prompt over the longest context. */
  refused: number;
  prompt: Num;
  /** Prompt tokens taken from the cache. */
  reused: Num;
  output: Num;
  preemptions: Num;
  /** Tokens guessed ahead by speculative decoding, and how many of them were right. */
  drafted: Num;
  accepted: Num;
  /** Share of right guesses for the first, second... guessed token. */
  acceptedAt: number[];
}

export interface Recent extends Totals {
  /** How far back it reaches. */
  ms: number;
}

/** From vLLM's counts by range. In the first and the last range only its one bound is known: then the value is below or above that. */
export interface Estimate {
  value: number;
  side?: 'below' | 'above';
}

/** Percentiles are estimates; count and mean are exact. Times are in ms. */
export interface Spread {
  count: number;
  mean: Num;
  p50: Estimate | null;
  p90: Estimate | null;
  p99: Estimate | null;
}

export const TIMINGS = ['ttft', 'queue', 'reading', 'writing', 'total', 'gap', 'prompt', 'output'] as const;
export type TimingName = (typeof TIMINGS)[number];

export interface Timing {
  name: TimingName;
  /** Since vLLM started. */
  all: Spread;
  recent: Spread | null;
}

/** A finished request, or several that finished between two readings: then `count` is over 1 and the rest are averages. */
export interface RequestRecord {
  key: string;
  /** Epoch ms of the reading that showed it finished: up to one interval late. */
  at: number;
  count: number;
  /** "mixed" when several finished for different reasons. */
  reason: string;
  prompt: Num;
  reused: Num;
  output: Num;
  maxOutput: Num;
  queuedMs: Num;
  readingMs: Num;
  writingMs: Num;
  durationMs: Num;
  tps: Num;
  promptTps: Num;
  preemptions: Num;
}

/** HTTP calls since vLLM started. `status` is a class such as "2xx". */
export interface HttpTotal {
  method: string;
  path: string;
  status: string;
  count: number;
}

/** One graphics card, as nvidia-smi describes it. */
export interface GpuCard {
  index: number;
  name: string;
  util: Num;
  temp: Num;
  power: Num;
  powerLimit: Num;
  clock: Num;
  clockMax: Num;
  /** null on chips that share the machine's memory. */
  memUsed: Num;
  memTotal: Num;
  fan: Num;
  /** Performance state, P0 (fastest) to P12. */
  pstate: string | null;
  driver: string | null;
  bus: string | null;
  /** null when the driver does not tell. Times are since the driver was loaded. */
  throttle?: { reasons: string[]; powerMs: Num; heatMs: Num } | null;
}

export interface VllmProcess {
  pid: number;
  /** `server` answers the API; the others, such as `EngineCore`, do the work. */
  kind: string;
  server: boolean;
  /** Runs in Docker, Podman or Kubernetes. */
  container: boolean;
  /** Percent of one core, as in top: 250 is two and a half cores. */
  cpu: Num;
  /** Resident memory in bytes, without what the GPU holds. */
  memory: Num;
  gpuMemory: Num;
  threads: Num;
  uptimeMs: Num;
}

export interface Host {
  name: string;
  /** All cards as one reading. */
  gpu: { name: string; util: Num; temp: Num; power: Num; clock: Num; memUsed: Num; memTotal: Num } | null;
  gpus: GpuCard[];
  cpu: { load: Num; threads: number };
  mem: { used: Num; total: Num };
  swap: { used: Num; total: Num };
  /** Over 1, 5 and 15 minutes. */
  loadAverage: number[];
  /** Bytes per second. */
  disk: { read: Num; write: Num };
  processes: VllmProcess[];
  /** Chosen options of the vLLM command line. null when its process was not found. */
  settings: Record<string, string> | null;
}

export const SERIES = ['gen', 'reading', 'running', 'waiting', 'cache', 'reuse', 'ttft', 'accepted', 'gpu', 'mem', 'temp', 'power', 'cpu', 'disk', 'conns'] as const;
export type SeriesName = (typeof SERIES)[number];
export type History = Record<SeriesName, Num[]>;

export type State = 'down' | 'asleep' | 'idle' | 'reading' | 'generating';

export interface Snapshot {
  schema: 1;
  /** `full`: collected beside vLLM. `basic`: read from vLLM over the network, so without the machine. */
  mode: 'full' | 'basic';
  at: number;
  state: State;
  vllm: { url: string; version: string | null; startedAt: Num };
  models: Model[];
  /** This and the next few are null while vLLM does not answer. */
  queue: Queue | null;
  cache: CacheInfo | null;
  /** Tokens per second over the last few readings: written, and read without what came from the cache. */
  rates: { gen: Num; reading: Num };
  total: Totals | null;
  /** The last ten minutes, or since the monitor started when that is less. */
  recent: Recent | null;
  timings: Timing[];
  /** Newest first, and only what finished while the monitor was running. */
  requests: RequestRecord[];
  http: HttpTotal[];
  /** Established client connections to vLLM, by address. Includes idle keep-alive ones. null when not visible. */
  connections: { total: number; clients: { address: string; count: number }[] } | null;
  host: Host | null;
  history: History;
  /** What deserves a look now, in words for the user. */
  alerts: string[];
  /** Why something is missing, in words for the user. */
  notes: string[];
}

export const emptyHistory = (): History => Object.fromEntries(SERIES.map((name) => [name, [] as Num[]])) as History;
