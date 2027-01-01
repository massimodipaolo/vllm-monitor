import { createHash } from 'node:crypto';
import { logo } from './logo.js';
import { SCRIPT } from './script.js';
import { STYLE } from './style.js';

const hash = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

/** Only this page's own script and style run, and they can only talk to this server. */
export const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': `default-src 'none'; script-src ${hash(SCRIPT)}; style-src ${hash(STYLE)}; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'referrer-policy': 'no-referrer',
};

/** The dashboard. It holds no readings: the script fetches them from /api/snapshot, with the token when one is set. */
export const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>vLLM monitor</title>
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(logo(''))}">
<style>${STYLE}</style>
</head>
<body>
<header>
  ${logo('width="32" height="32" aria-hidden="true"')}  <h1>vLLM monitor</h1>
  <span id="where" class="muted grow"></span>
  <span id="state" class="badge" hidden></span>
  <span id="live" class="badge">Connecting</span>
  <button id="pause" type="button" hidden>Pause</button>
  <button id="forget" type="button" hidden>Forget token</button>
</header>
<main>
  <noscript>This page needs JavaScript.</noscript>
  <div id="error" class="card" role="status" hidden></div>
  <section id="login" class="card" hidden>
    <form id="login-form">
      <h2>This monitor needs a token</h2>
      <label for="token">The token that serve printed at its start, or VLLM_MONITOR_TOKEN on the server</label>
      <input id="token" type="password" autocomplete="off" required>
      <button type="submit">Connect</button>
      <div id="login-error" role="alert"></div>
      <div class="muted">Kept in this tab only, until you close it.</div>
    </form>
  </section>
  <div id="board" hidden>
    <div id="notes"></div>
    <div id="tiles" class="tiles"></div>
    <section class="card">
      <div><strong>Since start</strong> <span id="since-start"></span></div>
      <div><strong id="recent-title"></strong><span id="recent"></span></div>
      <div id="system" class="muted"></div>
    </section>
    <details id="history-box" class="card">
      <summary>Last two minutes as a table</summary>
      <div id="history" class="scroll" tabindex="0"></div>
    </details>
    <div class="three">
      <section class="card"><h2>Queue</h2><div id="queue"></div></section>
      <section class="card"><h2>Cache</h2><div id="cache"></div></section>
      <section id="guess-card" class="card"><h2>Speculative decoding</h2><div id="guesses"></div></section>
    </div>
    <input id="filter" type="search" placeholder="Filter requests, models, clients and calls" aria-label="Filter">
    <section class="card"><h2>Finished requests <span class="muted">while the monitor was running; x3 = average of three that ended together</span></h2><div id="requests" class="scroll" tabindex="0"></div></section>
    <div class="pair">
      <section class="card"><h2>Times and lengths <span id="timings-title" class="muted"></span></h2><div id="timings" class="scroll" tabindex="0"></div></section>
      <section class="card"><h2>Times and lengths <span class="muted">since start</span></h2><div id="timings-all" class="scroll" tabindex="0"></div></section>
    </div>
    <div class="pair">
      <section class="card"><h2>Served models</h2><div id="models" class="scroll" tabindex="0"></div><div id="engine" class="muted"></div></section>
      <section class="card"><h2>HTTP calls <span class="muted">since start</span></h2><div id="http" class="scroll" tabindex="0"></div></section>
    </div>
    <section id="gpu-card" class="card"><h2>Graphics cards</h2><div id="gpus" class="scroll" tabindex="0"></div></section>
    <section id="process-card" class="card"><h2>vLLM processes</h2><div id="processes" class="scroll" tabindex="0"></div></section>
    <div class="pair">
      <section id="options-card" class="card"><h2>vLLM options</h2><div id="options"></div></section>
      <section id="clients-card" class="card"><h2>Connected clients</h2><div id="clients" class="scroll" tabindex="0"></div></section>
    </div>
  </div>
</main>
<dialog id="detail" aria-labelledby="detail-title">
  <div class="row"><h2 id="detail-title"></h2><button id="detail-close" type="button">Close</button></div>
  <div id="detail-body"></div>
</dialog>
<script>${SCRIPT}</script>
</body>
</html>
`;
