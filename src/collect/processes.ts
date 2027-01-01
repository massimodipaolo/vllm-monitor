import { readdir, readFile } from 'node:fs/promises';
import type { VllmProcess } from '../types.js';
import { numberOf } from './fields.js';

/** Linux reports CPU time to user space in 1/100 s, whatever the kernel's own tick is. */
const TICKS_PER_SECOND = 100;
const DEFAULT_PORT = 8000;

export interface FoundProcess {
  pid: number;
  parent: number;
  kind: string;
  server: boolean;
  container: boolean;
  /** Of a server: where it listens, inside its container when it has one. */
  port: number | null;
  settings: Record<string, string> | null;
}

/** Only these options are published: the rest of a command line, such as an API key, is nobody else's business. */
const SHOWN = [
  'max-model-len', 'gpu-memory-utilization', 'tensor-parallel-size', 'pipeline-parallel-size', 'data-parallel-size', 'max-num-seqs', 'max-num-batched-tokens', 'kv-cache-dtype', 'dtype',
  'quantization', 'load-format', 'tokenizer-mode', 'config-format', 'tool-call-parser', 'reasoning-parser', 'enable-auto-tool-choice', 'enable-prefix-caching', 'no-enable-prefix-caching', 'enforce-eager',
  'speculative-config', 'disable-access-log-for-endpoints', 'port',
];

/** `--name value`, `--name=value` or a bare `--name`. Underscores are as good as dashes to vLLM. */
function optionsOf(args: string[]): Map<string, string> {
  const found = new Map<string, string>();
  args.forEach((arg, i) => {
    if (!arg.startsWith('--')) return;
    const [, name, value] = /^--([^=]+)(?:=([\s\S]*))?$/.exec(arg) ?? [];
    if (!name) return;
    const next = args[i + 1];
    found.set(name.replaceAll('_', '-'), value ?? (next === undefined || next.startsWith('--') ? 'on' : next));
  });
  return found;
}

/** Of the speculative decoding settings only the method and the length: a draft model can be a private path. */
function speculation(text: string): string | null {
  try {
    const { method, num_speculative_tokens: tokens } = JSON.parse(text) as Record<string, unknown>;
    return [typeof method === 'string' && method, typeof tokens === 'number' && `${tokens} tokens ahead`].filter(Boolean).join(', ') || null;
  } catch {
    return null;
  }
}

export function settingsOf(args: string[]): Record<string, string> {
  const options = optionsOf(args);
  return Object.fromEntries(SHOWN.flatMap((name) => {
    const raw = options.get(name);
    const value = raw !== undefined && name === 'speculative-config' ? speculation(raw) : raw;
    return value && value.length <= 80 ? [[name, value]] : [];
  }));
}

/** The arguments after `vllm serve`, or after the older `python -m vllm.entrypoints.openai.api_server`. null for anything else, such as `docker run`. */
function serverArgs(argv: string[]): string[] | null {
  const at = argv.findIndex((arg) => /(^|\/)vllm$/.test(arg));
  if ((at === 0 || (at > 0 && at < 4 && /(^|\/)python[\d.]*$/.test(argv[0]!))) && argv[at + 1] === 'serve') return argv.slice(at + 2);
  const module = argv.indexOf('-m');
  return module > 0 && module < 4 && argv[module + 1] === 'vllm.entrypoints.openai.api_server' ? argv.slice(module + 2) : null;
}

export const inContainer = (cgroup: string) => /docker|containerd|libpod|kubepods|crio/.test(cgroup);

export function parseProcess(pid: number, argv: string[], parent: number, cgroup: string): FoundProcess | null {
  const args = serverArgs(argv);
  const container = inContainer(cgroup);
  if (args) {
    const port = Number(optionsOf(args).get('port') ?? DEFAULT_PORT);
    return { pid, parent, kind: 'server', server: true, container, port: Number.isInteger(port) ? port : DEFAULT_PORT, settings: settingsOf(args) };
  }
  // vLLM renames its other processes, as in "VLLM::EngineCore", and pads the name with spaces.
  const kind = /^VLLM::([\w.-]+)/.exec(argv[0] ?? '')?.[1];
  return kind ? { pid, parent, kind, server: false, container, port: null, settings: null } : null;
}

