import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findAlerts } from '../src/collect/alerts.js';
import { Collector, HISTORY_LENGTH } from '../src/collect/collector.js';
import { parseConnections, parseGpu, parseThrottle } from '../src/collect/host.js';
import { familyOf, parseProcess, settingsOf, type FoundProcess } from '../src/collect/processes.js';
import { emptyHistory, type Snapshot } from '../src/types.js';
import { API_KEY, fakeMachine, fakeVllm } from './fake.js';
import { sample } from './sample.js';

vi.mock('node:fs/promises', async (original) => (await import('./fake.js')).withFakeProc(await original()));
vi.mock('../src/collect/commands.js', async () => (await import('./fake.js')).fakeCommands);

let vllm: Awaited<ReturnType<typeof fakeVllm>>;
let machine: ReturnType<typeof fakeMachine> | undefined;
let collector: Collector | undefined;
beforeEach(async () => void (vllm = await fakeVllm()));
afterEach(async () => {
  collector?.stop();
  machine?.close();
  machine = undefined;
  await vllm.close();
});

const watch = async (host: boolean) => {
  collector = new Collector({ url: vllm.url, host, intervalMs: 100 });
  await collector.start();
  return collector;
};
/** Waits for a snapshot that fits, so that no test depends on how fast the machine is. */
const until = (fits: (snapshot: Snapshot) => unknown) => vi.waitFor(() => {
  const { snapshot } = collector!;
  if (!snapshot || !fits(snapshot)) throw new Error(`not yet: ${JSON.stringify({ ...snapshot, history: undefined })}`);
  return snapshot;
}, { timeout: 5000, interval: 20 });

describe('Collector over the network', () => {
  it('shows a request while it is read and written, and lists it when it is done', async () => {
    const { counters } = vllm.state;
    await watch(false);
    expect(await until(() => true)).toMatchObject({ mode: 'basic', state: 'idle', host: null, connections: null, vllm: { version: '0.37.0', startedAt: 1_000_000 }, models: [{ name: 'example/model', root: '/models/x', maxContext: 4096 }] });
    Object.assign(counters, { running: 1, steps: 500 });
    await until(({ state, rates }) => state === 'reading' && rates.reading! > 0);
    Object.assign(counters, { output: 40, prompt: 3000, reused: 2500 });
    await until(({ state, rates }) => state === 'generating' && rates.gen! > 0);
    Object.assign(counters, { running: 0, output: 101, stop: 1, promptSum: 3000, computedSum: 500, outputSum: 101, reading: 1, writing: 4, total: 5.5 });
    const done = await until(({ requests }) => requests.length);
    expect(done.requests).toMatchObject([{ count: 1, reason: 'stop', prompt: 3000, reused: 2500, output: 101, tps: 25 }]);
    expect(done.recent).toMatchObject({ requests: 1, prompt: 3000, reused: 2500 });
    expect(done.state).toBe('idle');
    expect(done.history.reuse.at(-1)).toBeCloseTo(2500 / 3000);
  });

  it('asks for the version and the models only once', async () => {
    await watch(false);
    await until(({ history }) => history.gen.length >= 5);
    expect(vllm.asked.filter((path) => path !== '/metrics').sort()).toEqual(['/v1/models', '/version']);
  });

  it('starts counting again after a restart of vLLM, and keeps the finished requests', async () => {
    const { counters } = vllm.state;
    Object.assign(counters, { stop: 5, output: 100 });
    await watch(false);
    counters.stop = 6;
    await until(({ requests }) => requests.length === 1);
    Object.assign(counters, { started: 2000, stop: 0, output: 0 });
    const after = await until(({ vllm: { startedAt } }) => startedAt === 2_000_000);
    expect(after.requests).toHaveLength(1);
    expect(after.recent).toBeNull();
    expect(after.rates.gen).toBeNull();
    counters.stop = 1;
    await until(({ requests }) => requests.length === 2);
  });

  it('says what is wrong when there is nothing to read', async () => {
    vllm.state.metrics = 'other_metric 1';
    await watch(false);
    expect((await until(() => true)).notes[0]).toContain("is not vLLM's");
    collector!.stop();
    collector = new Collector({ url: 'http://127.0.0.1:1', host: false });
    await collector.start();
    expect(collector.snapshot).toMatchObject({ state: 'down', queue: null, total: null, timings: [], models: [] });
    expect(collector.snapshot!.notes[0]).toContain('still loading the model');
  });

  it('takes the model from the metrics when vLLM wants an API key', async () => {
    vllm.state.key = true;
    await watch(false);
    const { models, notes } = await until(() => true);
    expect(models).toEqual([{ name: 'example/model', root: null, parent: null, maxContext: null }]);
    expect(notes[0]).toContain('API key');
  });

  it('keeps two minutes of history', async () => {
    collector = new Collector({ url: vllm.url, host: false });
    const { collect } = collector as unknown as { collect(): Promise<Snapshot> };
    let last: Snapshot | undefined;
    for (let i = 0; i < HISTORY_LENGTH + 5; i++) last = await collect.call(collector);
    expect(last!.history.running).toHaveLength(HISTORY_LENGTH);
  });
});

