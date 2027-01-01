// Runs before every test file: no test may reach the network, only servers it starts on this machine.
const LOCAL = new Set(['127.0.0.1', 'localhost', '[::1]']);
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : String(input));
  return LOCAL.has(hostname) ? realFetch(input, init) : Promise.reject(new Error(`Blocked by test/setup.ts: ${hostname}`));
};
