import { Box, Text } from 'ink';
import type { Estimate, Num, Snapshot, Spread, TimingName } from '../types.js';
import { clock, duration, fixed, gib, kilo, percent, ratio } from './format.js';
import type { Row } from './rows.js';
import type { Theme } from './widgets.js';

/** [label, value], or a heading. Values that are null are left out: a detail view has no columns to keep. */
type Entry = [label: string, value: string | null | undefined] | string;

export interface Line {
  label: string;
  text: string;
  heading?: boolean;
}

const LABEL_WIDTH = 20;
const known = (value: Num | undefined, show: (value: number) => string) => (value == null ? null : show(value));
const share = (part: Num | undefined, whole: Num | undefined) => (ratio(part, whole) === null ? '' : ` (${percent(ratio(part, whole))})`);
const when = (at: number) => `${new Date(at).toLocaleDateString('en-CA')} ${clock(at)}`;

/** Why vLLM ended a request, by its own word for it. */
export const REASONS: Record<string, string> = {
  stop: 'the answer was complete',
  length: 'it reached the longest answer or context allowed',
  abort: 'it was cancelled',
  error: 'it failed inside vLLM',
  repetition: 'the model repeated itself',
  mixed: 'for different reasons',
};

export const TIMING_TEXT: Record<TimingName, { title: string; about: string; tokens?: boolean }> = {
  ttft: { title: 'First token', about: 'From the arrival of a request to the first token of its answer: waiting and reading.' },
  queue: { title: 'Waiting', about: 'Time in the queue before vLLM started on a request.' },
  reading: { title: 'Reading the prompt', about: 'Without what came from the cache.' },
  writing: { title: 'Writing the answer', about: 'From the first token to the last, thinking included.' },
  total: { title: 'Whole request', about: 'From arrival to the last token.' },
  gap: { title: 'Between two tokens', about: 'Tokens that speculative decoding adds come together and count as one step.' },
  prompt: { title: 'Prompt length', about: 'In tokens, those from the cache included.', tokens: true },
  output: { title: 'Answer length', about: 'In tokens, thinking included.', tokens: true },
};

export function showTiming(name: TimingName, value: Num | Estimate): string {
  const { value: number, side } = typeof value === 'object' && value ? value : { value, side: undefined };
  return `${side ? { below: '<', above: '>' }[side] : ''}${TIMING_TEXT[name].tokens ? fixed(number) : duration(number)}`;
}

