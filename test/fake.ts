// A made-up vLLM and a made-up machine for the tests. Nothing here reads the real ones.
//
// A test file that uses the machine needs these lines, because only the file itself can replace a module; without them it would read the real one:
//   vi.mock('node:fs/promises', async (original) => (await import('./fake.js')).withFakeProc(await original()));
//   vi.mock('../src/collect/commands.js', async () => (await import('./fake.js')).fakeCommands);
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type * as Fs from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { vi } from 'vitest';

/** Reads below /proc go to the folder in FAKE_PROC. */
export function withFakeProc(real: typeof Fs): typeof Fs {
  const moved = (path: unknown) => (typeof path === 'string' && /^\/proc(\/|$)/.test(path) ? join(process.env.FAKE_PROC ?? '/nonexistent', path.slice(5)) : path);
  const wrap = (read: (...args: never[]) => unknown) => (path: unknown, ...rest: unknown[]) => read(...([moved(path), ...rest] as never[]));
  return { ...real, readFile: wrap(real.readFile) as typeof Fs.readFile, readdir: wrap(real.readdir) as typeof Fs.readdir };
}

/** The commands come from the folder in FAKE_BIN. */
export const fakeCommands = { command: (name: string) => join(process.env.FAKE_BIN ?? '/nonexistent', name) };

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const MODEL = 'model_name="example/model"';

/** Counters that a test moves by hand, in the text format of /metrics. */
export interface Counters {
  started: number; running: number; waiting: number; cache: number;
  stop: number; length: number; error: number; refused: number; preemptions: number;
  prompt: number; reused: number; output: number; steps: number;
  /** Sums over finished requests. */
  promptSum: number; computedSum: number; outputSum: number; reading: number; writing: number; total: number;
}

export const ZERO: Counters = {
  started: 1000, running: 0, waiting: 0, cache: 0, stop: 0, length: 0, error: 0, refused: 0, preemptions: 0, prompt: 0, reused: 0, output: 0, steps: 0,
  promptSum: 0, computedSum: 0, outputSum: 0, reading: 0, writing: 0, total: 0,
};

export function metricsText(c: Counters): string {
  const done = c.stop + c.length + c.error;
  const perRequest = (name: string, sum: number) => `vllm:${name}_sum{engine="0",${MODEL}} ${sum}\nvllm:${name}_count{engine="0",${MODEL}} ${done}\nvllm:${name}_bucket{engine="0",le="+Inf",${MODEL}} ${done}`;
  return `# HELP vllm:num_requests_running Number of requests in model execution batches.
process_start_time_seconds ${c.started}
vllm:num_requests_running{engine="0",${MODEL}} ${c.running}
vllm:num_requests_waiting{engine="0",${MODEL}} ${c.waiting}
vllm:num_requests_waiting_by_reason{engine="0",${MODEL},reason="capacity"} ${c.waiting}
vllm:kv_cache_usage_perc{engine="0",${MODEL}} ${c.cache}
vllm:num_preemptions_total{engine="0",${MODEL}} ${c.preemptions}
vllm:request_success_total{engine="0",finished_reason="stop",${MODEL}} ${c.stop}
vllm:request_success_total{engine="0",finished_reason="length",${MODEL}} ${c.length}
vllm:request_success_total{engine="0",finished_reason="error",${MODEL}} ${c.error}
vllm:prompt_tokens_total{engine="0",${MODEL}} ${c.prompt}
vllm:prompt_tokens_cached_total{engine="0",${MODEL}} ${c.reused}
vllm:generation_tokens_total{engine="0",${MODEL}} ${c.output}
vllm:cudagraph_step_tokens_sum{batch="prefill",engine="0",${MODEL},runtime_mode="NONE"} ${c.steps}
${perRequest('request_prompt_tokens', c.promptSum)}
${perRequest('request_prefill_kv_computed_tokens', c.computedSum)}
${perRequest('request_generation_tokens', c.outputSum)}
${perRequest('request_prefill_time_seconds', c.reading)}
${perRequest('request_decode_time_seconds', c.writing)}
${perRequest('e2e_request_latency_seconds', c.total)}
http_requests_total{handler="/v1/chat/completions",method="POST",status="2xx"} ${done}
http_requests_total{handler="/v1/chat/completions",method="POST",status="4xx"} ${c.refused}
http_requests_total{handler="/metrics",method="GET",status="2xx"} 99
`;
}

