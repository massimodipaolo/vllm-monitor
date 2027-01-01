/** Runs in the browser. Plain JavaScript without backticks, so it can sit in a template. All text goes through textContent, never innerHTML. */
export const SCRIPT = String.raw`
'use strict';
const TOKEN_KEY = 'vllm-monitor-token';
const HISTORY = 120;
const GIB = 1024 ** 3;
const $ = (id) => document.getElementById(id);

const clean = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ');
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children) node.append(child instanceof Node ? child : document.createTextNode(clean(child)));
  return node;
}

const fixed = (value, digits = 0) =>
  value == null ? '--' : value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const gib = (value, digits = 1) => fixed(value == null ? null : value / GIB, digits);
const tokens = (value) => (value == null ? '--' : value >= 1e6 ? (value / 1e6).toFixed(1) + 'M' : value >= 10000 ? Math.round(value / 1000) + 'K' : fixed(value));
const mega = (value) => fixed(value == null ? null : value / 1e6, 1);
const kilo = (value) => (value == null ? '--' : value >= 1024 ? Math.round(value / 1024) + 'K' : String(Math.round(value)));
const ratio = (part, whole) => (part == null || !whole ? null : part / whole);
const percent = (value) => (value == null ? '--' : Math.round(value * 100) + '%');
const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { hour12: false });
function duration(ms) {
  if (ms == null) return '--';
  if (ms > 0 && ms < 999.5) return (ms < 10 ? ms.toFixed(1) : Math.round(ms)) + 'ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
  const whole = Math.round(ms / 1000);
  const pad = (n) => String(n).padStart(2, '0');
  if (whole < 3600) return Math.floor(whole / 60) + 'm' + pad(whole % 60) + 's';
  return Math.floor(whole / 3600) + 'h' + pad(Math.floor((whole % 3600) / 60)) + 'm';
}

/** The link that serve prints carries the token after the #. It is taken out of the address bar at once. */
function tokenFromLink() {
  const found = new URLSearchParams(location.hash.slice(1)).get('token');
  if (found === null) return '';
  history.replaceState(null, '', location.pathname);
  return /^[\x21-\x7e]+$/.test(found) ? found : '';
}

let token = tokenFromLink() || sessionStorage.getItem(TOKEN_KEY) || '';
let snapshot = null;
let latest = null;
let latestError = null;
let paused = false;
let waitingForToken = false;
let busy = false;
let timer;
let receivedAt = Date.now();

const matches = (...fields) => {
  const filter = $('filter').value.trim().toLowerCase();
  return !filter || fields.join(' ').toLowerCase().includes(filter);
};

/** Replaces the children only when their data changed, so scrolling and text selection survive the polling. */
const drawn = new Map();
function update(id, data, build) {
  const key = JSON.stringify(data);
  if (drawn.get(id) === key) return;
  drawn.set(id, key);
  // New rows take the place of the old ones, so the keyboard focus has to move to the same row again.
  const focused = $(id).contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
  $(id).replaceChildren(...build());
  if (focused) [...$(id).querySelectorAll('[data-key]')].find((node) => node.dataset.key === focused)?.focus({ preventScroll: true });
}

/** Makes a row open its details, with the mouse and with the keyboard. */
function openable(node, key) {
  node.dataset.key = key;
  node.tabIndex = 0;
  return node;
}

function badge(id, text, kind) {
  $(id).textContent = text;
  $(id).className = 'badge ' + (kind || '');
}

const STATES = { idle: ['Idle', ''], reading: ['Reading', 'reading'], generating: ['Generating', 'generating'], asleep: ['Asleep', 'warning'], down: ['No answer', 'critical'] };

/** "Last 10 min", or less when the monitor has not been running that long. */
function recentTitle(s) {
  const ms = s.recent ? s.recent.ms : 0;
  return ms >= 60000 ? 'Last ' + Math.floor(ms / 60000) + ' min' : 'Last ' + Math.round(ms / 1000) + ' s';
}

/** vLLM's "capacity" means that the running requests leave no room for one more. */
const waitingText = (s) => Object.entries((s.queue && s.queue.waitingBy) || {}).filter((entry) => entry[1]).map(([reason, count]) => count + (reason === 'capacity' ? ' for room' : ' ' + reason)).join(', ');

/** Twelve charts: what vLLM does first, then the machine. Those without a machine to read are left out. */
function metrics(s) {
  const { host, history, rates, cache, connections } = s;
  const queue = s.queue || {};
  const recent = s.recent || {};
  const last = recentTitle(s).toLowerCase();
  const timing = s.timings.find((own) => own.name === 'ttft');
  const ttft = timing && timing.recent;
  const why = waitingText(s);
  const share = (v) => percent(v);
  const traffic = [
    { title: 'Writing', value: fixed(rates.gen, 1) + ' tok/s', series: history.gen, low: 0, show: (v) => fixed(v, 1) + ' tok/s',
      note: queue.running > 1 && rates.gen ? queue.running + ' x ' + fixed(rates.gen / queue.running, 1) + ' avg' : 'all requests' },
    { title: 'Reading', value: fixed(rates.reading) + ' tok/s', series: history.reading, low: 0, show: (v) => fixed(v) + ' tok/s', note: 'without the cached part' },
    { title: 'Running', value: fixed(queue.running), series: history.running, low: 0, show: (v) => fixed(v), note: 'requests' },
    { title: 'Waiting', value: fixed(queue.waiting), series: history.waiting, low: 0, show: (v) => fixed(v), note: why || 'requests' },
    { title: 'Cache in use', value: percent(queue.cacheUsed), series: history.cache, low: 0, high: 1, show: share, note: cache && cache.tokens ? 'of ' + tokens(cache.tokens) + ' tokens' : '' },
    { title: 'Prompt reused', value: percent(ratio(recent.reused, recent.prompt)), series: history.reuse, low: 0, high: 1, show: share, note: last },
    { title: 'First token', value: duration(ttft && ttft.mean), series: history.ttft, low: 0, show: duration, note: ttft && ttft.p90 != null ? '9 in 10 below ' + duration(ttft.p90.value) : last },
    { title: 'Guesses right', value: percent(ratio(recent.accepted, recent.drafted)), series: history.accepted, low: 0, high: 1, show: share, note: 'speculative decoding' },
  ];
  if (!host) return traffic;
  const gpu = host.gpu;
  const shared = !gpu || gpu.memTotal == null;
  const total = shared ? host.mem.total : gpu.memTotal;
  const busy = (queue.running || 0) + (queue.waiting || 0);
  return [...traffic,
    { title: 'GPU load', value: fixed(gpu && gpu.util) + ' %', series: history.gpu, low: 0, high: 100, show: (v) => fixed(v) + ' %', note: gpu ? gpu.name : 'no reading' },
    { title: shared ? 'Memory' : 'VRAM', value: gib(shared ? host.mem.used : gpu.memUsed) + ' / ' + gib(total, 0) + ' GB', series: history.mem, low: 0, high: total || undefined,
      show: (v) => gib(v) + ' GB', note: shared ? 'CPU and GPU' : 'graphics memory' },
    { title: 'GPU temp', value: fixed(gpu && gpu.temp) + ' °C', series: history.temp, low: 20, high: 100, show: (v) => fixed(v) + ' °C', note: gpu && gpu.power != null ? fixed(gpu.power) + ' W' : '' },
    { title: 'Connections', value: fixed(connections && connections.total), series: history.conns, low: 0, show: (v) => fixed(v),
      note: connections ? Math.max(0, connections.total - busy) + ' without a request' : 'no reading' },
  ];
}

const SVG = 'http://www.w3.org/2000/svg';
function createTile() {
  const title = el('div', 'muted');
  const value = el('div', 'value');
  const note = el('div', 'note');
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + (HISTORY - 1) + ' 48');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  svg.append(path);
  const cross = el('div', 'cross');
  const tip = el('div', 'tip');
  cross.hidden = tip.hidden = true;
  const plot = el('div', 'plot', svg, cross, tip);
  let metric = null;
  let hover = null;
  const drawTip = () => {
    cross.hidden = tip.hidden = hover === null || !metric;
    if (tip.hidden) return;
    const ago = Math.round((1 - hover) * (HISTORY - 1));
    const sample = metric.series[metric.series.length - 1 - ago];
    const left = (1 - ago / (HISTORY - 1)) * 100;
    cross.style.left = left + '%';
    tip.style.left = Math.max(25, Math.min(75, left)) + '%';
    tip.textContent = (sample == null ? 'no reading' : metric.show(sample)) + (ago ? ' · ~' + ago + ' s ago' : ' · now');
  };
  plot.addEventListener('pointermove', (event) => {
    const box = plot.getBoundingClientRect();
    hover = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    drawTip();
  });
  for (const name of ['pointerleave', 'pointercancel']) plot.addEventListener(name, () => { hover = null; drawTip(); });
  return {
    node: el('div', 'card', title, value, note, plot),
    draw(next) {
      metric = next;
      title.textContent = next.title;
      value.textContent = value.title = next.value;
      note.textContent = note.title = clean(next.note);
      const known = next.series.filter((v) => v !== null);
      const high = Math.max(next.high === undefined ? Math.max(...known, 0) : next.high, next.low + 1e-9);
      let line = '';
      let pen = false;
      next.series.forEach((v, i) => {
        if (v === null) { pen = false; return; }
        const x = HISTORY - next.series.length + i;
        const y = 47 - Math.max(0, Math.min(1, (v - next.low) / (high - next.low))) * 45;
        // The zero-length segment makes a sample with gaps on both sides visible as a dot.
        line += pen ? 'L' + x + ' ' + y.toFixed(1) : 'M' + x + ' ' + y.toFixed(1) + 'h0';
        pen = true;
      });
      path.setAttribute('d', line);
      drawTip();
    },
  };
}
const tiles = Array.from({ length: 12 }, createTile);
$('tiles').append(...tiles.map((tile) => tile.node));

function bar(value, kind) {
  const fill = el('i');
  fill.style.width = Math.max(0, Math.min(1, value || 0)) * 100 + '%';
  return el('div', 'bar ' + kind, fill);
}

/** Columns are [title, isNumber]. A cell is text or a node. Rows with a key can be opened. */
function table(id, columns, rows, empty, keys) {
  update(id, [keys, rows.map((row) => row.map((cell) => (cell instanceof Node ? cell.className + cell.textContent : cell))), empty], () => {
    if (!rows.length) return [el('div', 'muted', empty)];
    const kind = (i) => (columns[i][1] ? 'num' : '');
    const head = el('tr', '', ...columns.map((column, i) => el('th', kind(i), column[0])));
    const body = rows.map((row, r) => {
      const node = el('tr', '', ...row.map((cell, i) => el('td', kind(i), cell)));
      return keys ? openable(node, keys[r]) : node;
    });
    return [el('table', '', el('thead', '', head), el('tbody', '', ...body))];
  });
}

const limited = (value, limit, digits = 0) => fixed(value, digits) + (limit == null ? '' : ' / ' + fixed(limit, digits));

const reasonsText = (reasons) => Object.entries(reasons).filter(([reason, count]) => count && reason !== 'stop').map(([reason, count]) => ', ' + fixed(count) + ' ' + reason).join('');
const totalsText = (all) => fixed(all.requests) + ' requests' + reasonsText(all.reasons) + (all.refused ? ', ' + fixed(all.refused) + ' refused' : '') + ' · ' + tokens(all.prompt) + ' tokens in, ' + percent(ratio(all.reused, all.prompt)) + ' reused · ' + tokens(all.output) + ' out';

function drawSummary(s) {
  const up = s.vllm.startedAt === null ? '' : ' · up ' + duration(s.at - s.vllm.startedAt);
  $('since-start').textContent = s.total ? totalsText(s.total) + up : '--';
  $('recent-title').textContent = s.recent ? recentTitle(s) + ' ' : 'Recently ';
  $('recent').textContent = s.recent ? totalsText(s.recent) : '--';
  const host = s.host;
  $('system').textContent = host ? 'swap ' + gib(host.swap.used) + ' GB · system load ' + host.loadAverage.map((value) => value.toFixed(1)).join(' ') +
    ' · CPU ' + fixed(host.cpu.load) + ' % · disk read ' + mega(host.disk.read) + ' MB/s' : 'The machine is only visible through vllm-monitor serve, running beside vLLM.';
}

const meter = (label, value, note, kind) => el('div', 'meter', el('div', 'row', el('span', '', label), el('span', 'muted', percent(value) + (note ? ' · ' + note : ''))), bar(value, kind || ''));

function drawCache(s) {
  const { queue, cache, total, recent } = s;
  const last = recentTitle(s).toLowerCase();
  const waiting = waitingText(s);
  update('queue', [queue, total && total.preemptions], () => [el('dl', '',
    el('dt', '', 'Running'), el('dd', '', fixed(queue && queue.running)),
    el('dt', '', 'Waiting'), el('dd', '', fixed(queue && queue.waiting) + (waiting ? ', ' + waiting : '')),
    el('dt', '', 'Pushed out'), el('dd', '', fixed(total && total.preemptions) + ' since start, for lack of cache')) ]);
  const reuse = [ratio(recent && recent.reused, recent && recent.prompt), ratio(total && total.reused, total && total.prompt)];
  update('cache', [queue && queue.cacheUsed, cache, reuse, last], () => [
    meter('In use by running requests', queue && queue.cacheUsed),
    el('div', 'muted', tokens(cache && cache.tokens) + ' tokens' + (cache && cache.fullRequests ? ', room for ' + fixed(cache.fullRequests, 1) + ' requests of the longest length' : '')),
    ...(cache && cache.prefixCaching === false ? [el('div', 'badge warning', 'Reuse is off: vLLM runs without prefix caching')]
      : [meter('Prompt reused', reuse[0], last), meter('Prompt reused', reuse[1], 'since start')]),
  ]);
  const source = recent && recent.drafted ? recent : total;
  const shares = (source && source.acceptedAt) || [];
  $('guess-card').hidden = !shares.length;
  update('guesses', [shares, source && source.accepted, source === recent && last], () => [
    ...shares.map((value, i) => meter((['1st', '2nd', '3rd'][i] || i + 1 + 'th') + ' guess', value, '', 'reading')),
    meter('All guesses', ratio(source && source.accepted, source && source.drafted), source === recent ? last : 'since start', 'reading'),
  ]);
}

const TIMINGS = {
  ttft: ['First token', 'From the arrival of a request to the first token of its answer: waiting and reading.'],
  queue: ['Waiting', 'Time in the queue before vLLM started on a request.'],
  reading: ['Reading the prompt', 'Without what came from the cache.'],
  writing: ['Writing the answer', 'From the first token to the last, thinking included.'],
  total: ['Whole request', 'From arrival to the last token.'],
  gap: ['Between two tokens', 'Tokens that speculative decoding adds come together and count as one step.'],
  prompt: ['Prompt length', 'In tokens, those from the cache included.'],
  output: ['Answer length', 'In tokens, thinking included.'],
};
/** An average, or an estimate that can be below or above the one bound that is known. */
function showTiming(name, value) {
  const number = value && typeof value === 'object' ? value.value : value;
  const side = value && { below: '<', above: '>' }[value.side];
  return (side || '') + (name === 'prompt' || name === 'output' ? fixed(number) : duration(number));
}

function drawTimings(s) {
  const numbers = (name, own) => ['mean', 'p50', 'p90', 'p99'].map((key) => showTiming(name, own && own[key]));
  const last = recentTitle(s);
  for (const [id, pick] of [['timings', (own) => own.recent], ['timings-all', (own) => own.all]]) {
    table(id, [[''], ['Average', true], ['5 in 10', true], ['9 in 10', true], ['99 in 100', true]],
      s.timings.map((own) => [TIMINGS[own.name][0], ...numbers(own.name, pick(own))]), 'Not reported', s.timings.map((own) => 'timing ' + own.name));
  }
  $('timings-title').textContent = last;
}

function drawHardware(s) {
  const gpus = s.host ? s.host.gpus : [];
  table('gpus', [['Card'], ['Load', true], ['Temp', true], ['Memory GB', true], ['Power W', true], ['Clock MHz', true], ['State'], ['Fan', true], ['Bus'], ['Driver']],
    gpus.map((card) => [
      card.index + ' ' + card.name, fixed(card.util) + ' %', fixed(card.temp) + ' °C',
      card.memTotal === null ? 'shared' : gib(card.memUsed) + ' / ' + gib(card.memTotal), limited(card.power, card.powerLimit), limited(card.clock, card.clockMax),
      card.throttle && card.throttle.reasons.length ? el('span', 'badge warning', card.throttle.reasons.join(', ')) : card.pstate || '--', card.fan === null ? '--' : fixed(card.fan) + ' %', card.bus || '--', card.driver || '--',
    ]), 'No card reported by nvidia-smi', gpus.map((card) => 'gpu ' + card.index));
  const processes = s.host ? s.host.processes : [];
  table('processes', [['Process'], ['Runs in'], ['PID', true], ['CPU %', true], ['RAM GB', true], ['GPU GB', true], ['Threads', true], ['Up', true]],
    processes.map((process) => [
      process.kind, process.container ? 'container' : 'machine', String(process.pid), fixed(process.cpu), gib(process.memory), gib(process.gpuMemory), fixed(process.threads), duration(process.uptimeMs),
    ]), 'No vLLM process found', processes.map((process) => 'process ' + process.pid));
  const options = Object.entries((s.host && s.host.settings) || {});
  update('options', options, () => (options.length ? [el('dl', '', ...options.flatMap(([name, value]) => [el('dt', '', name), el('dd', '', value)]))] : [el('div', 'muted', 'No vLLM process found')]));
}

function drawHistory(all) {
  if (!$('history-box').open) return;
  const length = Math.max(...all.map((metric) => metric.series.length));
  const rows = Array.from({ length }, (_, ago) => ['~' + ago + ' s', ...all.map((metric) => {
    const value = metric.series[metric.series.length - 1 - ago];
    return value == null ? '--' : metric.show(value);
  })]);
  table('history', [['Ago'], ...all.map((metric) => [metric.title, true])], rows, 'No samples yet');
}

/** What is open: the key of its row and the last reading of it. */
let opened = null;
const known = (value, show) => (value == null ? null : show(value));
const share = (part, whole) => (part == null || !whole ? '' : ' (' + Math.round((100 * part) / whole) + '%)');
const when = (at) => new Date(at).toLocaleDateString('en-CA') + ' ' + clock(at);
const REASONS = { stop: 'the answer was complete', length: 'it reached the longest answer or context allowed', abort: 'it was cancelled', error: 'it failed inside vLLM', repetition: 'the model repeated itself', mixed: 'for different reasons' };
const optionsOf = (s, title) => (s.host && s.host.settings ? [title, ...Object.entries(s.host.settings)] : []);

// Entries are [label, value] or a heading. What is null is left out.
const DETAILS = {
  request: (r) => {
    const each = r.count > 1 ? ', on average' : '';
    return [r.count > 1 ? r.count + ' requests that finished together' : 'Request', [
      ['ended', when(r.at) + ', ' + (REASONS[r.reason] || r.reason)],
      ['note', r.count > 1 ? 'Between two readings vLLM only tells their sum, so these are averages.' : null],
      'Time',
      ['waiting', known(r.queuedMs, (v) => duration(v) + share(v, r.durationMs))],
      ['reading prompt', known(r.readingMs, (v) => duration(v) + share(v, r.durationMs))],
      ['writing answer', known(r.writingMs, (v) => duration(v) + share(v, r.durationMs))],
      ['total', known(r.durationMs, (v) => duration(v) + each)],
      'Tokens',
      ['prompt', known(r.prompt, (v) => fixed(v) + each)], ['reused from cache', known(r.reused, (v) => fixed(v) + share(v, r.prompt))],
      ['read speed', known(r.promptTps, (v) => fixed(v) + ' tok/s')],
      ['answer', known(r.output, (v) => fixed(v) + (r.maxOutput === null ? '' : ' of at most ' + fixed(r.maxOutput)))], ['write speed', known(r.tps, (v) => fixed(v, 1) + ' tok/s')],
      ['pushed out', r.preemptions ? fixed(r.preemptions) + ' times, for lack of cache' : null],
    ]];
  },
  timing: ({ name, all, recent }, s) => {
    const numbers = (own) => [['samples', fixed(own.count)], ['average', showTiming(name, own.mean)], ['half are below', showTiming(name, own.p50)], ['9 in 10 are below', showTiming(name, own.p90)], ['99 in 100 are below', showTiming(name, own.p99)]];
    return [TIMINGS[name][0], [['what it is', TIMINGS[name][1]], ['note', 'vLLM counts in ranges, so all but the average are estimates.'],
      ...(recent ? [recentTitle(s), ...numbers(recent)] : []), 'Since vLLM started', ...numbers(all)]];
  },
  model: (m, s) => [m.name, [['loaded from', m.root], ['adapter of', m.parent], ['longest context', known(m.maxContext, (v) => fixed(v) + ' tokens, prompt and answer together')], ...optionsOf(s, 'vLLM options')]],
  gpu: (card) => [card.name, [
    ['load', known(card.util, (v) => fixed(v) + ' %')], ['temperature', known(card.temp, (v) => fixed(v) + ' °C')],
    ['power', known(card.power, (v) => limited(v, card.powerLimit) + ' W')], ['clock', known(card.clock, (v) => limited(v, card.clockMax) + ' MHz')],
    ['memory', card.memTotal === null ? 'shared with the CPU' : gib(card.memUsed) + ' of ' + gib(card.memTotal) + ' GB'],
    ['fan', known(card.fan, (v) => fixed(v) + ' %')], ['state', card.pstate && card.pstate + ' (P0 is the fastest)'], ['driver', card.driver], ['bus', card.bus],
    'Slowed down',
    ...(card.throttle ? [
      ['now', card.throttle.reasons.join(', ') || 'no'],
      ['by power limit', known(card.throttle.powerMs, (v) => duration(v) + ' since the driver was loaded')],
      ['by heat', known(card.throttle.heatMs, (v) => duration(v) + ' since the driver was loaded')],
    ] : [['', 'this driver does not tell']]),
  ]],
  process: (p, s) => [p.server ? 'vLLM server' : 'vLLM ' + p.kind, [
    ['process', p.pid], ['runs', p.container ? 'in a container' : 'on the machine itself'], ['running for', known(p.uptimeMs, duration)], ['CPU', known(p.cpu, (v) => fixed(v) + ' % of one core')],
    ['memory', known(p.memory, (v) => gib(v) + ' GB, without what the GPU holds')], ['GPU memory', known(p.gpuMemory, (v) => gib(v) + ' GB')], ['threads', p.threads],
    ...(p.server ? optionsOf(s, 'Options') : []),
  ]],
};

const requestKey = (r) => 'request ' + r.key;

/** The thing behind a key in this reading, or undefined when it is no longer there. */
function lookUp(key, s) {
  const [kind] = key.split(' ');
  const host = s.host || {};
  const lists = {
    request: [s.requests, requestKey], timing: [s.timings, (own) => 'timing ' + own.name], model: [s.models, (m) => 'model ' + m.name],
    gpu: [host.gpus, (card) => 'gpu ' + card.index], process: [host.processes, (p) => 'process ' + p.pid],
  };
  const [list, keyOf] = lists[kind];
  return (list || []).find((item) => keyOf(item) === key);
}

function drawDetail() {
  if (!opened || !snapshot) return;
  const now = lookUp(opened.key, snapshot);
  opened.item = now || opened.item;
  const [title, entries] = DETAILS[opened.key.split(' ')[0]](opened.item, snapshot);
  $('detail-title').textContent = clean(title);
  const shown = entries.filter((entry) => typeof entry === 'string' || entry[1] != null);
  update('detail-body', [!now, shown], () => {
    const nodes = now ? [] : [el('div', 'badge warning', 'No longer listed, last reading')];
    for (const entry of shown) {
      if (typeof entry === 'string') nodes.push(el('h3', '', entry));
      else {
        if (!nodes.length || nodes[nodes.length - 1].tagName !== 'DL') nodes.push(el('dl', ''));
        nodes[nodes.length - 1].append(el('dt', '', entry[0]), el('dd', '', entry[1]));
      }
    }
    return nodes;
  });
}

function openDetail(key) {
  const item = snapshot && lookUp(key, snapshot);
  if (!item) return; // it went away under the pointer
  opened = { key, item };
  drawDetail();
  $('detail').showModal();
}

function draw() {
  const s = snapshot;
  if (!s) return;
  $('where').textContent = clean([s.host && s.host.name, 'vLLM ' + (s.vllm.version || '--'), s.models.map((model) => model.name).join(', ')].filter(Boolean).join(' · '));
  badge('state', ...STATES[s.state]);
  const notes = [...s.alerts, ...s.notes];
  update('notes', notes, () => notes.map((note) => el('div', 'badge warning', note)));
  const all = metrics(s);
  tiles.forEach((tile, i) => {
    tile.node.hidden = !all[i];
    if (all[i]) tile.draw(all[i]);
  });
  drawHistory(all);
  drawSummary(s);
  drawCache(s);
  drawTimings(s);
  for (const id of ['clients-card', 'gpu-card', 'process-card', 'options-card']) $(id).hidden = !s.host;
  drawHardware(s);

  const models = s.models.filter((model) => matches(model.name, model.root));
  table('models', [['Model'], ['Longest context', true], ['Loaded from']],
    models.map((model) => [model.name, kilo(model.maxContext), model.parent ? 'adapter of ' + model.parent : model.root === model.name ? 'the same name' : model.root || '--']),
    s.models.length ? 'No model matches' : 'None', models.map((model) => 'model ' + model.name));
  $('engine').textContent = clean([s.cache && s.cache.dtype && 'cache stored as ' + s.cache.dtype, s.cache && s.cache.memoryShare && 'may use ' + percent(s.cache.memoryShare) + ' of the memory'].filter(Boolean).join(' · '));

  const clients = s.connections ? s.connections.clients : [];
  table('clients', [['Client'], ['Connections', true]], clients.filter((client) => matches(client.address)).map((client) => [client.address, String(client.count)]),
    !s.connections ? 'Not reported' : clients.length ? 'No client matches' : 'None');

  const requests = s.requests.filter((r) => matches(r.reason, r.prompt, r.output));
  table('requests', [['Ended'], ['Why'], ['Prompt', true], ['Reused', true], ['Output', true], ['Tok/s', true], ['Waited', true], ['Reading', true], ['Writing', true], ['Took', true]],
    requests.map((r) => [
      clock(r.at) + (r.count > 1 ? ' x' + r.count : ''), el('span', 'badge ' + (r.reason === 'stop' ? 'good' : r.reason === 'error' ? 'critical' : 'warning'), r.reason),
      fixed(r.prompt), percent(ratio(r.reused, r.prompt)), fixed(r.output), fixed(r.tps, 1), duration(r.queuedMs), duration(r.readingMs), duration(r.writingMs), duration(r.durationMs),
    ]), s.requests.length ? 'No request matches' : 'None finished since the monitor started', requests.map(requestKey));
  table('http', [['Calls', true], ['Code'], ['Endpoint']],
    s.http.filter((call) => matches(call.status, call.method, call.path)).map((call) => [
      fixed(call.count), el('span', 'badge ' + (/^[123]/.test(call.status) ? 'good' : call.status.startsWith('4') ? 'warning' : 'critical'), call.status), call.method + ' ' + call.path,
    ]), s.http.length ? 'No call matches' : 'Not reported');
  drawDetail();
}

function drawStatus() {
  $('login').hidden = !waitingForToken;
  $('board').hidden = waitingForToken || !snapshot;
  for (const id of ['state', 'pause']) $(id).hidden = $('board').hidden;
  $('forget').hidden = !token || waitingForToken;
  if (waitingForToken) {
    $('where').textContent = '';
    badge('live', 'Token needed', 'warning');
  } else if (paused) badge('live', 'Paused', 'warning');
  else if (latestError) badge('live', 'Disconnected', 'critical');
  else if (!snapshot) badge('live', 'Connecting', '');
  else if (Date.now() - receivedAt > 6000) badge('live', 'Stale', 'warning');
  else badge('live', 'Live', 'good');
  $('error').hidden = !latestError || waitingForToken;
  $('error').textContent = latestError ? latestError + (snapshot ? '. Showing the last reading, retrying.' : '. Retrying.') : '';
}

function askForToken(message) {
  waitingForToken = true;
  $('detail').close();
  snapshot = latest = null;
  token = '';
  sessionStorage.removeItem(TOKEN_KEY);
  $('login-error').textContent = message;
  drawStatus();
  $('token').focus();
}

async function poll() {
  clearTimeout(timer);
  if (busy || waitingForToken || document.hidden) return;
  busy = true;
  const used = token;
  try {
    const response = await fetch('/api/snapshot', { headers: used ? { authorization: 'Bearer ' + used } : {}, signal: AbortSignal.timeout(5000), cache: 'no-store' });
    if (waitingForToken || used !== token) return; // another token came in meanwhile
    if (response.status === 401) return askForToken(used ? 'That token was not accepted.' : '');
    if (response.status === 503) throw new Error('The monitor server is starting');
    if (!response.ok) throw new Error('The monitor server answered ' + response.status);
    const next = await response.json();
    if (waitingForToken || used !== token) return;
    if (next.schema !== 1) throw new Error('The server was updated: reload this page');
    if (used) sessionStorage.setItem(TOKEN_KEY, used);
    if (!latest || next.at !== latest.at) receivedAt = Date.now();
    latest = next;
    latestError = null;
    if (!paused) snapshot = next;
  } catch (error) {
    latestError = error.name === 'TimeoutError' ? 'The monitor server did not answer in time' : error instanceof TypeError ? 'Cannot reach the monitor server' : error.message;
  } finally {
    busy = false;
    if (!waitingForToken) timer = setTimeout(poll, 1000);
  }
  drawStatus();
  if (!paused) draw();
}

$('login-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const typed = $('token').value.trim();
  if (!typed) return;
  // A header can only carry these; anything else would make fetch throw.
  if (!/^[\x21-\x7e]+$/.test(typed)) { $('login-error').textContent = 'A token has no spaces or special letters.'; return; }
  token = typed;
  $('token').value = '';
  $('login-error').textContent = '';
  waitingForToken = false;
  latestError = null;
  drawStatus();
  poll();
});
// The link opened in a tab that already shows this page: the browser only changes the hash.
addEventListener('hashchange', () => {
  const linked = tokenFromLink();
  if (!linked) return;
  token = linked;
  waitingForToken = false;
  latestError = null;
  drawStatus();
  poll();
});
$('forget').addEventListener('click', () => askForToken(''));
$('pause').addEventListener('click', () => {
  paused = !paused;
  $('pause').textContent = paused ? 'Resume' : 'Pause';
  if (!paused) snapshot = latest;
  drawStatus();
  draw();
});
$('filter').addEventListener('input', draw);
$('board').addEventListener('click', (event) => {
  const row = event.target.closest('[data-key]');
  // Not when the click only ended a text selection.
  if (row && !String(getSelection())) openDetail(row.dataset.key);
});
$('board').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target.dataset.key) openDetail(event.target.dataset.key);
});
// The event comes a little after closing, when another row may be open already.
$('detail').addEventListener('close', () => { if (!$('detail').open) opened = null; });
$('detail').addEventListener('click', (event) => { if (event.target === $('detail')) $('detail').close(); });
$('detail-close').addEventListener('click', () => $('detail').close());
$('history-box').addEventListener('toggle', draw);
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
setInterval(drawStatus, 1000);
drawStatus();
poll();
`;
