import { emptyHistory, SERIES, TIMINGS, type History, type Host, type Num, type RequestRecord, type SeriesName, type Snapshot, type State } from '../types.js';
import { findAlerts } from './alerts.js';
import { HostReader, readConnections } from './host.js';
import { familyOf, findProcesses, ProcessReader, type FoundProcess } from './processes.js';
import { fetchMetrics, finishedBetween, readAbout, readMetrics, restarted, spread, totalsSince, type About, type Reading } from './vllm.js';

export const HISTORY_LENGTH = 120;
/** How far "recent" reaches, and how often a reading is kept to count from. */
const RECENT_MS = 600_000;
const MARK_MS = 10_000;
/** Speeds are taken over this long: from one reading to the next they jump. */
const SPEED_MS = 3000;
const REQUESTS_KEPT = 200;
/** vLLM logs these calls, and the answers only change when an adapter is added. */
const ABOUT_MS = 300_000;

const NOTHING: About = { version: null, models: null };

export interface CollectorOptions {
  url: string;
  /** Also read the machine this runs on. Only when vLLM is on it. */
  host: boolean;
  intervalMs?: number;
}

const ratio = (part: Num | undefined, whole: Num | undefined): Num => (part == null || !whole ? null : part / whole);

/** Reads vLLM's metrics, and the machine it runs on when asked to. Never sends a request to the model. */
export class Collector {
  private host: HostReader | null;
  private usage = new ProcessReader();
  private history: History = emptyHistory();
  /** The last few readings, for speeds. */
  private last: Reading[] = [];
  /** One reading every ten seconds, for what is recent. */
  private marks: Reading[] = [];
  private requests: RequestRecord[] = [];
  private about: About = NOTHING;
  private aboutAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private latest: Snapshot | null = null;
  private listeners = new Set<(snapshot: Snapshot) => void>();

  constructor(private options: CollectorOptions) {
    this.host = options.host ? new HostReader() : null;
  }

  get snapshot(): Snapshot | null {
    return this.latest;
  }

