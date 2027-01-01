import { Box, Text } from 'ink';
import type { GpuCard, Num, RequestRecord, Snapshot, State, Totals, VllmProcess } from '../types.js';
import { recentTitle, showTiming, TIMING_TEXT } from './details.js';
import { clock, duration, fixed, gib, GIB, kilo, percent, ratio, tokens } from './format.js';
import { sectionsOf, visible, type Row } from './rows.js';
import { Bar, Table, Tile, type Cell, type Column, type Theme, type TileProps } from './widgets.js';

export interface ViewProps {
  snapshot: Snapshot;
  theme: Theme;
  width: number;
  /** Rows the view may use. */
  height: number;
  filter: string;
  /** Index of the selected row, counted through all sections of the view. */
  selected: number;
}

/** The rows of one kind with the position of the selection among them. */
function pick<K extends Row['kind']>(rows: Row[], kind: K, room: number, selected: number) {
  const own = rows.filter((row): row is Extract<Row, { kind: K }> => row.kind === kind);
  return { ...visible(own, room, selected), count: own.length };
}

export const STATES: Record<State, string> = { idle: 'Idle', reading: 'Reading', generating: 'Generating', asleep: 'Asleep', down: 'No answer' };
export const stateColor = (state: State, theme: Theme) => (state === 'down' ? theme.error : state === 'asleep' ? theme.warn : state === 'reading' ? theme.reading : theme.live);

const Notes = ({ snapshot, theme }: { snapshot: Snapshot; theme: Theme }) => (
  <>{snapshot.notes.map((note) => <Text key={note} color={theme.warn} wrap="truncate">{`! ${note}`}</Text>)}</>
);

const HIDDEN = ['stop']; // the usual way to end
const reasonsText = ({ reasons }: Totals) => Object.entries(reasons).filter(([reason, count]) => count && !HIDDEN.includes(reason)).map(([reason, count]) => `, ${fixed(count)} ${reason}`).join('');
const totalsText = (all: Totals) =>
  `${fixed(all.requests)} requests${reasonsText(all)}${all.refused ? `, ${fixed(all.refused)} refused` : ''}   ${tokens(all.prompt)} tokens in, ${percent(ratio(all.reused, all.prompt))} reused   ${tokens(all.output)} out`;

/** vLLM's "capacity" means that the running requests leave no room for one more. */
const waitingText = ({ queue }: Snapshot) =>
  Object.entries(queue?.waitingBy ?? {}).filter(([, count]) => count).map(([reason, count]) => `${count} ${reason === 'capacity' ? 'for room' : reason}`).join(', ');

type TileData = Omit<TileProps, 'width'>;

function trafficTiles(snapshot: Snapshot, theme: Theme): Record<'gen' | 'reading' | 'running' | 'waiting' | 'cache' | 'reuse' | 'ttft' | 'accepted', TileData> {
  const { history, rates, queue, cache, recent, timings } = snapshot;
  const ttft = timings.find(({ name }) => name === 'ttft')?.recent;
  const running = queue?.running ?? null;
  const why = waitingText(snapshot);
  const period = recentTitle(snapshot).toLowerCase();
  return {
    gen: {
      title: 'Writing', value: `${fixed(rates.gen, 1)} tok/s`, color: theme.live, series: history.gen, low: 0,
      note: running !== null && running > 1 && rates.gen ? `${running} x ${fixed(rates.gen / running, 1)} avg` : 'all requests',
    },
    reading: { title: 'Reading', value: `${fixed(rates.reading)} tok/s`, note: 'without the cached part', color: theme.reading, series: history.reading, low: 0 },
    running: { title: 'Running', value: fixed(running), note: 'requests', color: theme.live, series: history.running, low: 0 },
    waiting: { title: 'Waiting', value: fixed(queue?.waiting), note: why || 'requests', color: theme.warn, series: history.waiting, low: 0 },
    cache: { title: 'Cache in use', value: percent(queue?.cacheUsed), note: cache?.tokens ? `of ${tokens(cache.tokens)} tokens` : '', color: theme.live, series: history.cache, low: 0, high: 1 },
    reuse: { title: 'Prompt reused', value: percent(ratio(recent?.reused, recent?.prompt)), note: period, color: theme.live, series: history.reuse, low: 0, high: 1 },
    ttft: { title: 'First token', value: duration(ttft?.mean), note: ttft?.p90 != null ? `9 in 10 below ${duration(ttft.p90.value)}` : period, color: theme.reading, series: history.ttft, low: 0 },
    accepted: { title: 'Guesses right', value: percent(ratio(recent?.accepted, recent?.drafted)), note: 'speculative decoding', color: theme.live, series: history.accepted, low: 0, high: 1 },
  };
}