describe('Collector beside vLLM', () => {
  it.each([['on the machine', false], ['in Docker, under another port', true]])('finds its processes and clients %s', async (_, container) => {
    machine = fakeMachine(vllm.url, container);
    await watch(true);
    const { host, connections, notes, mode, alerts } = await until(({ host }) => host?.gpu && host.processes.some(({ gpuMemory }) => gpuMemory) && host.gpus[0]?.throttle);
    expect(mode).toBe('full');
    expect(host!.processes.map(({ pid, kind, server }) => [pid, kind, server])).toEqual([[200, 'server', true], [201, 'EngineCore', false], [199, 'Worker_TP0', false]]);
    expect(host!.processes.every((process) => process.container === container)).toBe(true);
    expect(host!.processes[1]).toMatchObject({ memory: 2048 * 1024, threads: 9, uptimeMs: 600_000, gpuMemory: 512 * 1024 ** 2 });
    expect(host!.mem).toEqual({ used: 600 * 1024, total: 1000 * 1024 });
    expect(connections).toEqual({ total: 1, clients: [{ address: '192.0.2.21', count: 1 }] });
    expect(alerts).toEqual(['GPU 0 slowed down: heat']);
    expect(notes).toEqual([]);
  });

  it('never shows the API key', async () => {
    machine = fakeMachine(vllm.url);
    await watch(true);
    const snapshot = await until(({ host }) => host?.settings);
    expect(snapshot.host!.settings).toEqual({ 'max-model-len': '4096', port: new URL(vllm.url).port });
    expect(JSON.stringify(snapshot)).not.toContain(API_KEY);
  });

  it('goes on without a GPU and without a process', async () => {
    machine = fakeMachine(vllm.url);
    machine.withoutGpu();
    machine.remove('proc/200');
    await watch(true);
    const { notes, host } = await until(({ notes }) => notes.length === 2);
    expect(notes).toEqual(['No vLLM process found on this machine', 'No GPU readings: nvidia-smi is not available']);
    expect(host).toMatchObject({ processes: [], settings: null, gpu: null });
  });
});

