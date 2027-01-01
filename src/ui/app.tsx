import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { useEffect, useRef, useState } from 'react';
import type { Source, Update } from '../source.js';
import type { Snapshot } from '../types.js';
import { clean, fit } from './format.js';
import { Detail, detailLines, detailRoom } from './details.js';
import { FACE, hasSplash, Logo, LOGO_HEIGHT, manyColors, Splash } from './logo.js';
import { sectionsOf, type Row } from './rows.js';
import { Hardware, Models, Overview, QueueView, Requests, stateColor, STATES, Times, type ViewProps } from './views.js';
import { THEMES, type Theme } from './widgets.js';

export const VIEWS: { name: string; View: (props: ViewProps) => React.ReactNode }[] = [
  { name: 'Overview', View: Overview },
  { name: 'Queue', View: QueueView },
  { name: 'Requests', View: Requests },
  { name: 'Times', View: Times },
  { name: 'Models', View: Models },
  { name: 'Hardware', View: Hardware },
];

const STALE_MS = 6000;

/** The first reading of a local vLLM comes at once: without this the logo would only flash by. */
const INTRO_MS = 1000;
const CONNECTING = 'Connecting…';

const HELP = [
  '1-6, Tab, ←/→   change view',
  '↑/↓, j/k, PgUp/PgDn, Home, End   select   n   next table in the view',
  'Enter   open the selected row   Esc   back   /   filter requests and models',
  'Space   freeze the screen   t   next theme   q   quit',
  '',
  'Reused = prompt tokens taken from the cache. An agent sends its whole history each time, so this decides how long it waits.',
  'Cache in use = held by running requests. What is kept for reuse counts as free, because vLLM drops it when it needs the room.',
  'x3 = three requests finished between two readings; the row shows their average.',
  'Why: stop = complete, length = longest answer reached, abort = cancelled, error = failed inside vLLM.',
  'Refused = answered with an error before it became a request. Requests whose client went away are not counted by vLLM at all.',
];

export interface ScreenProps {
  snapshot: Snapshot | null;
  error: string | null;
  stale: boolean;
  frozen: boolean;
  label: string;
  view: number;
  theme: Theme;
  width: number;
  height: number;
  filter: string;
  typing: boolean;
  selected: number;
  /** The open row; `gone` when the last reading no longer has it. */
  detail: { row: Row; gone: boolean; offset: number } | null;
  help: boolean;
}

/** Rows the help takes, with its long lines wrapped. */
const helpRows = (width: number) => HELP.reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / (width - 10))), 0);

const TITLE = ` ${FACE} VLLM MONITOR `;

/** Rows left for the view under the header, and above the key line. */
const bodyHeight = (height: number, filterLine: boolean, errorLine: boolean) => Math.max(3, height - 4 - (filterLine ? 1 : 0) - (errorLine ? 1 : 0));
const screenWidth = (width: number) => Math.min(width, 140);

