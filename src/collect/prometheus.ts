import type { Estimate, Num } from '../types.js';

export interface Sample {
  labels: Record<string, string>;
  value: number;
}

/** `buckets` are [upper bound, samples up to it], the last bound being Infinity. */
export interface Histogram {
  count: number;
  sum: number;
  buckets: [bound: number, upTo: number][];
}

const LINE = /^([a-zA-Z_:][\w:]*)(?:\{(.*)\})? (\S+)/;
const LABEL = /(\w+)="((?:[^"\\]|\\.)*)"/g;

const unescape = (text: string) => text.replace(/\\(.)/g, (_, char: string) => (char === 'n' ? '\n' : char));

/** The text Prometheus reads, by metric name. What is absent answers null, so that it never shows as zero. */
export class Metrics {
  private samples = new Map<string, Sample[]>();

  constructor(text: string) {
    for (const line of text.split('\n')) {
      if (!line || line.startsWith('#')) continue;
      const found = LINE.exec(line);
      if (!found) continue;
      const value = Number(found[3] === '+Inf' ? 'Infinity' : found[3]);
      if (Number.isNaN(value)) continue;
      const labels: Record<string, string> = Object.create(null);
      for (const [, key, raw] of (found[2] ?? '').matchAll(LABEL)) labels[key!] = raw!.includes('\\') ? unescape(raw!) : raw!;
      const list = this.samples.get(found[1]!);
      if (list) list.push({ labels, value });
      else this.samples.set(found[1]!, [{ labels, value }]);
    }
  }

  all(name: string): Sample[] {
    return this.samples.get(name) ?? [];
  }

  /** Over all engines, and over every other label that `where` does not fix. */
  sum(name: string, where: Record<string, string> = {}): Num {
    const found = this.all(name).filter(({ labels }) => Object.entries(where).every(([key, value]) => labels[key] === value));
    return found.length ? found.reduce((sum, { value }) => sum + value, 0) : null;
  }

  mean(name: string): Num {
    const found = this.all(name);
    return found.length ? found.reduce((sum, { value }) => sum + value, 0) / found.length : null;
  }

  by(name: string, label: string): Record<string, number> {
    const sums: Record<string, number> = {};
    for (const { labels, value } of this.all(name)) {
      const key = labels[label];
      if (key !== undefined) sums[key] = (sums[key] ?? 0) + value;
    }
    return sums;
  }

  histogram(name: string): Histogram | null {
    const [count, sum] = [this.sum(`${name}_count`), this.sum(`${name}_sum`)];
    if (count === null || sum === null) return null;
    const bounds = new Map<number, number>();
    for (const { labels, value } of this.all(`${name}_bucket`)) {
      const bound = Number(labels.le === '+Inf' ? 'Infinity' : labels.le);
      if (!Number.isNaN(bound)) bounds.set(bound, (bounds.get(bound) ?? 0) + value);
    }
    return { count, sum, buckets: [...bounds].sort(([a], [b]) => a - b) };
  }
}

/** What was added between two readings of the same histogram. */
export function since(now: Histogram, before: Histogram): Histogram {
  const old = new Map(before.buckets);
  return { count: now.count - before.count, sum: now.sum - before.sum, buckets: now.buckets.map(([bound, upTo]) => [bound, upTo - (old.get(bound) ?? 0)]) };
}

/** Within a range the samples are taken as evenly spread. */
export function quantile({ buckets }: Histogram, share: number): Estimate | null {
  const total = buckets.at(-1)?.[1] ?? 0;
  if (total <= 0) return null;
  const rank = share * total;
  let [low, below] = [0, 0];
  for (const [i, [bound, upTo]] of buckets.entries()) {
    if (upTo >= rank && upTo > below) {
      if (bound === Infinity) return { value: low, side: 'above' };
      return i === 0 ? { value: bound, side: 'below' } : { value: low + ((bound - low) * (rank - below)) / (upTo - below) };
    }
    [low, below] = [bound, upTo];
  }
  return null;
}
