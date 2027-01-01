import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { availableParallelism, hostname, loadavg } from 'node:os';
import { createInterface } from 'node:readline';
import type { GpuCard, Host, Num } from '../types.js';
import { command } from './commands.js';
import { numberOf } from './fields.js';

/** nvidia-smi refuses the whole query over one field it does not know, so only long-standing ones are asked for. */
const GPU_FIELDS =
  'index,name,utilization.gpu,temperature.gpu,power.draw,power.limit,clocks.sm,clocks.max.sm,memory.used,memory.total,fan.speed,pstate,driver_version,pci.bus_id';

const num = (text: string | undefined): Num => {
  const value = Number.parseFloat(text ?? '');
  return Number.isFinite(value) ? value : null; // "[N/A]" on chips that share system memory
};

const mib = (text: string | undefined): Num => {
  const value = num(text);
  return value === null ? null : value * 1024 * 1024;
};

export function parseGpu(line: string): GpuCard | null {
  const [index, name, util, temp, power, powerLimit, clock, clockMax, used, total, fan, pstate, driver, bus] = line.split(',').map((cell) => cell.trim());
  if (!name || !/^\d+$/.test(index ?? '')) return null; // an error message, not a reading
  const text = (cell: string | undefined) => (!cell || cell.startsWith('[') ? null : cell);
  return {
    index: Number(index), name, util: num(util), temp: num(temp), power: num(power), powerLimit: num(powerLimit), clock: num(clock), clockMax: num(clockMax),
    memUsed: mib(used), memTotal: mib(total), fan: num(fan), pstate: text(pstate), driver: text(driver), bus: text(bus),
  };
}

const THROTTLE_FIELDS = `index,clocks_event_reasons.active,${['sw_power_cap', 'sw_thermal_slowdown', 'hw_thermal_slowdown'].map((name) => `clocks_event_reasons_counters.${name}`).join(',')}`;

/** Reasons are bits; being idle or set to a fixed clock is not a slowdown. */
export function parseThrottle(line: string): { index: number; throttle: NonNullable<GpuCard['throttle']> } | null {
  const [index, active, power, soft, hard] = line.split(',').map((cell) => cell.trim());
  if (!/^\d+$/.test(index ?? '') || !/^0x[0-9a-f]+$/i.test(active ?? '')) return null;
  const bits = Number(active);
  const has = (mask: number) => (bits & mask) !== 0;
  const reasons = [has(0x04) && 'power limit', has(0x60) && 'heat', has(0x80) && 'power supply', has(0x08) && !has(0xc0) && 'hardware'].filter((reason) => reason !== false);
  const ms = (cell: string | undefined) => {
    const value = num(cell);
    return value === null ? null : value / 1000;
  };
  const [byDriver, byHardware] = [ms(soft), ms(hard)];
  return { index: Number(index), throttle: { reasons, powerMs: ms(power), heatMs: byDriver === null && byHardware === null ? null : (byDriver ?? 0) + (byHardware ?? 0) } };
}

const COMPUTE_POLL_S = 5;

/** GPU memory by process. A process on two cards has a row for each. */
export class GpuMemory {
  private rows = new Map<string, { at: number; pid: number; bytes: Num }>();

  push(line: string, at: number): void {
    const [pid, card, used] = line.split(',').map((cell) => cell.trim());
    if (/^\d+$/.test(pid ?? '')) this.rows.set(`${pid}:${card}`, { at, pid: Number(pid), bytes: mib(used) });
  }

  of(pid: number, now: number): Num {
    let sum: Num = null;
    for (const [key, row] of this.rows) {
      // nvidia-smi does not say that a process has gone, it just stops listing it.
      if (now - row.at > COMPUTE_POLL_S * 2500) this.rows.delete(key);
      else if (row.pid === pid && row.bytes !== null) sum = (sum ?? 0) + row.bytes;
    }
    return sum;
  }
}

export function parseConnections(tables: string, port: number): Map<string, number> {
  const wanted = port.toString(16).toUpperCase().padStart(4, '0');
  const clients = new Map<string, number>();
  for (const line of tables.split('\n')) {
    const [, local, remote, state] = line.trim().split(/\s+/);
    if (state !== '01' || !local?.endsWith(`:${wanted}`) || !remote) continue;
    const address = decodeAddress(remote.split(':')[0]!);
    clients.set(address, (clients.get(address) ?? 0) + 1);
  }
  return clients;
}

/** /proc/net/tcp prints addresses as little-endian 32-bit words. */
function decodeAddress(hex: string): string {
  const bytes = (hex.match(/.{8}/g) ?? []).flatMap((word) => word.match(/../g)!.reverse().map((byte) => Number.parseInt(byte, 16)));
  if (bytes.length === 4) return bytes.join('.');
  const mapped = bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 255 && bytes[11] === 255;
  if (mapped) return bytes.slice(12).join('.');
  const groups = Array.from({ length: 8 }, (_, i) => ((bytes[i * 2]! << 8) | bytes[i * 2 + 1]!).toString(16));
  return new URL(`http://[${groups.join(':')}]`).hostname.slice(1, -1);
}

/** A container has its own network, which is visible through any process in it. */
export async function readConnections(port: number, pid?: number): Promise<Map<string, number>> {
  const tables = await Promise.all(['tcp', 'tcp6'].map((name) => readFile(`/proc/${pid === undefined ? '' : `${pid}/`}net/${name}`, 'utf8').catch(() => '')));
  return parseConnections(tables.join('\n'), port);
}

