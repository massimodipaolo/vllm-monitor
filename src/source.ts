import { Collector, type CollectorOptions } from './collect/collector.js';
import { fetchJson, HttpError } from './http.js';
import { SNAPSHOT_PATH } from './server.js';
import type { Snapshot } from './types.js';

export interface Update {
  snapshot: Snapshot | null;
  error: string | null;
}

export interface Source {
  /** What the header shows as the connection. */
  label: string;
  start(listener: (update: Update) => void): () => void;
}

const messageOf = (error: Error) => error.message || String((error as NodeJS.ErrnoException).code ?? 'connection failed');

export function collectorSource(options: CollectorOptions, label = `local ${options.url}`): Source {
  return {
    label,
    start(listener) {
      const collector = new Collector(options);
      collector.subscribe((snapshot) => listener({ snapshot, error: null }));
      collector.start().catch((error: Error) => listener({ snapshot: null, error: messageOf(error) }));
      return () => collector.stop();
    },
  };
}

/** null when the address is not a monitor server, and so perhaps a plain vLLM. */
export async function readMonitor(url: string, token?: string): Promise<Snapshot | null> {
  try {
    const snapshot = await fetchJson<Snapshot>(`${url}${SNAPSHOT_PATH}`, { token });
    if (snapshot?.schema !== 1) throw new Error(`${url} speaks a different monitor version: update both sides`);
    return snapshot;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    if (error.status === 401) throw new Error('The monitor server wants a token: set VLLM_MONITOR_TOKEN');
    if (error.status === 503) throw new Error('The monitor server is starting');
    if (error.status === 404) return null;
    throw error;
  }
}

/** Watches a monitor server. When the address turns out to be a plain vLLM, its metrics are read from here instead. */
export function remoteSource(url: string, token?: string, intervalMs = 1000): Source {
  return {
    label: url,
    start(listener) {
      let stopped = false;
      let timer: NodeJS.Timeout | undefined;
      let stopCollector: (() => void) | undefined;
      const loop = async () => {
        const update = await readMonitor(url, token).then(
          (snapshot): Update | null => snapshot && { snapshot, error: null },
          (error: Error): Update => ({ snapshot: null, error: messageOf(error) }),
        );
        if (stopped) return;
        if (!update) return void (stopCollector = collectorSource({ url, host: false, intervalMs }).start(listener));
        listener(update);
        timer = setTimeout(() => void loop(), intervalMs);
      };
      void loop();
      return () => {
        stopped = true;
        clearTimeout(timer);
        stopCollector?.();
      };
    },
  };
}