  subscribe(listener: (snapshot: Snapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    this.host?.start();
    const interval = this.options.intervalMs ?? 1000;
    const loop = async () => {
      const started = Date.now();
      try {
        this.latest = await this.collect();
        if (!this.stopped) for (const listener of this.listeners) listener(this.latest);
      } finally {
        // A failed round leaves the last snapshot in place; its age tells the client that it is stale.
        if (!this.stopped) this.timer = setTimeout(() => void loop().catch(() => {}), Math.max(100, interval - (Date.now() - started)));
      }
    };
    await loop();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.host?.stop();
  }

  private async collect(): Promise<Snapshot> {
    const { url } = this.options;
    const notes: string[] = [];
    // Before asking vLLM anything, so that our own call is not counted.
    const machine = this.host ? await this.readMachine(this.host, notes) : null;
    const reading = await this.readVllm(notes);
    const before = reading ? this.remember(reading) : undefined;

    const recent = reading && before ? { ms: reading.at - before.at, ...totalsSince(reading, before) } : null;
    const timings = reading ? TIMINGS.flatMap((name) => {
      const all = spread(name, reading);
      return all ? [{ name, all, recent: before ? spread(name, reading, before) : null }] : [];
    }) : [];
    const rates = this.rates(reading);
    const models = this.about.models ?? reading?.names.map((name) => ({ name, root: null, parent: null, maxContext: null })) ?? [];
    const host = machine?.host ?? null;
    const sample: Record<SeriesName, Num> = {
      ...rates,
      running: reading?.queue.running ?? null, waiting: reading?.queue.waiting ?? null, cache: reading?.queue.cacheUsed ?? null,
      reuse: ratio(recent?.reused, recent?.prompt), accepted: ratio(recent?.accepted, recent?.drafted),
      ttft: timings.find(({ name }) => name === 'ttft')?.recent?.mean ?? null,
      gpu: host?.gpu?.util ?? null, mem: host?.gpu?.memUsed ?? host?.mem.used ?? null, temp: host?.gpu?.temp ?? null, power: host?.gpu?.power ?? null,
      cpu: host?.cpu.load ?? null, disk: host?.disk.read ?? null, conns: machine?.connections?.total ?? null,
    };
    for (const name of SERIES) {
      this.history[name].push(sample[name]);
      if (this.history[name].length > HISTORY_LENGTH) this.history[name].shift();
    }
    const now = Date.now();
    const [queue, total] = [reading?.queue ?? null, reading?.total ?? null];
    return {
      schema: 1, mode: this.host ? 'full' : 'basic', at: now, state: stateOf(reading, rates.gen),
      vllm: { url, version: this.about.version, startedAt: reading?.startedAt ?? null },
      models, queue, cache: reading?.cache ?? null, rates, total, recent, timings,
      requests: this.requests, http: reading?.http ?? [], connections: machine?.connections ?? null, host, history: this.history,
      alerts: findAlerts({ queue, total, recent, requests: this.requests, models, history: this.history, host, now }),
      notes,
    };
  }

  private async readVllm(notes: string[]): Promise<Reading | null> {
    const { url } = this.options;
    const text = await fetchMetrics(url).catch((error: Error) => error);
    const reading = typeof text === 'string' ? readMetrics(text, Date.now()) : null;
    if (!reading) {
      const refused = typeof text !== 'string' && (text as NodeJS.ErrnoException).code === 'ECONNREFUSED';
      notes.push(
        typeof text === 'string' ? `${url}/metrics is not vLLM's, or vLLM was started with --disable-log-stats`
        // It takes minutes to load a model, and only then starts to answer.
        : refused ? `vLLM does not answer at ${url}: stopped, or still loading the model` : `No metrics from vLLM: ${text.message || (text as NodeJS.ErrnoException).code}`,
      );
      this.aboutAt = 0;
      return null;
    }
    if (reading.at - this.aboutAt >= ABOUT_MS || reading.startedAt !== this.last.at(-1)?.startedAt) {
      this.about = await readAbout(url);
      this.aboutAt = Date.now();
    }
    if (!this.about.models) notes.push('vLLM wants an API key for its list of models, so the longest context is not known');
    return reading;
  }

  /** Keeps the reading, and returns the one that "recent" counts from. */
  private remember(reading: Reading): Reading | undefined {
    const previous = this.last.at(-1);
    if (previous && restarted(reading, previous)) this.last = this.marks = [];
    else if (previous) {
      const finished = finishedBetween(reading, previous);
      if (finished) this.requests = [finished, ...this.requests].slice(0, REQUESTS_KEPT);
    }
    this.last = [...this.last.filter(({ at }) => reading.at - at <= SPEED_MS + 500), reading];
    // The newest mark that is old enough stays, so that the whole period is covered.
    while (this.marks[1] && reading.at - this.marks[1].at >= RECENT_MS) this.marks.shift();
    const start = this.marks[0];
    if (!start || reading.at - this.marks.at(-1)!.at >= MARK_MS) this.marks.push(reading);
    return start;
  }

  private rates(reading: Reading | null): Snapshot['rates'] {
    const first = this.last[0];
    if (!reading || !first || first === reading) return { gen: null, reading: null };
    const seconds = (reading.at - first.at) / 1000;
    const speed = (now: Num, then: Num) => (now === null || then === null || seconds <= 0 ? null : Math.max(0, now - then) / seconds);
    return { gen: speed(reading.total.output, first.total.output), reading: speed(reading.steps, first.steps) };
  }

  private async readMachine(reader: HostReader, notes: string[]): Promise<{ host: Host; connections: Snapshot['connections'] }> {
    const { port, protocol } = new URL(this.options.url);
    const outside = Number(port || (protocol === 'https:' ? 443 : 80));
    const [found, readings] = await Promise.all([findProcesses().catch((): FoundProcess[] => []), reader.read()]);
    const family = familyOf(found, outside);
    const server = family[0];
    const [usage, clients] = await Promise.all([
      this.usage.read(family.map(({ pid }) => pid)),
      server?.container ? readConnections(server.port!, server.pid) : readConnections(outside),
    ]);
    if (!server) notes.push(found.some((process) => process.server) ? 'Cannot tell which vLLM process answers on this port' : 'No vLLM process found on this machine');
    if (reader.gpuError) notes.push(reader.gpuError);
    const now = Date.now();
    return {
      host: {
        ...readings,
        processes: family.flatMap(({ pid, kind, server, container }) => {
          const used = usage.get(pid);
          return used ? [{ pid, kind, server, container, ...used, gpuMemory: reader.gpuMemory.of(pid, now) }] : [];
        }),
        settings: server?.settings ?? null,
      },
      connections: {
        total: [...clients.values()].reduce((a, b) => a + b, 0),
        clients: [...clients].map(([address, count]) => ({ address, count })).sort((a, b) => b.count - a.count).slice(0, 50),
      },
    };
  }
}

function stateOf(reading: Reading | null, gen: Num): State {
  if (!reading) return 'down';
  if (reading.asleep) return 'asleep';
  if (!reading.queue.running) return 'idle';
  // vLLM does not say what a running request is at. While none writes, they all read.
  return gen === 0 ? 'reading' : 'generating';
}