describe('processes', () => {
  const found = (pid: number, over: Partial<FoundProcess> = {}): FoundProcess => ({ pid, parent: 1, kind: 'server', server: true, container: false, port: 8000, settings: {}, ...over });

  it('knows the ways to start vLLM, and nothing else', () => {
    const kind = (...argv: string[]) => parseProcess(1, argv, 0, '')?.port;
    expect(kind('vllm', 'serve', 'm')).toBe(8000);
    expect(kind('/x/.venv/bin/python3', '/x/.venv/bin/vllm', 'serve', 'm', '--port', '9000')).toBe(9000);
    expect(kind('python', '-m', 'vllm.entrypoints.openai.api_server', '--port=9001')).toBe(9001);
    expect(kind('vllm', 'serve', '--port', 'x')).toBe(8000);
    for (const argv of [['docker', 'run', '--name', 'vllm', 'serve'], ['bash', './vllm.sh'], ['vllm', 'bench'], ['grep', 'vllm', 'serve'], ['python3', 'x.py', 'vllm']]) expect(kind(...argv)).toBeUndefined();
  });

  it('publishes chosen options only', () => {
    expect(settingsOf(['m', '--api-key', 'k', '--enable_auto_tool_choice', '--max_model_len', '5', '--hf-token=t', '--speculative-config', '{"method":"mtp","num_speculative_tokens":3,"model":"/private"}', '--quantization', 'x'.repeat(90)]))
      .toEqual({ 'max-model-len': '5', 'enable-auto-tool-choice': 'on', 'speculative-config': 'mtp, 3 tokens ahead' });
    expect(settingsOf(['--speculative-config', 'not json'])).toEqual({});
  });

  it('picks the server behind the port', () => {
    const pids = (all: FoundProcess[], port: number) => familyOf(all, port).map(({ pid }) => pid);
    expect(pids([found(1), found(2, { port: 9000 })], 9000)).toEqual([2]);
    expect(pids([found(1, { port: 9000 }), found(2, { container: true })], 7000)).toEqual([2]);
    expect(pids([found(1, { container: true }), found(2, { container: true, port: 9000 })], 9000)).toEqual([2]);
    expect(pids([found(1, { container: true }), found(2, { container: true })], 9000)).toEqual([]);
    expect(pids([found(5), found(3, { server: false, parent: 4 }), found(4, { server: false, parent: 5 }), found(6, { server: false, parent: 9 })], 8000)).toEqual([5, 4, 3]);
  });
});

describe('host', () => {
  it('reads cards, slowdowns and connections', () => {
    expect(parseGpu('0, NVIDIA GB10, 96, 60, 34.6, [N/A], 2509, 3003, [N/A], [N/A], [N/A], P0, 580.1, F:01:00.0')).toMatchObject({ name: 'NVIDIA GB10', util: 96, powerLimit: null, memTotal: null });
    expect(parseGpu('NVIDIA-SMI has failed')).toBeNull();
    expect(parseThrottle('0, 0x84, 5000, 10, [N/A]')).toEqual({ index: 0, throttle: { reasons: ['power limit', 'power supply'], powerMs: 5, heatMs: 0.01 } });
    expect(parseThrottle('nonsense')).toBeNull();
    expect(Object.fromEntries(parseConnections(' 0: 0100007F:1F40 020200C0:C001 01\n 1: 0100007F:1F40 020200C0:C002 06\n 2: 00000000000000000000000001000000:1F40 0000000000000000FFFF0000020200C0:C003 01\n 3: 0:1F40 B80D0120000000000000000001000000:1 01', 8000)))
      .toEqual({ '192.0.2.2': 2, '2001:db8::1': 1 });
  });
});

describe('alerts', () => {
  const quiet = { queue: sample.queue, total: sample.total, recent: sample.recent, requests: [], models: sample.models, history: emptyHistory(), host: null, now: sample.at };
  it('has none when all is well', () => expect(findAlerts(quiet)).toEqual([]));

  it.each([
    ['a lasting queue', { queue: { ...sample.queue!, waiting: 2 }, history: { ...emptyHistory(), waiting: Array(15).fill(2) } }, '2 waiting'],
    ['a full cache', { queue: { ...sample.queue!, cacheUsed: 0.93 } }, 'Cache 93% full'],
    ['requests pushed out', { recent: { ...sample.recent!, preemptions: 4 } }, '4 pushed out'],
    ['failures', { recent: { ...sample.recent!, reasons: { error: 1 } } }, '1 failed inside vLLM'],
    ['refused calls', { recent: { ...sample.recent!, refused: 3 } }, '3 calls refused'],
    ['less reuse than before', { recent: { ...sample.recent!, prompt: 100_000, reused: 20_000 } }, 'Cache reuse fell to 20%, from 94%'],
    ['a prompt close to the limit', { requests: [{ ...sample.requests[0]!, at: sample.at, prompt: 243_000 }] }, 'A prompt reached 93%'],
    ['full memory', { host: { ...sample.host!, mem: { used: 97, total: 100 } } }, '97% full'],
  ])('warns about %s', (_, over, text) => {
    const alerts = findAlerts({ ...quiet, ...over });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain(text);
  });

  it('does not take a request that just came in for a queue', () => expect(findAlerts({ ...quiet, queue: { ...sample.queue!, waiting: 2 }, history: { ...emptyHistory(), waiting: [0, 2] } })).toEqual([]));
});