function machineTiles({ host, history, connections, queue }: Snapshot, theme: Theme): Record<'gpu' | 'mem' | 'temp' | 'power' | 'cpu' | 'disk' | 'conns', TileData> {
  const gpu = host?.gpu;
  const shared = gpu?.memTotal == null;
  const used = shared ? host?.mem.used : gpu?.memUsed;
  const total = shared ? host?.mem.total : gpu?.memTotal;
  const busy = (queue?.running ?? 0) + (queue?.waiting ?? 0);
  return {
    gpu: { title: 'GPU load', value: `${fixed(gpu?.util)} %`, note: gpu?.name ?? 'no reading', color: theme.live, series: history.gpu, low: 0, high: 100 },
    mem: {
      title: shared ? 'Memory' : 'VRAM', value: `${gib(used)} / ${gib(total, 0)} GB`, note: shared ? 'CPU and GPU' : 'graphics memory',
      color: theme.live, series: history.mem, low: 0, high: total ?? undefined,
    },
    temp: { title: 'GPU temp', value: `${fixed(gpu?.temp)} °C`, note: '', color: theme.warn, series: history.temp, low: 20, high: 100 },
    power: { title: 'Power', value: `${fixed(gpu?.power)} W`, note: gpu?.clock != null ? `${fixed(gpu.clock)} MHz` : '', color: theme.live, series: history.power, low: 0 },
    cpu: { title: 'CPU', value: `${fixed(host?.cpu.load)} %`, note: host ? `${host.cpu.threads} threads` : 'no reading', color: theme.live, series: history.cpu, low: 0, high: 100 },
    disk: {
      title: 'Disk read', value: `${fixed(host?.disk.read == null ? null : host.disk.read / 1e6, 1)} MB/s`,
      note: `write ${fixed(host?.disk.write == null ? null : host.disk.write / 1e6, 1)} MB/s`, color: theme.live, series: history.disk, low: 0,
    },
    conns: {
      title: 'Connections', value: fixed(connections?.total), color: theme.live, series: history.conns, low: 0,
      note: connections ? `${Math.max(0, connections.total - busy)} without a request` : 'no reading',
    },
  };
}

const TileRow = ({ tiles, width }: { tiles: TileData[]; width: number }) => (
  <Box columnGap={1}>{tiles.map((tile) => <Tile key={tile.title} {...tile} width={Math.max(18, Math.floor((width - tiles.length + 1) / tiles.length))} />)}</Box>
);

const REQUEST_COLUMNS: Record<string, Column> = {
  time: { title: 'ENDED', width: 8 },
  count: { title: '', width: 3 },
  reason: { title: 'WHY', width: 10 },
  prompt: { title: 'PROMPT', width: 7, align: 'right' },
  reused: { title: 'REUSED', width: 6, align: 'right' },
  output: { title: 'OUTPUT', width: 7, align: 'right' },
  tps: { title: 'TOK/S', width: 6, align: 'right' },
  queued: { title: 'WAITED', width: 7, align: 'right' },
  reading: { title: 'READING', width: 7, align: 'right' },
  writing: { title: 'WRITING', width: 7, align: 'right' },
  took: { title: 'TOOK', width: 7, align: 'right' },
};

const REASON_COLOR = (reason: string, theme: Theme) => (reason === 'stop' ? theme.live : reason === 'error' ? theme.error : theme.warn);

const requestCells = (r: RequestRecord, theme: Theme): Record<string, Cell> => ({
  time: clock(r.at), count: r.count > 1 ? `x${r.count}` : '', reason: { text: r.reason, color: REASON_COLOR(r.reason, theme) },
  prompt: fixed(r.prompt), reused: percent(ratio(r.reused, r.prompt)), output: fixed(r.output), tps: fixed(r.tps, 1),
  queued: duration(r.queuedMs), reading: duration(r.readingMs), writing: duration(r.writingMs), took: duration(r.durationMs),
});

