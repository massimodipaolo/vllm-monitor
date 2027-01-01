import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
import type { Num } from '../types.js';
import { fit, spark } from './format.js';

export interface Theme {
  /** As given to --theme. */
  name: string;
  /** Headings and the current tab. Without one they keep the terminal's own text colour. */
  accent?: string;
  /** The title: its ground, and the text on it. */
  badge: string;
  ink: string;
  /** What is going on: states, charts, successful calls. */
  live: string;
  reading: string;
  warn: string;
  error: string;
}

/** The first one is the default; `t` goes through them in this order. */
export const THEMES: Theme[] = [
  { name: 'vllm', badge: '#7CC7FF', ink: '#0C0C0C', live: '#34D399', reading: '#5AA9FF', warn: '#F5C56B', error: '#F28B82' },
  { name: 'violet', accent: '#A391FF', badge: '#A391FF', ink: '#0C0C0C', live: '#A391FF', reading: '#4CC9D9', warn: '#F5C56B', error: '#F28B82' },
  { name: 'light', accent: '#3F3F46', badge: '#3F3F46', ink: '#FFFFFF', live: '#0C8A60', reading: '#1F6FD1', warn: '#9A6700', error: '#C0362C' },
];

export function Bar({ value, width, color }: { value: Num; width: number; color: string }) {
  const filled = value === null ? 0 : Math.round(Math.max(0, Math.min(1, value)) * width);
  return (
    <Text wrap="truncate">
      <Text color={color}>{'█'.repeat(filled)}</Text>
      <Text dimColor>{'░'.repeat(Math.max(0, width - filled))}</Text>
    </Text>
  );
}

export interface TileProps {
  title: string;
  value: string;
  note: string;
  series: Num[];
  low?: number;
  high?: number;
  color: string;
  width: number;
}

/** Drawn by hand because the title sits in the border. */
export function Tile({ title, value, note, series, low, high, color, width }: TileProps) {
  const inner = width - 4;
  const side = <Text dimColor>│</Text>;
  const line = (content: ReactNode) => (
    <Text wrap="truncate">
      {side} {content} {side}
    </Text>
  );
  return (
    <Box flexDirection="column" width={width}>
      <Text dimColor wrap="truncate">{`╭─ ${title} ${'─'.repeat(Math.max(0, width - title.length - 5))}╮`}</Text>
      {line(<Text bold>{fit(value, inner)}</Text>)}
      {line(<Text dimColor>{fit(note, inner)}</Text>)}
      {line(<Text color={color}>{spark(series, inner, low, high)}</Text>)}
      <Text dimColor wrap="truncate">{`╰${'─'.repeat(width - 2)}╯`}</Text>
    </Box>
  );
}

export interface Column {
  title: string;
  width: number;
  align?: 'left' | 'right';
}

export type Cell = string | { text: string; color: string };

export function Table({ columns, rows, empty, selected = -1 }: { columns: Column[]; rows: Cell[][]; empty: string; selected?: number }) {
  return (
    <Box flexDirection="column">
      <Text dimColor wrap="truncate">
        {columns.map((column) => fit(column.title, column.width, column.align)).join('  ')}
      </Text>
      {rows.length === 0 && <Text dimColor>{empty}</Text>}
      {rows.map((row, index) => (
        <Text key={index} wrap="truncate" inverse={index === selected}>
          {columns.map((column, i) => {
            const cell = row[i] ?? '';
            const text = fit(typeof cell === 'string' ? cell : cell.text, column.width, column.align) + (i < columns.length - 1 ? '  ' : '');
            return typeof cell === 'string' ? text : <Text key={i} color={cell.color}>{text}</Text>;
          })}
        </Text>
      ))}
    </Box>
  );
}
