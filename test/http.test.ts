import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { NetworkInterfaceInfo } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchJson, fetchText } from '../src/http.js';
import { createMonitorServer, isLoopback, monitorUrls, signedInLink } from '../src/server.js';
import { readMonitor, remoteSource, type Update } from '../src/source.js';
import { logo } from '../src/web/logo.js';
import { PAGE } from '../src/web/page.js';
import { SCRIPT } from '../src/web/script.js';
import { fakeVllm, listen } from './fake.js';
import { sample } from './sample.js';

const open: Server[] = [];
const serve = (server: Server) => {
  open.push(server);
  return listen(server);
};
afterEach(() => {
  for (const server of open.splice(0)) server.close();
});

describe('monitor over HTTP', () => {
  it('hands the client the same snapshot', async () => expect(await readMonitor(await serve(createMonitorServer(() => sample)))).toEqual(sample));

  it('needs the token when one is set', async () => {
    const url = await serve(createMonitorServer(() => sample, 'secret'));
    await expect(readMonitor(url)).rejects.toThrow('VLLM_MONITOR_TOKEN');
    await expect(readMonitor(url, 'wrong')).rejects.toThrow('VLLM_MONITOR_TOKEN');
    expect((await readMonitor(url, 'secret'))!.mode).toBe('full');
  });

  it('says when it is starting, speaks another version or is broken', async () => {
    await expect(readMonitor(await serve(createMonitorServer(() => null)))).rejects.toThrow('is starting');
    await expect(readMonitor(await serve(createServer((_, res) => res.end('{"schema":9}'))))).rejects.toThrow('update both sides');
    await expect(readMonitor(await serve(createServer((_, res) => res.writeHead(500).end())))).rejects.toThrow('answered 500');
  });

  it('only answers reads of its own paths', async () => {
    const url = await serve(createMonitorServer(() => sample));
    expect((await fetch(`${url}/api/snapshot`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${url}/metrics`)).status).toBe(404);
    expect(await (await fetch(`${url}/healthz`)).json()).toEqual({ ok: true });
  });

  it('serves the dashboard without a token, and without readings', async () => {
    const response = await fetch(`${await serve(createMonitorServer(() => sample, 'secret'))}/`);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).not.toContain(sample.models[0]!.name);
    expect(html).not.toContain('secret');
    const policy = response.headers.get('content-security-policy');
    for (const tag of ['script', 'style']) {
      const inline = html.split(`<${tag}>`)[1]!.split(`</${tag}>`)[0]!;
      expect(policy).toContain(`${tag}-src 'sha256-${createHash('sha256').update(inline).digest('base64')}'`);
    }
  });

  it('shows the logo in the page and its tab, the same as in the README', () => {
    expect(decodeURIComponent(/<link rel="icon" href="data:image\/svg\+xml,([^"]+)">/.exec(PAGE)![1]!)).toBe(logo(''));
    expect(readFileSync(new URL('../assets/logo.svg', import.meta.url), 'utf8')).toBe(logo('role="img" aria-label="vllm-monitor"'));
  });

  it('has every element its script fills in', () => {
    const used = new Set([...SCRIPT.matchAll(/(?:\$|table|update|badge)\('([\w-]+)'/g)].map((match) => match[1]!));
    expect([...used]).toEqual(expect.arrayContaining(['requests', 'queue', 'cache', 'guesses', 'gpus', 'detail-body']));
    for (const id of used) expect(PAGE).toContain(`id="${id}"`);
    expect(() => new Function(SCRIPT)).not.toThrow();
  });

  it('limits what it takes in, and how long it waits', async () => {
    const url = await serve(createServer((req, res) => (req.url === '/big' ? res.end('x'.repeat(5000)) : req.url === '/text' ? res.end('hello') : undefined)));
    await expect(fetchText(`${url}/big`, { maxBytes: 1000 })).rejects.toThrow('too much data');
    await expect(fetchText(`${url}/never`, { timeoutMs: 50 })).rejects.toThrow('did not answer in time');
    await expect(fetchJson(`${url}/text`)).rejects.toThrow('/text did not answer with JSON');
  });
});

describe('remoteSource', () => {
  const first = (source: ReturnType<typeof remoteSource>) => new Promise<[Update, () => void]>((resolve) => {
    const stop = source.start((update) => resolve([update, () => stop()]));
  });

  it('follows a monitor server, and reports when it goes away', async () => {
    const server = createMonitorServer(() => sample);
    const updates: Update[] = [];
    const stop = remoteSource(await serve(server), undefined, 20).start((update) => updates.push(update));
    await vi.waitFor(() => expect(updates.length).toBeGreaterThan(1));
    expect(updates[0]).toEqual({ snapshot: sample, error: null });
    server.close();
    await vi.waitFor(() => expect(updates.at(-1)).toMatchObject({ snapshot: null, error: expect.stringContaining('ECONNREFUSED') }));
    stop();
  });

  it.each([['', false], [' that wants an API key', true]])('reads a plain vLLM%s itself, after asking only once for a monitor', async (_, key) => {
    const vllm = await fakeVllm();
    vllm.state.key = key;
    const updates: Update[] = [];
    const stop = remoteSource(vllm.url, undefined, 100).start((update) => updates.push(update));
    await vi.waitFor(() => expect(updates.length).toBeGreaterThan(2), { timeout: 3000 });
    stop();
    expect(updates[0]!.snapshot).toMatchObject({ mode: 'basic', state: 'idle', host: null });
    expect(vllm.asked.filter((path) => path === '/api/snapshot')).toHaveLength(1);
    await vllm.close();
  });

  it('stops before the first answer without a trace', async () => {
    const [update, stop] = await first(remoteSource(await serve(createMonitorServer(() => sample))));
    stop();
    expect(update.error).toBeNull();
  });
});

describe('addresses', () => {
  it('prints those that can be opened, and a link that carries the token after the #', () => {
    const address = (address: string, family: 'IPv4' | 'IPv6', internal = false) => ({ address, family, internal }) as NetworkInterfaceInfo;
    const interfaces = { lo: [address('127.0.0.1', 'IPv4', true)], eth0: [address('192.0.2.10', 'IPv4'), address('fe80::1', 'IPv6')], docker0: [address('172.17.0.1', 'IPv4')] };
    expect(monitorUrls('0.0.0.0', 11436, interfaces)).toEqual(['http://127.0.0.1:11436', 'http://192.0.2.10:11436']);
    expect(monitorUrls('::1', 80, interfaces)).toEqual(['http://[::1]:80']);
    expect(new URLSearchParams(new URL(signedInLink('http://h:1', 'a+b/&#c')).hash.slice(1)).get('token')).toBe('a+b/&#c');
  });

  it('knows which stay on this machine', () => {
    expect(['127.0.0.1', '127.1.2.3', '::1', 'localhost'].every(isLoopback)).toBe(true);
    expect(['0.0.0.0', '::', '192.0.2.5', '127.0.0.1.example.com'].some(isLoopback)).toBe(false);
  });
});