/** vLLM's HTTP side. `counters` can be changed while it runs; `key` makes it want an API key below /v1. */
export async function fakeVllm() {
  const state = { counters: { ...ZERO }, key: false, metrics: null as string | null };
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url!);
    const send = (status: number, body: string) => res.writeHead(status).end(body);
    if (state.key && req.url!.startsWith('/v1')) return send(401, '{"error":"Unauthorized"}');
    if (req.url === '/metrics') return send(200, state.metrics ?? metricsText(state.counters));
    if (req.url === '/version') return send(200, '{"version":"0.37.0"}');
    if (req.url === '/v1/models') return send(200, JSON.stringify({ data: [{ id: 'example/model', root: '/models/x', parent: null, max_model_len: 4096 }, { nonsense: 1 }] }));
    return send(404, '{"detail":"Not Found"}');
  });
  const url = await listen(server);
  return { url, state, asked, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** /proc/<pid>/stat with the parent, the CPU time used and the time since boot of its start, both in ticks. */
export const statLine = (pid: number, parent: number, ticks: number, started: number) => `${pid} (a (name) S 1 2 2 0 -1 4194560 0 0 0 0 ${ticks} 0 0 0 20 0 17 0 ${started} 0`.replace('S 1 2', `S ${parent} 2`);

export const API_KEY = 'made-up-key';

/** `container` puts vLLM in Docker: its own network, and port 8000 published under that of `url`. */
export function fakeMachine(url: string, container = false) {
  const root = mkdtempSync(join(tmpdir(), 'vllm-monitor-'));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write('bin/nvidia-smi', `#!/bin/sh
here=$(dirname "$0")
case "$1" in *utilization*) cat "$here/gpus" ;; *event_reasons*) cat "$here/throttles" ;; *) cat "$here/apps" ;; esac
exec sleep 60\n`);
  chmodSync(join(root, 'bin/nvidia-smi'), 0o755);
  write('bin/gpus', '0, Test GPU, 90, 65, 300.5, 450, 2500, 3000, 1024, 24576, 40, P2, 580.1, 0:01:00.0\n');
  write('bin/throttles', '0, 0x0000000000000020, 5000, 0, 0\n');
  write('bin/apps', '201, GPU-a, 512\n');
  write('proc/stat', 'cpu  100 0 100 700 100 0 0 0 0 0\n');
  write('proc/meminfo', 'MemTotal:       1000 kB\nMemAvailable:    400 kB\nSwapTotal:       200 kB\nSwapFree:        150 kB\n');
  write('proc/vmstat', 'pgpgin 1000\npgpgout 2000\n');
  write('proc/uptime', '1000.00 5000.00\n');
  const port = new URL(url).port;
  const client = (path: string, own: number) => write(path, `  sl  local_address rem_address   st\n   0: 0100007F:${own.toString(16).toUpperCase().padStart(4, '0')} 150200C0:BE76 01 0 0\n`);
  const add = (pid: number, parent: number, argv: string[], cgroup = container ? '0::/system.slice/docker-0123abcd.scope\n' : '0::/user.slice\n') => {
    write(`proc/${pid}/cmdline`, `${argv.join('\0')}\0`);
    write(`proc/${pid}/stat`, statLine(pid, parent, 500, 40_000));
    write(`proc/${pid}/status`, 'Name:\tx\nVmRSS:\t    2048 kB\nThreads:\t9\n');
    write(`proc/${pid}/cgroup`, cgroup);
  };
  add(1, 0, ['/sbin/init']);
  add(150, 1, ['docker', 'run', 'vllm/vllm-openai:nightly', 'example/model'], '0::/user.slice\n');
  add(200, 1, ['/usr/bin/python3', '/usr/local/bin/vllm', 'serve', 'example/model', '--api-key', API_KEY, '--max-model-len=4096', ...(container ? [] : ['--port', port])]);
  add(201, 200, ['VLLM::EngineCore          ']);
  add(199, 201, ['VLLM::Worker_TP0']);
  if (container) client('proc/200/net/tcp', 8000);
  else client('proc/net/tcp', Number(port));
  mkdirSync(join(root, 'empty'));
  vi.stubEnv('FAKE_PROC', join(root, 'proc'));
  vi.stubEnv('FAKE_BIN', join(root, 'bin'));
  return {
    root, write, add,
    withoutGpu: () => vi.stubEnv('FAKE_BIN', join(root, 'empty')),
    remove: (path: string) => rmSync(join(root, path), { recursive: true, force: true }),
    close() {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