function RequestTable({ rows, room, width, theme, selected, filter }: { rows: Row[]; room: number; width: number; theme: Theme; selected: number; filter: string }) {
  const requests = pick(rows, 'request', Math.max(1, room), selected);
  const keys = ['time', 'count', 'reason', 'prompt', 'reused', 'output', 'tps', ...(width >= 94 ? ['queued', 'reading', 'writing'] : ['reading']), 'took'];
  return (
    <Table
      selected={requests.selected}
      columns={keys.map((key) => REQUEST_COLUMNS[key]!)}
      rows={requests.items.map(({ request }) => {
        const cells = requestCells(request, theme);
        return keys.map((key) => cells[key]!);
      })}
      empty={filter ? 'No request matches' : 'None finished since the monitor started'}
    />
  );
}

export function Overview({ snapshot, theme, width, height, filter, selected }: ViewProps) {
  const { state, queue, total, recent, vllm, alerts, notes, host } = snapshot;
  const [traffic, machine] = [trafficTiles(snapshot, theme), machineTiles(snapshot, theme)];
  const first = [traffic.gen, traffic.reading, traffic.running, traffic.waiting];
  const second = [traffic.cache, traffic.reuse, ...(host ? [machine.gpu, machine.mem] : [traffic.ttft, traffic.accepted])];
  const shownAlerts = alerts.slice(0, 3);
  const fixedRows = 3 + shownAlerts.length + notes.length;
  const tileRows = height - fixedRows >= 15 ? [first, second] : [first];
  const spare = height - fixedRows - tileRows.length * 5 >= 10 ? 1 : 0;
  const room = height - fixedRows - tileRows.length * 5 - 2 * spare - 2; // the title and the header of the table
  const rows = sectionsOf(0, snapshot, filter)[0]!;
  const label = (text: string) => <Text bold color={theme.accent}>{text.padEnd(13)}</Text>;
  const up = vllm.startedAt === null ? '' : `   up ${duration(snapshot.at - vllm.startedAt)}`;
  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" width={width}>
        <Text wrap="truncate">
          {label('vLLM')}
          {(['idle', 'reading', 'generating', ...(state === 'down' || state === 'asleep' ? [state] : [])] as const).map((name) =>
            name === state ? <Text key={name} color={stateColor(state, theme)}>{`[${STATES[name]}]  `}</Text> : <Text key={name} dimColor>{`${STATES[name]}  `}</Text>,
          )}
        </Text>
        <Text dimColor>{queue ? `${fixed(queue.running)} running, ${fixed(queue.waiting)} waiting` : 'queue not visible'}</Text>
      </Box>
      <Text wrap="truncate">{label('Since start')}{total ? `${totalsText(total)}${up}` : '--'}</Text>
      <Text wrap="truncate">{label(recent ? recentTitle(snapshot) : 'Recently')}{recent ? totalsText(recent) : '--'}</Text>
      {shownAlerts.map((alert) => <Text key={alert} wrap="truncate" color={theme.warn}>{`! ${alert}`}</Text>)}
      <Notes snapshot={snapshot} theme={theme} />
      <Box flexDirection="column" marginTop={spare} marginBottom={spare}>
        {tileRows.map((tiles, index) => <TileRow key={index} tiles={tiles} width={width} />)}
      </Box>
      <Text bold color={theme.accent}>Finished requests</Text>
      <RequestTable rows={rows} room={room} width={width} theme={theme} selected={selected} filter={filter} />
    </Box>
  );
}

const ORDINALS = ['1st', '2nd', '3rd'];