/** The whole screen as a function of its state. */
export function Screen(props: ScreenProps) {
  const { snapshot, error, stale, frozen, label, view, theme, height, filter, typing, selected, detail, help } = props;
  const width = screenWidth(props.width);
  const marker = frozen ? 'FROZEN' : error ? 'DISCONNECTED' : !snapshot ? 'CONNECTING' : stale ? 'STALE' : 'LIVE';
  const state = snapshot && !error ? snapshot.state : null;
  const models = snapshot?.models.map((model) => model.name).join(', ') ?? '';
  const right = `${state ? `● ${STATES[state]}   ` : ''}[${marker}]`;
  const room = Math.max(0, width - TITLE.length - 2 - right.length - 2);
  const { View } = VIEWS[view]!;
  const filterLine = typing || filter !== '';
  const body = bodyHeight(height, filterLine, Boolean(error && snapshot));
  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      <Text wrap="truncate">
        <Text bold color={theme.ink} backgroundColor={theme.badge}>{TITLE}</Text>
        {'  '}
        <Text bold>{fit(`${label}${models ? `   ${models}` : ''}`, room)}</Text>
        {'  '}
        {state && <Text color={stateColor(state, theme)}>{`● ${STATES[state]}   `}</Text>}
        <Text bold color={marker === 'LIVE' ? theme.live : theme.warn}>{`[${marker}]`}</Text>
      </Text>
      <Text wrap="truncate">
        {VIEWS.map(({ name }, index) =>
          index === view ? <Text key={name} bold color={theme.accent}>{`[${index + 1} ${name}]  `}</Text> : `${index + 1} ${name}  `,
        )}
      </Text>
      <Text dimColor>{'─'.repeat(width)}</Text>
      {error && snapshot && <Text color={theme.error} wrap="truncate">{`! ${error}. Showing the last reading, retrying.`}</Text>}
      <Box flexDirection="column" height={body} overflow="hidden">
        {help ? (
          <>
            {HELP.map((line, index) => <Text key={index}>{line || ' '}</Text>)}
            {body > helpRows(width) + LOGO_HEIGHT && manyColors() && <Box marginTop={1}><Logo /></Box>}
          </>
        ) : snapshot && detail ? (
          <Detail {...detail} snapshot={snapshot} theme={theme} width={width} height={body} />
        ) : snapshot ? (
          <View snapshot={snapshot} theme={theme} width={width} height={body} filter={filter} selected={selected} />
        ) : (
          <Splash width={width} height={body} text={error ? `${error}. Retrying.` : CONNECTING} color={error ? theme.error : undefined} />
        )}
      </Box>
      {filterLine && <Text wrap="truncate"><Text color={theme.accent}>{'filter: '}</Text>{filter}{typing ? '▏' : ''}</Text>}
      <Text dimColor wrap="truncate">
        {detail && !help ? 'Esc back   ↑↓ scroll   1-6 views   Space freeze   ? help   q quit' : '1-6 views   ↑↓ select   Enter open   / filter   Space freeze   ? help   q quit'}
      </Text>
    </Box>
  );
}

const TOP = { key: null, index: 0 };

