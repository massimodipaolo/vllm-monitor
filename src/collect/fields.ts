import type { Num } from '../types.js';

/** The number after a name that starts a line, as /proc and systemctl print them: `MemTotal:  5 kB`, `pgpgin 5`, `NRestarts=5`. */
export function numberOf(text: string, name: string): Num {
  for (const line of text.split('\n')) {
    const digits = line.startsWith(name) ? /^[:=\s]\s*(\d+)/.exec(line.slice(name.length))?.[1] : undefined;
    if (digits !== undefined) return Number(digits);
  }
  return null;
}