function entriesOf(row: Row, snapshot: Snapshot): { title: string; entries: Entry[] } {
  switch (row.kind) {
    case 'request': {
      const r = row.request;
      const each = r.count > 1 ? ', on average' : '';
      const other = r.durationMs === null ? null : Math.max(0, r.durationMs - (r.queuedMs ?? 0) - (r.readingMs ?? 0) - (r.writingMs ?? 0));
      return {
        title: r.count > 1 ? `${r.count} requests that finished together` : 'Request',
        entries: [
          ['ended', `${when(r.at)}, ${REASONS[r.reason] ?? r.reason}`],
          ...(r.count > 1 ? ([['note', 'Between two readings vLLM only tells their sum, so these are averages.']] satisfies Entry[]) : []),
          'Time',
          ['waiting', known(r.queuedMs, (value) => duration(value) + share(value, r.durationMs))],
          ['reading prompt', known(r.readingMs, (value) => duration(value) + share(value, r.durationMs))],
          ['writing answer', known(r.writingMs, (value) => duration(value) + share(value, r.durationMs))],
          ['other', known(other, duration)],
          ['total', known(r.durationMs, (value) => duration(value) + each)],
          'Tokens',
          ['prompt', known(r.prompt, (value) => fixed(value) + each)],
          ['reused from cache', known(r.reused, (value) => fixed(value) + share(value, r.prompt))],
          ['read speed', known(r.promptTps, (value) => `${fixed(value)} tok/s`)],
          ['answer', known(r.output, (value) => `${fixed(value)}${r.maxOutput === null ? '' : ` of at most ${fixed(r.maxOutput)}`}`)],
          ['write speed', known(r.tps, (value) => `${fixed(value, 1)} tok/s`)],
          ['pushed out', r.preemptions ? `${fixed(r.preemptions)} times, for lack of cache` : null],
        ],
      };
    }
    case 'timing': {
      const { name, all, recent } = row.timing;
      const { title, about } = TIMING_TEXT[name];
      const numbers = (own: Spread): Entry[] => [
        ['samples', fixed(own.count)], ['average', showTiming(name, own.mean)], ['half are below', showTiming(name, own.p50)],
        ['9 in 10 are below', showTiming(name, own.p90)], ['99 in 100 are below', showTiming(name, own.p99)],
      ];
      return {
        title,
        entries: [
          ['what it is', about], ['note', 'vLLM counts in ranges, so all but the average are estimates.'],
          ...(recent ? [recentTitle(snapshot), ...numbers(recent)] : []), 'Since vLLM started', ...numbers(all),
        ],
      };
    }
    case 'model': {
      const { model } = row;
      return {
        title: model.name,
        entries: [
          ['loaded from', model.root], ['adapter of', model.parent], ['longest context', known(model.maxContext, (value) => `${fixed(value)} tokens, prompt and answer together`)],
          ...(snapshot.host?.settings ? ['vLLM options', ...Object.entries(snapshot.host.settings).map(([name, value]): Entry => [name, value])] : []),
        ],
      };
    }
    case 'gpu': {
      const { card } = row;
      const { throttle } = card;
      return {
        title: card.name,
        entries: [
          ['load', known(card.util, (value) => `${fixed(value)} %`)],
          ['temperature', known(card.temp, (value) => `${fixed(value)} °C`)],
          ['power', known(card.power, (value) => `${fixed(value)} W${card.powerLimit === null ? '' : ` of ${fixed(card.powerLimit)}`}`)],
          ['clock', known(card.clock, (value) => `${fixed(value)} MHz${card.clockMax === null ? '' : ` of ${fixed(card.clockMax)}`}`)],
          ['memory', card.memTotal === null ? 'shared with the CPU' : `${gib(card.memUsed)} of ${gib(card.memTotal)} GB`],
          ['fan', known(card.fan, (value) => `${fixed(value)} %`)],
          ['state', card.pstate && `${card.pstate} (P0 is the fastest)`],
          ['driver', card.driver],
          ['bus', card.bus],
          'Slowed down',
          ...(throttle
            ? ([
                ['now', throttle.reasons.join(', ') || 'no'],
                ['by power limit', known(throttle.powerMs, (value) => `${duration(value)} since the driver was loaded`)],
                ['by heat', known(throttle.heatMs, (value) => `${duration(value)} since the driver was loaded`)],
              ] satisfies Entry[])
            : ([['', 'this driver does not tell']] satisfies Entry[])),
        ],
      };
    }
    case 'process': {
      const { process } = row;
      return {
        title: process.server ? 'vLLM server' : `vLLM ${process.kind}`,
        entries: [
          ['process', String(process.pid)],
          ['runs', process.container ? 'in a container' : 'on the machine itself'],
          ['running for', known(process.uptimeMs, duration)],
          ['CPU', known(process.cpu, (value) => `${fixed(value)} % of one core`)],
          ['memory', known(process.memory, (value) => `${gib(value)} GB, without what the GPU holds`)],
          ['GPU memory', known(process.gpuMemory, (value) => `${gib(value)} GB`)],
          ['threads', known(process.threads, fixed)],
          ...(process.server && snapshot.host?.settings ? ['Options', ...Object.entries(snapshot.host.settings).map(([name, value]): Entry => [name, value])] : []),
        ],
      };
    }
    case 'clients':
      return { title: 'Connected clients', entries: (snapshot.connections?.clients ?? []).map(({ address, count }): Entry => [`${count} open`, address]) };
  }
}

/** "Last 10 min", or less when the monitor has not been running that long. */
export function recentTitle({ recent }: Snapshot): string {
  const minutes = Math.floor((recent?.ms ?? 0) / 60_000);
  return minutes >= 1 ? `Last ${minutes} min` : `Last ${Math.round((recent?.ms ?? 0) / 1000)} s`;
}

/** At spaces where there are some, else anywhere. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let rest = text;
  while (rest.length > width) {
    const space = rest.lastIndexOf(' ', width);
    const cut = space > width / 2 ? space : width;
    lines.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return [...lines, rest];
}

export function detailLines(row: Row, snapshot: Snapshot, width: number): { title: string; lines: Line[] } {
  const { title, entries } = entriesOf(row, snapshot);
  const lines = entries.flatMap((entry): Line[] => {
    if (typeof entry === 'string') return [{ label: '', text: '' }, { label: entry, text: '', heading: true }];
    const [label, value] = entry;
    return value == null ? [] : wrap(value, Math.max(10, width - LABEL_WIDTH)).map((text, index) => ({ label: index ? '' : label, text }));
  });
  return { title, lines };
}

export const detailRoom = (height: number) => Math.max(1, height - 2);

export function Detail(props: { row: Row; gone: boolean; snapshot: Snapshot; theme: Theme; width: number; height: number; offset: number }) {
  const { row, gone, snapshot, theme, width, height, offset } = props;
  const { title, lines } = detailLines(row, snapshot, width);
  const room = detailRoom(height);
  const more = lines.length > room ? `   ${offset + 1}-${Math.min(lines.length, offset + room)} of ${lines.length}` : '';
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{title}</Text>
        <Text dimColor>{more}</Text>
        {gone && <Text color={theme.warn}>{'   no longer listed, last reading'}</Text>}
      </Text>
      <Text> </Text>
      {lines.slice(offset, offset + room).map((line, index) => (
        <Text key={index} wrap="truncate">
          {/* Names of vLLM's options can be longer than the column. */}
          {line.heading ? <Text bold color={theme.accent}>{line.label}</Text> : <><Text dimColor>{`${line.label} `.padEnd(LABEL_WIDTH)}</Text>{line.text || ' '}</>}
        </Text>
      ))}
    </Box>
  );
}