export function App({ source, theme: first = THEMES[0]! }: { source: Source; theme?: Theme }) {
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const [update, setUpdate] = useState<Update>({ snapshot: null, error: null });
  const [intro, setIntro] = useState(true);
  const [stale, setStale] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const [view, setView] = useState(0);
  const [theme, setTheme] = useState(first);
  const [filter, setFilter] = useState('');
  const [typing, setTyping] = useState(false);
  // The key is null while the selection was not moved: it then stays on the first row, whatever comes in there.
  const [cursor, setCursor] = useState<{ key: string | null; index: number }>(TOP);
  const [open, setOpen] = useState<{ row: Row; offset: number } | null>(null);
  const [help, setHelp] = useState(false);
  const frozenRef = useRef(false);
  const sampledAt = useRef(0);
  const receivedAt = useRef(Date.now());

  useEffect(
    () =>
      source.start((next) => {
        // Local arrival time of a new reading, not the server's clock: the two machines may disagree.
        if (next.snapshot && next.snapshot.at !== sampledAt.current) {
          sampledAt.current = next.snapshot.at;
          receivedAt.current = Date.now();
        }
        if (frozenRef.current) return;
        setUpdate((previous) => clean({ snapshot: next.snapshot ? { ...next.snapshot } : previous.snapshot, error: next.error }));
      }),
    [source],
  );
  useEffect(() => {
    const timer = setInterval(() => setStale(Date.now() - receivedAt.current > STALE_MS), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setIntro(false), INTRO_MS);
    return () => clearTimeout(timer);
  }, []);

  const { snapshot } = update;
  const sections = snapshot ? sectionsOf(view, snapshot, filter) : [];
  const list = sections.flat();
  const indexOf = ({ key, index }: typeof cursor) => {
    const found = key === null ? 0 : list.findIndex((row) => row.key === key);
    // A row that has gone leaves the selection where it was.
    return found >= 0 ? found : Math.max(0, Math.min(index, list.length - 1));
  };
  const selected = indexOf(cursor);
  // Looked up without the filter too.
  const current = open && snapshot ? [...list, ...sectionsOf(view, snapshot, '').flat()].find((row) => row.key === open.row.key) : undefined;
  const openRow = open && (current ?? open.row);
  const filterLine = typing || filter !== '';
  const maxOffset = () => {
    if (!openRow || !snapshot) return 0;
    const room = detailRoom(bodyHeight(Math.max(8, rows - 1), filterLine, Boolean(update.error)));
    return Math.max(0, detailLines(openRow, snapshot, screenWidth(columns)).lines.length - room);
  };

  /** From the selection as it is by then: keys can come faster than the screen is drawn. */
  const select = (to: (index: number) => number) =>
    setCursor((previous) => {
      const target = Math.max(0, Math.min(list.length - 1, to(indexOf(previous))));
      return target === 0 ? TOP : { key: list[target]?.key ?? null, index: target };
    });
  const reset = () => {
    setCursor(TOP);
    setOpen(null);
  };
  const go = (next: number) => {
    setView((next + VIEWS.length) % VIEWS.length);
    reset();
    setHelp(false);
  };
  const move = (amount: number) => {
    if (open) setOpen((now) => now && { ...now, offset: Math.max(0, Math.min(maxOffset(), now.offset + amount)) });
    else select((index) => index + amount);
  };
  const nextSection = () => {
    const starts = sections.map((_, index) => sections.slice(0, index).flat().length).filter((_, index) => sections[index]!.length);
    select((index) => starts.find((start) => start > index) ?? 0);
  };
  const openSelected = () => {
    const row = list[selected];
    if (!row) return;
    // From here on the selection keeps to this row, so that closing it leads back to it.
    setCursor({ key: row.key, index: selected });
    setOpen({ row, offset: 0 });
  };

  useInput((input, key) => {
    setIntro(false); // whoever presses a key does not want to wait
    if (typing) {
      if (key.return) setTyping(false);
      else if (key.escape) {
        setTyping(false);
        setFilter('');
      } else if (key.backspace || key.delete) setFilter((text) => text.slice(0, -1));
      else if (input && !key.ctrl && !key.meta) setFilter((text) => clean(text + input).slice(0, 60));
      reset();
      return;
    }
    if (input === 'q') exit();
    else if (/^[1-6]$/.test(input)) go(Number(input) - 1);
    else if (key.leftArrow || (key.tab && key.shift)) go(view - 1);
    else if (key.rightArrow || key.tab) go(view + 1);
    else if (key.downArrow || input === 'j') move(1);
    else if (key.upArrow || input === 'k') move(-1);
    else if (key.pageDown) move(10);
    else if (key.pageUp) move(-10);
    else if (key.home) open ? setOpen({ ...open, offset: 0 }) : select(() => 0);
    else if (key.end) open ? setOpen({ ...open, offset: maxOffset() }) : select(() => list.length - 1);
    else if (key.return && !help) open ? setOpen(null) : openSelected();
    else if (input === 'n' && !open) nextSection();
    else if (input === '/') {
      setTyping(true);
      setHelp(false);
      setOpen(null);
    } else if (input === ' ') {
      frozenRef.current = !frozenRef.current;
      setFrozen(frozenRef.current);
    } else if (input === 't') setTheme((current) => THEMES[(THEMES.indexOf(current) + 1) % THEMES.length]!);
    else if (input === '?') setHelp((open) => !open);
    else if (key.escape) {
      // One step back at a time.
      if (help) setHelp(false);
      else if (open) setOpen(null);
      else {
        setFilter('');
        setCursor(TOP);
      }
    }
  });

  return (
    <Screen
      {...update}
      snapshot={intro && hasSplash(screenWidth(columns), bodyHeight(Math.max(8, rows - 1), false, false), CONNECTING) ? null : snapshot}
      stale={stale}
      frozen={frozen}
      label={source.label}
      view={view}
      theme={theme}
      width={columns}
      height={Math.max(8, rows - 1)}
      filter={filter}
      typing={typing}
      selected={selected}
      detail={openRow && open ? { row: openRow, gone: !current, offset: open.offset } : null}
      help={help}
    />
  );
}