export function QueueView({ snapshot, theme, width, height }: ViewProps) {
  const { queue, cache, total, recent } = snapshot;
  const traffic = trafficTiles(snapshot, theme);
  const LABEL = 22;
  const meter = (label: string, value: Num, note: string, color = theme.live) => (
    <Text key={label} wrap="truncate">
      <Text dimColor>{label.padEnd(LABEL)}</Text>
      <Bar value={value} width={Math.max(10, Math.min(60, width - LABEL - 34))} color={color} />
      {`  ${percent(value).padStart(4)}  `}<Text dimColor>{note}</Text>
    </Text>
  );
  const line = (label: string, text: string, color?: string) => <Text wrap="truncate"><Text dimColor>{label.padEnd(LABEL)}</Text><Text color={color}>{text}</Text></Text>;
  const heading = (text: string) => <Text bold color={theme.accent}>{text}</Text>;
  const reasons = waitingText(snapshot);
  const last = recentTitle(snapshot).toLowerCase();
  const guesses = (recent?.drafted ? recent : total)?.acceptedAt ?? [];
  const positions = guesses.slice(0, Math.max(1, height - 16));
  const body = 13 + (positions.length ? 2 + positions.length : 0);
  const spare = height >= body + 5;
  return (
    <Box flexDirection="column">
      {spare && <TileRow tiles={[traffic.running, traffic.waiting, traffic.cache, traffic.reuse]} width={width} />}
      {heading('Queue')}
      {line('running', fixed(queue?.running))}
      {line('waiting', `${fixed(queue?.waiting)}${reasons && `   ${reasons}`}`, queue?.waiting ? theme.warn : undefined)}
      {line('pushed out', `${fixed(total?.preemptions)} since start   for lack of cache, and started again`, total?.preemptions ? theme.warn : undefined)}
      <Text> </Text>
      {heading('Cache')}
      {meter('in use', queue?.cacheUsed ?? null, 'by running requests', (queue?.cacheUsed ?? 0) >= 0.9 ? theme.warn : theme.live)}
      {line('size', `${tokens(cache?.tokens)} tokens${cache?.fullRequests ? `   room for ${fixed(cache.fullRequests, 1)} requests of the longest length` : ''}`)}
      {cache?.prefixCaching === false
        ? line('reuse', 'off: vLLM runs without prefix caching', theme.warn)
        : <>{meter('prompt reused', ratio(recent?.reused, recent?.prompt), last)}{meter('', ratio(total?.reused, total?.prompt), 'since start')}</>}
      {positions.length > 0 && (
        <>
          <Text> </Text>
          {heading('Speculative decoding')}
          {positions.map((value, i) => meter(`${ORDINALS[i] ?? `${i + 1}th`} guess right`, value, i ? '' : recent?.drafted ? last : 'since start', theme.reading))}
          {meter('all guesses right', ratio((recent?.drafted ? recent : total)?.accepted, (recent?.drafted ? recent : total)?.drafted), '', theme.reading)}
        </>
      )}
      <Notes snapshot={snapshot} theme={theme} />
    </Box>
  );
}

export function Requests({ snapshot, theme, height, width, filter, selected }: ViewProps) {
  const rows = sectionsOf(2, snapshot, filter)[0]!;
  const calls = snapshot.http.slice(0, 4);
  const ended = (all: Totals | null) => (all ? Object.entries(all.reasons).map(([reason, count]) => `${fixed(count)} ${reason}`).join('   ') || 'none' : '--');
  return (
    <Box flexDirection="column">
      <Text wrap="truncate"><Text bold color={theme.accent}>{'Ended  '}</Text>{ended(snapshot.total)}{snapshot.total?.refused ? <Text color={theme.warn}>{`   ${fixed(snapshot.total.refused)} refused`}</Text> : ''}<Text dimColor>{'   since start'}</Text></Text>
      <Text> </Text>
      <Text wrap="truncate"><Text bold color={theme.accent}>{`Finished requests (${rows.length})`}</Text><Text dimColor>{'   while the monitor was running'}</Text></Text>
      <RequestTable rows={rows} room={height - 7 - Math.max(1, calls.length)} width={width} theme={theme} selected={selected} filter={filter} />
      <Text> </Text>
      <Text bold color={theme.accent}>HTTP calls since start</Text>
      <Table
        columns={[{ title: 'CALLS', width: 7, align: 'right' }, { title: 'CODE', width: 4 }, { title: 'ENDPOINT', width: Math.max(12, width - 15) }]}
        rows={calls.map((call) => [
          fixed(call.count), { text: call.status, color: /^[123]/.test(call.status) ? theme.live : call.status.startsWith('4') ? theme.warn : theme.error }, `${call.method} ${call.path}`,
        ])}
        empty="Not reported"
      />
    </Box>
  );
}