export class HostReader {
  gpuError: string | null = null;
  readonly gpuMemory = new GpuMemory();
  private gpus = new Map<number, { at: number; gpu: GpuCard }>();
  private throttles = new Map<number, { at: number; throttle: GpuCard['throttle'] }>();
  private children = new Map<string, ChildProcess>();
  private timers = new Map<string, NodeJS.Timeout>();
  private stopped = false;
  private previous: { at: number; busy: number; total: number; read: Num; written: Num } | undefined;

  start(): void {
    this.follow(`--query-gpu=${GPU_FIELDS}`, 1, (line) => {
      const gpu = parseGpu(line);
      if (!gpu) return;
      this.gpus.set(gpu.index, { at: Date.now(), gpu });
      this.gpuError = null;
    }, () => (this.gpuError = 'No GPU readings: nvidia-smi is not available'));
    // Apart from the rest because older drivers do not know these fields, and would then report nothing at all.
    this.follow(`--query-gpu=${THROTTLE_FIELDS}`, 5, (line) => {
      const row = parseThrottle(line);
      if (row) this.throttles.set(row.index, { at: Date.now(), throttle: row.throttle });
    });
    this.follow('--query-compute-apps=pid,gpu_uuid,used_memory', COMPUTE_POLL_S, (line) => this.gpuMemory.push(line, Date.now()));
  }

  /** One long-lived nvidia-smi per query: starting it every second would cost more than what it measures. */
  private follow(query: string, seconds: number, onLine: (line: string) => void, onEnd?: () => void): void {
    const child = spawn(command('nvidia-smi'), [query, '--format=csv,noheader,nounits', '-l', String(seconds)], { stdio: ['ignore', 'pipe', 'ignore'] });
    this.children.set(query, child);
    createInterface({ input: child.stdout }).on('line', onLine);
    let ended = false;
    const end = () => {
      if (this.stopped || ended) return;
      ended = true;
      onEnd?.();
      this.timers.set(query, setTimeout(() => this.follow(query, seconds, onLine, onEnd), 15_000));
    };
    child.on('error', end);
    child.on('close', end);
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    for (const child of this.children.values()) child.kill();
  }

  async read(): Promise<Omit<Host, 'processes' | 'settings'>> {
    const [stat, meminfo, vmstat] = await Promise.all(['stat', 'meminfo', 'vmstat'].map((name) => readFile(`/proc/${name}`, 'utf8').catch(() => '')));
    const at = Date.now();
    const cpu = (stat!.split('\n')[0] ?? '').trim().split(/\s+/).slice(1, 9).map(Number);
    const total = cpu.reduce((sum, value) => sum + value, 0);
    const busy = total - (cpu[3] ?? 0) - (cpu[4] ?? 0);
    const read = numberOf(vmstat!, 'pgpgin');
    const written = numberOf(vmstat!, 'pgpgout');
    const before = this.previous;
    this.previous = { at, busy, total, read, written };
    const perSecond = (now: Num, then: Num | undefined) =>
      before && now !== null && then != null && at > before.at ? ((now - then) * 1024 * 1000) / (at - before.at) : null;
    const cards = [...this.gpus.values()].filter((row) => at - row.at < 5000).map(({ gpu }) => {
      const row = this.throttles.get(gpu.index);
      return { ...gpu, throttle: row && at - row.at < 15_000 ? row.throttle : null };
    }).sort((a, b) => a.index - b.index);
    const [swapTotal, swapFree] = [numberOf(meminfo!, 'SwapTotal'), numberOf(meminfo!, 'SwapFree')];
    const memTotal = numberOf(meminfo!, 'MemTotal');
    const available = numberOf(meminfo!, 'MemAvailable');
    return {
      name: hostname(),
      gpu: summarize(cards),
      gpus: cards,
      cpu: { load: before && total > before.total ? (100 * (busy - before.busy)) / (total - before.total) : null, threads: availableParallelism() },
      mem: {
        used: memTotal !== null && available !== null ? (memTotal - available) * 1024 : null,
        total: memTotal === null ? null : memTotal * 1024,
      },
      swap: { used: swapTotal === null || swapFree === null ? null : (swapTotal - swapFree) * 1024, total: swapTotal === null ? null : swapTotal * 1024 },
      loadAverage: loadavg(),
      disk: { read: perSecond(read, before?.read), write: perSecond(written, before?.written) },
    };
  }
}

/** Several cards become one reading: the busiest load, the hottest temperature, summed power and memory. */
export function summarize(cards: GpuCard[]): Host['gpu'] {
  const first = cards[0];
  if (!first) return null;
  const known = (key: 'util' | 'temp' | 'power' | 'clock' | 'memUsed' | 'memTotal') => cards.map((card) => card[key]).filter((value) => value !== null);
  const max = (values: number[]) => (values.length ? Math.max(...values) : null);
  const sum = (values: number[]) => (values.length === cards.length ? values.reduce((a, b) => a + b, 0) : null);
  return {
    name: cards.length > 1 ? `${first.name} +${cards.length - 1}` : first.name,
    util: max(known('util')), temp: max(known('temp')), clock: max(known('clock')),
    power: sum(known('power')), memUsed: sum(known('memUsed')), memTotal: sum(known('memTotal')),
  };
}