const read = (path: string) => readFile(path, 'utf8').catch(() => '');

export async function findProcesses(): Promise<FoundProcess[]> {
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  const found = await Promise.all(
    pids.map(async (pid) => {
      const line = await read(`/proc/${pid}/cmdline`);
      if (!/vllm/i.test(line)) return null;
      const [stat, cgroup] = await Promise.all([read(`/proc/${pid}/stat`), read(`/proc/${pid}/cgroup`)]);
      return parseProcess(Number(pid), line.split('\0'), parseStat(stat)?.parent ?? 0, cgroup);
    }),
  );
  return found.filter((process) => process !== null).sort((a, b) => a.pid - b.pid);
}

/**
 * The server behind this port and the processes it started. A container's port can be published under any other number, so when no server of
 * this machine has the port, the only one in a container is taken. With several, which one it is cannot be told.
 */
export function familyOf(found: FoundProcess[], port: number): FoundProcess[] {
  const servers = found.filter((process) => process.server);
  const contained = servers.filter((process) => process.container);
  const same = contained.filter((process) => process.port === port);
  const server = servers.find((process) => !process.container && process.port === port) ?? (contained.length === 1 ? contained[0] : same.length === 1 ? same[0] : undefined);
  if (!server) return [];
  const family = [server];
  // Children can have lower numbers than their parents, so this goes on until nothing is added.
  for (let size = 0; size !== family.length; ) {
    size = family.length;
    for (const process of found) if (!family.includes(process) && !process.server && family.some(({ pid }) => pid === process.parent)) family.push(process);
  }
  return family;
}

/** `ticks` is the CPU time used so far, `started` the time since boot at which it began, both in ticks. */
export function parseStat(stat: string): { parent: number; ticks: number; started: number } | null {
  // The second field is the program name, which may itself contain spaces and brackets.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const ticks = Number(fields[11]) + Number(fields[12]);
  const started = Number(fields[19]);
  return Number.isFinite(ticks) && Number.isFinite(started) ? { parent: Number(fields[1]), ticks, started } : null;
}

export type ProcessUsage = Pick<VllmProcess, 'cpu' | 'memory' | 'threads' | 'uptimeMs'>;

/** CPU, memory, threads and age of a few processes; the load is what they used since the previous round. */
export class ProcessReader {
  private previous = new Map<number, { at: number; ticks: number; started: number }>();

  async read(pids: number[]): Promise<Map<number, ProcessUsage>> {
    const boot = Number.parseFloat(await read('/proc/uptime'));
    const usage = new Map<number, ProcessUsage>();
    const samples: typeof this.previous = new Map();
    await Promise.all(
      pids.map(async (pid) => {
        const [statText, status] = await Promise.all([read(`/proc/${pid}/stat`), read(`/proc/${pid}/status`)]);
        const at = performance.now();
        const stat = parseStat(statText);
        if (!stat) return; // it ended in the meantime
        samples.set(pid, { at, ...stat });
        const before = this.previous.get(pid);
        const rss = numberOf(status, 'VmRSS');
        usage.set(pid, {
          cpu: before && before.started === stat.started && at > before.at ? ((stat.ticks - before.ticks) / TICKS_PER_SECOND / ((at - before.at) / 1000)) * 100 : null,
          memory: rss === null ? null : rss * 1024,
          threads: numberOf(status, 'Threads'),
          uptimeMs: Number.isFinite(boot) ? Math.max(0, (boot - stat.started / TICKS_PER_SECOND) * 1000) : null,
        });
      }),
    );
    this.previous = samples;
    return usage;
  }
}