export function Times({ snapshot, theme, width, height, selected }: ViewProps) {
  const timings = pick(sectionsOf(3, snapshot, '')[0]!, 'timing', Math.max(1, height - 2), selected);
  const all = width >= 100;
  const shown = (all ? ['mean', 'p50', 'p90', 'p99'] : ['mean', 'p50', 'p90']) as ('mean' | 'p50' | 'p90' | 'p99')[];
  const titles = { mean: 'AVERAGE', p50: '5 IN 10', p90: '9 IN 10', p99: '99/100' };
  const group = shown.length * 10 - 2;
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{'Times and lengths'.padEnd(20)}</Text>
        {recentTitle(snapshot).padEnd(group)}<Text dimColor>{'  │ '}</Text>{'Since start'}
      </Text>
      <Table
        selected={timings.selected}
        columns={[{ title: '', width: 18 }, ...shown.map((key) => ({ title: titles[key], width: 8, align: 'right' as const })), ...shown.map((key) => ({ title: titles[key], width: 8, align: 'right' as const }))]}
        rows={timings.items.map(({ timing: { name, recent, all } }) => [
          TIMING_TEXT[name].title, ...shown.map((key) => showTiming(name, recent?.[key] ?? null)), ...shown.map((key) => showTiming(name, all[key])),
        ])}
        empty="Not reported"
      />
      {height >= 16 && (
        <>
          <Text> </Text>
          <Text dimColor wrap="wrap">5 IN 10, 9 IN 10: that many of every ten are below this. vLLM counts in ranges, so these are estimates; the average is exact.</Text>
          <Notes snapshot={snapshot} theme={theme} />
        </>
      )}
    </Box>
  );
}

export function Models({ snapshot, theme, width, height, filter, selected }: ViewProps) {
  const { vllm, cache, host } = snapshot;
  const rows = sectionsOf(4, snapshot, filter)[0]!;
  const options = Object.entries(host?.settings ?? {});
  const half = Math.max(36, Math.floor(width / 2) - 1);
  const perRow = width >= 110 ? 2 : 1;
  const models = pick(rows, 'model', Math.max(1, Math.min(rows.length, Math.floor((height - 9) / 2))), selected);
  const room = Math.max(1, height - 8 - Math.max(1, models.items.length) - snapshot.notes.length);
  const shown = options.slice(0, room * perRow);
  const nameWidth = Math.max(24, Math.floor((width - 11) / 2));
  const facts = [
    cache?.tokens && `cache ${tokens(cache.tokens)} tokens`, cache?.dtype && `stored as ${cache.dtype}`, cache?.memoryShare && `may use ${percent(cache.memoryShare)} of the memory`,
    cache?.prefixCaching != null && `prefix caching ${cache.prefixCaching ? 'on' : 'off'}`,
  ].filter(Boolean).join('   ');
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{`Served models (${models.count})`}</Text>
        <Text dimColor>{`   vLLM ${vllm.version ?? '--'}`}</Text>
      </Text>
      <Table
        selected={models.selected}
        columns={[{ title: 'MODEL', width: nameWidth }, { title: 'LONGEST', width: 7, align: 'right' }, { title: 'LOADED FROM', width: nameWidth }]}
        rows={models.items.map(({ model }) => [model.name, kilo(model.maxContext), model.parent ? `adapter of ${model.parent}` : model.root === model.name ? 'the same name' : model.root ?? '--'])}
        empty={snapshot.models.length ? 'No model matches' : 'None'}
      />
      <Notes snapshot={snapshot} theme={theme} />
      <Text> </Text>
      <Text bold color={theme.accent}>Engine</Text>
      <Text wrap="truncate">{facts || 'Not reported'}</Text>
      <Text> </Text>
      <Text bold color={theme.accent}>{`Options${shown.length < options.length ? ` (${shown.length} of ${options.length})` : ''}`}</Text>
      {!options.length && <Text dimColor>{host ? 'No vLLM process found' : 'Only visible through a monitor running beside vLLM'}</Text>}
      {Array.from({ length: Math.ceil(shown.length / perRow) }, (_, row) => (
        <Box key={row}>
          {shown.slice(row * perRow, (row + 1) * perRow).map(([name, value]) => (
            <Box key={name} width={perRow === 1 ? width : half}><Text wrap="truncate"><Text dimColor>{`${name}  `}</Text>{value}</Text></Box>
          ))}
        </Box>
      ))}
    </Box>
  );
}

const pair = (value: Num, limit: Num, digits = 0) => `${fixed(value, digits)}${limit === null ? '' : ` / ${fixed(limit, digits)}`}`;

/** Five letters at most, for the column. */
const SLOWED: Record<string, string> = { heat: 'heat', 'power limit': 'power', 'power supply': 'power', hardware: 'slow' };

