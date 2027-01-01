import { renderToString } from 'ink';
import { render } from 'ink-testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '../src/source.js';
import type { Snapshot } from '../src/types.js';
import { App, Screen, VIEWS } from '../src/ui/app.js';
import { clean, duration, spark, tokens } from '../src/ui/format.js';
import { sectionsOf, visible } from '../src/ui/rows.js';
import { THEMES } from '../src/ui/widgets.js';
import { down, remote, sample } from './sample.js';

const screen = (over: Partial<Parameters<typeof Screen>[0]> = {}) => {
  const width = over.width ?? 110;
  return renderToString(
    <Screen
      snapshot={sample} error={null} stale={false} frozen={false} label="local" view={0} theme={THEMES[0]!} width={width} height={34}
      filter="" typing={false} selected={0} detail={null} help={false} {...over}
    />,
    { columns: width },
  );
};
const busy: Snapshot = { ...sample, alerts: ['one', 'two', 'three', 'four'], queue: { running: 9, waiting: 4, waitingBy: { capacity: 3, deferred: 1 }, cacheUsed: 0.95 } };

describe('Screen', () => {
  it('shows the state, totals, speed and requests on one page', () => {
    const text = screen();
    for (const part of ['[LIVE]', '● Generating', '2 running, 0 waiting', '120 requests, 2 length, 3 refused   11.8M tokens in, 94% reused   38K out   up 35m59s', 'Last 10 min', '50.0 tok/s', '2 x 25.0 avg', '61.5 / 122 GB', '99,063', '98%', '38.4s', 'x3']) {
      expect(text).toContain(part);
    }
  });

  it.each([[80, 23], [80, 30], [110, 34], [140, 50]])('fits every view in %i x %i with its key line', (width, height) => {
    for (const snapshot of [sample, remote, down, busy]) {
      VIEWS.forEach((_, view) => {
        const lines = screen({ snapshot, view, width, height }).split('\n');
        expect(lines.length).toBeLessThanOrEqual(height);
        expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(width);
        expect(lines.at(-1)).toContain('q quit');
      });
    }
  });

  it('never shows a missing reading as zero', () => {
    VIEWS.forEach((_, view) => expect(screen({ snapshot: { ...down, host: null }, view })).not.toMatch(/\b0(\.0)? ?(tok\/s|%|W|°C|running)/));
    expect(screen({ snapshot: down })).toContain('-- tok/s');
    expect(screen({ snapshot: down })).toContain('[No answer]');
  });

  it('shows first token and guesses instead of the machine when there is none to read', () => {
    expect(screen()).toContain('GPU load');
    const text = screen({ snapshot: remote });
    for (const part of ['First token', '9 in 10 below 2.5s', 'Guesses right', '45%']) expect(text).toContain(part);
    expect(text).not.toContain('GPU load');
    expect(screen({ snapshot: remote, view: 5 })).toContain('vllm-monitor serve');
  });

  it('explains the queue and the cache', () => {
    const text = screen({ view: 1, snapshot: busy });
    for (const part of ['3 for room, 1 deferred', '95%', '2.2M tokens   room for 8.2 requests', '90%  last 10 min', '94%  since start', '1st guess right', '66%', '26%']) expect(text).toContain(part);
    const plain = screen({ view: 1, snapshot: { ...sample, cache: { ...sample.cache!, prefixCaching: false }, total: { ...sample.total!, acceptedAt: [] }, recent: null } });
    expect(plain).toContain('off: vLLM runs without prefix caching');
    expect(plain).not.toContain('Speculative');
  });

  it('lists requests and calls, and filters the requests', () => {
    const text = screen({ view: 2 });
    for (const part of ['Finished requests (30)', '118 stop   2 length   0 error   3 refused', '4xx   POST /v1/chat/completions']) expect(text).toContain(part);
    expect(screen({ view: 2, filter: 'length' })).toContain('Finished requests (1)');
    expect(screen({ view: 2, filter: 'nothing' })).toContain('No request matches');
  });

  it('marks what is only known to be below or above', () => {
    const text = screen({ view: 3 });
    for (const part of ['<300ms', '>3m20s', '>200,000', 'Since start']) expect(text).toContain(part);
  });

  it('shows models, adapters and options', () => {
    const text = screen({ view: 4 });
    for (const part of ['Served models (2)', 'vLLM 0.37.0', '256K', 'adapter of example/model', 'stored as fp8_ds_mla', 'gpu-memory-utilization  0.65']) expect(text).toContain(part);
    expect(screen({ view: 4, snapshot: remote })).toContain('beside vLLM');
  });

  it.each([[80, 23], [110, 34], [140, 50]])('keeps cards, processes and clients on the Hardware view in %i x %i', (width, height) => {
    const text = screen({ view: 5, width, height });
    for (const part of ['0 GB10', '2,522 / 3,003', 'shared', 'EngineCore', '2400', '90.4', '34m05s', '192.0.2.21 x5']) expect(text).toContain(part);
  });

  it('tells lost connections, old readings and a frozen screen apart', () => {
    expect(screen({ error: 'it broke' })).toMatch(/\[DISCONNECTED\][\s\S]*! it broke\. Showing the last reading/);
    expect(screen({ stale: true })).toContain('[STALE]');
    expect(screen({ frozen: true })).toContain('[FROZEN]');
  });
});

