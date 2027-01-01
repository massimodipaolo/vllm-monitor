/** GET over a one-shot connection, so the monitor's own polling does not show up as an open client connection. */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export class HttpError extends Error {
  constructor(readonly status: number, url: string) {
    super(`${url} answered ${status}`);
  }
}

const MAX_BYTES = 8 * 1024 * 1024;

interface Options {
  token?: string;
  timeoutMs?: number;
  maxBytes?: number;
}

export function fetchText(url: string, { token, timeoutMs = 3000, maxBytes = MAX_BYTES }: Options = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, {
      agent: false,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        accept: 'application/json, text/plain',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    req.on('error', (error) => reject(error.name === 'AbortError' || error.name === 'TimeoutError' ? new Error(`${target.origin} did not answer in time`) : error));
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(new Error(`${target.origin} sent too much data`)); // first, or the cut connection becomes the reason
          req.destroy();
        } else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new HttpError(res.statusCode ?? 0, target.origin + target.pathname));
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
    });
    req.end();
  });
}

export async function fetchJson<T>(url: string, options?: Options): Promise<T> {
  const text = await fetchText(url, options);
  try {
    return JSON.parse(text) as T;
  } catch {
    const { origin, pathname } = new URL(url);
    throw new Error(`${origin}${pathname} did not answer with JSON`);
  }
}