function GpuTable({ cards, width, theme, selected }: { cards: GpuCard[]; width: number; theme: Theme; selected: number }) {
  const wide = width >= 118;
  return (
    <Table
      selected={selected}
      columns={[
        { title: 'GPU', width: wide ? 26 : 18 }, { title: 'LOAD', width: 5, align: 'right' }, { title: 'TEMP', width: 5, align: 'right' },
        { title: 'MEMORY GB', width: 13, align: 'right' }, { title: 'POWER W', width: 9, align: 'right' }, { title: 'CLOCK MHZ', width: 13, align: 'right' },
        { title: 'STATE', width: 5 }, ...(wide ? [{ title: 'FAN', width: 5, align: 'right' as const }, { title: 'BUS', width: 16 }] : []),
      ]}
      rows={cards.map((card) => [
        `${card.index} ${card.name.replace(/^NVIDIA /, '')}`, `${fixed(card.util)} %`, `${fixed(card.temp)}°C`,
        card.memTotal === null ? 'shared' : pair(card.memUsed === null ? null : card.memUsed / GIB, card.memTotal / GIB, 1),
        pair(card.power, card.powerLimit), pair(card.clock, card.clockMax), card.throttle?.reasons.length ? { text: SLOWED[card.throttle.reasons[0]!] ?? 'slow', color: theme.warn } : card.pstate ?? '--',
        card.fan === null ? '--' : `${fixed(card.fan)} %`, card.bus ?? '--',
      ])}
      empty="No card reported by nvidia-smi"
    />
  );
}

const ProcessTable = ({ processes, selected }: { processes: VllmProcess[]; selected: number }) => (
  <Table
    selected={selected}
    columns={[
      { title: 'VLLM PROCESS', width: 20 }, { title: 'RUNS IN', width: 9 }, { title: 'PID', width: 7, align: 'right' }, { title: 'CPU %', width: 6, align: 'right' },
      { title: 'RAM GB', width: 6, align: 'right' }, { title: 'GPU GB', width: 6, align: 'right' }, { title: 'UP', width: 7, align: 'right' },
    ]}
    rows={processes.map((process) => [
      process.kind, process.container ? 'container' : 'machine', String(process.pid), fixed(process.cpu), gib(process.memory), gib(process.gpuMemory), duration(process.uptimeMs),
    ])}
    empty="No vLLM process found"
  />
);

export function Hardware({ snapshot, theme, width, height, selected }: ViewProps) {
  const { host, connections } = snapshot;
  if (!host) return <Text dimColor wrap="wrap">Hardware is only visible through a monitor running beside vLLM: run `vllm-monitor serve` there and connect to that.</Text>;
  const all = Object.values(machineTiles(snapshot, theme));
  const { gpus, processes } = host;
  const facts = [
    `memory ${gib(host.mem.used)} / ${gib(host.mem.total, 0)} GB`, `swap ${gib(host.swap.used)} GB`,
    `load ${host.loadAverage.map((value) => value.toFixed(1)).join(' ')}`, 'charts: last two minutes',
  ].join('   ');
  const clients = connections?.clients ?? [];
  const onClients = clients.length > 0 && selected === gpus.length + processes.length;
  // The host line, both tables with their header, the clients with their title, and the notes.
  const left = height - 5 - Math.max(1, gpus.length) - Math.max(1, processes.length) - snapshot.notes.length;
  // Wide charts when they all fit, else small ones, so that the tables stay on the screen.
  const perRow = left >= Math.ceil(all.length / 2) * 5 ? 2 : 4;
  const rows = Math.min(Math.ceil(all.length / perRow), Math.max(0, Math.floor(left / 5)));
  const spare = left - rows * 5;
  const tileWidth = Math.floor((width - perRow + 1) / perRow);
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{host.name}</Text>
        <Text dimColor>{`   ${facts}`}</Text>
      </Text>
      {Array.from({ length: rows }, (_, row) => (
        <Box key={row} columnGap={1}>{all.slice(row * perRow, (row + 1) * perRow).map((tile) => <Tile key={tile.title} {...tile} width={tileWidth} />)}</Box>
      ))}
      <Notes snapshot={snapshot} theme={theme} />
      <GpuTable cards={gpus} width={width} theme={theme} selected={selected} />
      <Box marginTop={spare >= 1 ? 1 : 0}><ProcessTable processes={processes} selected={selected - gpus.length} /></Box>
      <Box flexDirection="column" marginTop={spare >= 2 ? 1 : 0}>
        <Text bold color={theme.accent}>Connected clients</Text>
        <Text wrap="truncate" inverse={onClients}>{clients.length ? clients.map((client) => `${client.address} x${client.count}`).join('   ') : 'none'}</Text>
      </Box>
    </Box>
  );
}