describe('Themes', () => {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  it.each(THEMES.map((theme) => [theme.name, theme] as const))('%s can be read on its background', (name, theme) => {
    const ground = name === 'light' ? '#FFFFFF' : '#0C0C0C';
    for (const color of [theme.accent, theme.live, theme.reading, theme.warn, theme.error]) if (color) expect(contrast(color, ground)).toBeGreaterThanOrEqual(4);
    expect(contrast(theme.ink, theme.badge)).toBeGreaterThanOrEqual(4);
  });
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const colors = (depth: number) => Object.assign(process.stdout, { getColorDepth: () => depth });
/** The testing library's terminal has no height, and Ink then takes that of the window the tests run in. */
const openApp = (source: Source) => {
  const app = render(<App source={source} />);
  Object.assign(app.stdout, { rows: 24 }).emit('resize');
  return app;
};
const pushed = () => {
  const source = { push: (_: Snapshot) => {}, label: 'test', start(listener: Parameters<Source['start']>[0]) {
    source.push = (snapshot) => listener({ snapshot, error: null });
    source.push(sample);
    return () => {};
  } };
  return source;
};

describe('Logo', () => {
  const depth = process.stdout.getColorDepth;
  afterEach(() => void Object.assign(process.stdout, { getColorDepth: depth }));
  const drawn = (over: Parameters<typeof screen>[0]) => screen(over).split('\n').filter((line) => /[▀▄]/.test(line)).length;

  it('fills the screen until the first reading, whole or not at all', () => {
    colors(24);
    for (const height of [14, 16, 24, 25, 50]) {
      expect([height, drawn({ snapshot: null, height })]).toEqual([height, height < 16 ? 0 : 9]);
      expect(screen({ snapshot: null, height })).toContain('Connecting…');
    }
    expect(screen({ snapshot: null, error: 'refused' })).toContain('refused. Retrying.');
    colors(4);
    expect(drawn({ snapshot: null, height: 40 })).toBe(0);
  });

  it('stays for a second when the first reading comes at once, or until a key', async () => {
    colors(24);
    const [waiting, hurried] = [openApp(pushed()), openApp(pushed())];
    await wait(100);
    expect(waiting.lastFrame()).toContain('Connecting…');
    hurried.stdin.write('3');
    await vi.waitFor(() => expect(hurried.lastFrame()).toContain('Finished requests (30)'));
    await vi.waitFor(() => expect(waiting.lastFrame()).toContain('2 running'), { timeout: 3000 });
    for (const app of [waiting, hurried]) app.unmount();
  });

  it('leaves the whole help readable', () => {
    colors(24);
    for (const [width, height] of [[80, 24], [80, 40], [140, 50]] as const) expect(screen({ help: true, width, height }).replace(/\s+/g, ' ')).toContain('not counted by vLLM at all.');
  });
});

describe('Details', () => {
  const opened = (view: number, index: number, over = {}) => screen({ view, height: 50, detail: { row: sectionsOf(view, sample, '').flat()[index]!, gone: false, offset: 0, ...over } });

  it.each([
    [0, 0, ['Request', 'the answer was complete', '38.4s (96%)', '97,152 (98%)', '20.2 tok/s', 'of at most 163,081']],
    [0, 1, ['3 requests that finished together', 'on average']],
    [2, 2, ['longest answer', '1 times, for lack of cache']],
    [3, 0, ['First token', 'below <300ms', 'Last 10 min', 'Since vLLM started']],
    [4, 1, ['helper', '/models/helper', 'example/model', '262,144 tokens', 'vLLM options']],
    [5, 0, ['NVIDIA GB10', '9m53s since the driver', 'shared with the CPU']],
    [5, 1, ['vLLM server', 'on the machine itself', 'disable-access-log-for-endpoints /metrics']],
    [5, 2, ['vLLM EngineCore', '90.4 GB']],
    [5, 3, ['Connected clients', '5 open']],
  ])('opens row %#: view %i, row %i', (view, index, parts) => {
    const text = opened(view, index).replace(/ +/g, ' ');
    for (const part of parts) expect(text).toContain(part);
  });

  it('fits every row of every view in a small terminal', () => {
    VIEWS.forEach((_, view) => sectionsOf(view, sample, '').flat().forEach((row) => {
      const lines = screen({ view, width: 80, height: 23, detail: { row, gone: true, offset: 0 } }).split('\n');
      expect(lines.length).toBeLessThanOrEqual(23);
      expect(lines.at(-1)).toContain('Esc back');
    }));
  });

  it('keeps the selected row in the part that is shown', () => {
    const items = Array.from({ length: 30 }, (_, i) => i);
    for (const selected of [0, 7, 15, 29]) {
      const part = visible(items, 10, selected);
      expect([part.items.length, part.items[part.selected]]).toEqual([10, selected]);
    }
    expect(visible(items, 10, -1)).toMatchObject({ start: 0, selected: -1 });
  });
});

describe('App', () => {
  const typist = (app: ReturnType<typeof openApp>) => async (...keys: string[]) => {
    for (const key of keys) {
      app.stdin.write(key);
      await wait(40);
    }
    return app.lastFrame()!;
  };

  it('selects, opens and closes rows, and stays on a row when new ones come in', async () => {
    const source = pushed();
    const app = openApp(source);
    const type = typist(app);
    await type('3');
    expect(await type('j', 'j', '\r')).toContain('longest answer');
    source.push({ ...sample, requests: [{ ...sample.requests[0]!, key: 'new' }, ...sample.requests] });
    expect(await type('\r', '\r')).toContain('longest answer');
    source.push({ ...sample, requests: [] });
    expect(await type('x')).toContain('no longer listed');
    expect(await type('\u001b')).toContain('Finished requests (0)');
    source.push(sample);
    expect(await type('6', 'n', '\r')).toContain('vLLM server');
    expect(await type('\u001b', '\u001b[F', '\r')).toContain('Connected clients');
    app.unmount();
  });

  it('switches views, filters, freezes, changes theme and helps', async () => {
    const source = pushed();
    const app = openApp(source);
    const type = typist(app);
    expect(await type('2', '\t')).toContain('[3 Requests]');
    expect(await type('/', 'length')).toContain('Finished requests (1)');
    await type('\r', ' ');
    source.push({ ...sample, requests: [] });
    expect(await type('t')).toMatch(/\[FROZEN\][\s\S]*Finished requests \(1\)/);
    expect(await type('?')).toContain('change view');
    expect(await type('\u001b', '\u001b', ' ')).toContain('[LIVE]');
    app.unmount();
  });
});

describe('format', () => {
  it('formats durations, token counts and sparklines', () => {
    expect([0, 0.03, 760, 8700, 600_017, 3_720_000, null].map(duration)).toEqual(['0.0s', '0.0ms', '760ms', '8.7s', '10m00s', '1h02m', '--']);
    expect([999, 38_102, 11_812_455, null].map(tokens)).toEqual(['999', '38K', '11.8M', '--']);
    expect(spark([0, null, 100], 5, 0, 100)).toBe('  ▁ █');
  });

  it('takes terminal control characters out of server text', () => expect(clean({ a: ['x\u001b[2Jy\u202e'] })).toEqual({ a: ['x [2Jy '] }));
});
