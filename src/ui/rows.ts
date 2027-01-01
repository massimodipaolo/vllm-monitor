import type { GpuCard, Model, RequestRecord, Snapshot, Timing, VllmProcess } from '../types.js';

/** What can be selected and opened. The key finds the same thing again in the next reading. */
export type Row = { key: string } & (
  | { kind: 'request'; request: RequestRecord }
  | { kind: 'timing'; timing: Timing }
  | { kind: 'model'; model: Model }
  | { kind: 'gpu'; card: GpuCard }
  | { kind: 'process'; process: VllmProcess }
  | { kind: 'clients' }
);

export const matches = (filter: string, ...fields: unknown[]) => !filter || fields.join(' ').toLowerCase().includes(filter.toLowerCase());

/** The rows of a view by section, in the order in which the selection moves through them. */
export function sectionsOf(view: number, snapshot: Snapshot, filter: string): Row[][] {
  const requests = () => snapshot.requests.filter((r) => matches(filter, r.reason, r.prompt, r.output)).map((request): Row => ({ key: `request ${request.key}`, kind: 'request', request }));
  switch (view) {
    case 0: case 2: return [requests()];
    case 3: return [snapshot.timings.map((timing): Row => ({ key: `timing ${timing.name}`, kind: 'timing', timing }))];
    case 4: return [snapshot.models.filter((model) => matches(filter, model.name, model.root)).map((model): Row => ({ key: `model ${model.name}`, kind: 'model', model }))];
    case 5: return [
      (snapshot.host?.gpus ?? []).map((card): Row => ({ key: `gpu ${card.index}`, kind: 'gpu', card })),
      (snapshot.host?.processes ?? []).map((process): Row => ({ key: `process ${process.pid}`, kind: 'process', process })),
      snapshot.connections?.clients.length ? [{ key: 'clients', kind: 'clients' }] : [],
    ];
    default: return [];
  }
}

/** The part of a list that fits, moved so that the selected row is in it. `selected` outside the list means none. */
export function visible<T>(items: T[], room: number, selected: number): { items: T[]; start: number; selected: number } {
  const inside = selected >= 0 && selected < items.length;
  const start = inside ? Math.max(0, Math.min(selected - Math.floor(room / 2), items.length - room)) : 0;
  return { items: items.slice(start, start + room), start, selected: inside ? selected - start : -1 };
}
