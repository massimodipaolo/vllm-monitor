import type { History, Host, Model, Num, Queue, Recent, RequestRecord, Totals } from '../types.js';

/** Long enough that a request which just came in is not a queue yet. */
const WAITING_READINGS = 15;
/** Below this the share of reused tokens says little. */
const ENOUGH_TOKENS = 50_000;

const share = (part: Num, whole: Num) => (part === null || !whole ? null : part / whole);
const percent = (value: number) => `${Math.round(value * 100)}%`;

export interface Findings {
  queue: Queue | null;
  total: Totals | null;
  recent: Recent | null;
  requests: RequestRecord[];
  models: Model[];
  history: History;
  host: Host | null;
  now: number;
}

/** What deserves a look now. The first ones are the early signs of agents running into timeouts. */
export function findAlerts({ queue, total, recent, requests, models, history, host, now }: Findings): string[] {
  const alerts: string[] = [];
  const waited = history.waiting.slice(-WAITING_READINGS);
  if (queue?.waiting && waited.length === WAITING_READINGS && waited.every((value) => value)) alerts.push(`${queue.waiting} waiting: more requests than vLLM can run at once`);
  if (queue?.cacheUsed != null && queue.cacheUsed >= 0.9) alerts.push(`Cache ${percent(queue.cacheUsed)} full: new requests may have to wait`);
  if (recent?.preemptions) alerts.push(`${recent.preemptions} pushed out for lack of cache: they start again from their prompt`);
  const failed = recent?.reasons.error ?? 0;
  if (failed) alerts.push(`${failed} failed inside vLLM`);
  if (recent?.refused) alerts.push(`${recent.refused} calls refused: often a prompt over the longest context, vLLM's log tells`);

  const [now_, before] = [share(recent?.reused ?? null, recent?.prompt ?? null), share(total?.reused ?? null, total?.prompt ?? null)];
  if (now_ !== null && before !== null && recent!.prompt! >= ENOUGH_TOKENS && now_ < before * 0.6) alerts.push(`Cache reuse fell to ${percent(now_)}, from ${percent(before)} since the start`);

  // Only for a single served length: which model a request was for is not known.
  const limits = new Set(models.map((model) => model.maxContext));
  const limit = limits.size === 1 ? [...limits][0]! : null;
  const longest = Math.max(0, ...requests.filter((request) => now - request.at < 600_000).map((request) => request.prompt ?? 0));
  if (limit && longest >= limit * 0.9) alerts.push(`A prompt reached ${percent(longest / limit)} of the longest context`);

  for (const card of host?.gpus ?? []) {
    const reasons = card.throttle?.reasons.filter((reason) => reason !== 'power limit') ?? []; // many cards run at theirs under load
    if (reasons.length) alerts.push(`GPU ${card.index} slowed down: ${reasons.join(', ')}`);
  }
  const memory = share(host?.mem.used ?? null, host?.mem.total ?? null);
  if (memory !== null && memory >= 0.95) alerts.push(`Memory of the machine ${percent(memory)} full`);
  return alerts;
}
