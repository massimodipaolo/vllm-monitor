<img src="assets/logo.svg" width="96" height="96" alt="">

# vllm-monitor

Live, read-only monitor for [vLLM](https://github.com/vllm-project/vllm), in the terminal and as a web page: queue, cache reuse, token speed, finished requests and hardware.
Made for long agent runs, where a full cache or a growing queue shows up here before the agents run into timeouts.

![The Overview: state and totals, eight charts of the last two minutes, and the finished requests](assets/screen-overview.svg)

<sub>Screenshots use sample data.</sub>

> Unofficial project, not affiliated with or endorsed by vLLM.

## Use

```bash
pnpm install && pnpm build

node dist/cli.js                          # the vLLM on this machine, in Docker or not
node dist/cli.js http://192.0.2.10:8000   # a vLLM on another machine: all but its hardware
node dist/cli.js serve                    # publish this machine's readings on port 11436, with a token
node dist/cli.js http://192.0.2.10:11436  # watch a published one, hardware included
node dist/cli.js --json                   # one reading, for scripts
```

`node dist/cli.js --help` lists the options. Views: `1`-`6`. Keys: `↑` `↓` select, `Enter` opens the row, `Esc` goes back, `/` filter, `Space` freeze, `t` theme, `?` help, `q` quit.
Themes: `vllm` (default), `violet`, and `light` for terminals with a light background.

### Install the `vllm-monitor` command

To run it from any folder, build it and link it globally, once, from the project folder:

```bash
pnpm install && pnpm build
pnpm add -g .
```

If pnpm says it has no global bin directory, run `pnpm setup` and open a new terminal. Then `vllm-monitor` replaces `node dist/cli.js` in every command of this page:

```bash
vllm-monitor
vllm-monitor http://192.0.2.10:8000
vllm-monitor serve
```

The command is a link to the project folder and runs the compiled code: after a change or a `git pull`, run `pnpm install && pnpm build` again. If you move or rename the folder, run
`pnpm add -g .` again from there. To uninstall: `pnpm remove -g vllm-monitor`.

### Keep the monitor out of vLLM's log

The monitor reads `/metrics` once a second, and vLLM logs each call. Start vLLM with this option to leave them out:

```bash
vllm serve <model> --disable-access-log-for-endpoints /metrics
```

## Views

**Queue**: what runs and waits, how full the cache is, how much of the prompts came from it, and how well speculative decoding guesses.

![The Queue view: running and waiting requests, bars for the cache and for speculative decoding](assets/screen-queue.svg)

**Requests**: the finished ones with their tokens, speed and times, and the HTTP calls.

![The Requests view: why requests ended, a table of the finished ones, and the HTTP calls](assets/screen-requests.svg)

**Times**: first token, waiting, reading, writing; for the last ten minutes and since vLLM started.

![The Times view: average and percentiles of each time and length](assets/screen-times.svg)

**Models**: what is served, LoRA adapters included, and the options vLLM was started with.

![The Models view: a model with an adapter, the cache, and the options](assets/screen-models.svg)

**Hardware**: graphics cards, vLLM's processes and who is connected.

![The Hardware view: charts, two graphics cards, the vLLM processes and the connected clients](assets/screen-hardware.svg)

## What each connection can see

| | On the machine | Remote, via `serve` | Remote, vLLM's own address |
|---|---|---|---|
| Queue, cache, speed, totals, times | yes | yes | yes |
| Finished requests | while it runs | since `serve` started | while it runs |
| Options of vLLM | yes | yes | no |
| GPU, CPU, memory, processes, clients | yes | yes | no |

Collecting hardware needs Linux. Watching another machine works from any system with Node 22 or later.

## Docker

Nothing to set up: run the monitor on the host, not in the container. It reads `/metrics` through the published port, and finds the container's processes, options and clients in the
host's `/proc`, so it needs no access to Docker. If several containers run vLLM, it picks the one that listens on the same port inside as outside; when that is not clear it says so and
leaves the processes out.

## Alerts

| Alert | When |
|---|---|
| Requests waiting | for 15 seconds without a break |
| Cache nearly full | running requests hold 90% of it |
| Pushed out | a running request lost its place for lack of cache, and started again |
| Cache reuse fell | below 60% of its value since the start, over at least 50,000 prompt tokens |
| Prompt near the limit | 90% of the longest context |
| Calls refused, requests failed | any in the last ten minutes |
| GPU slowed down, memory full | by heat or the power supply; 95% of the machine's memory |

## Watching from another machine

`serve` listens on every interface (`--host`, `--port` change that) and always wants a token there. At its start it prints the token, a command for the terminal monitor, and links that open
the web page already signed in. The token is new at each start, unless you set your own: `VLLM_MONITOR_TOKEN=... node dist/cli.js serve`.

The token is after the `#` of the link, which browsers do not send, so it stays out of access logs. Readings and token still travel in clear text over plain HTTP. On networks you do not
trust, put TLS in front, or keep it on loopback and use a tunnel:

```bash
node dist/cli.js serve --host 127.0.0.1   # on the vLLM machine; no token needed
ssh -N -L 11436:127.0.0.1:11436 user@vllm-host
```

The readings hold model names, client addresses and chosen options of vLLM. Never prompts or answers, which vLLM does not publish, and never the API key.

## Run it as a service

```bash
deploy/install.sh               # install, or update after a git pull; asks for sudo
deploy/install.sh --uninstall   # remove it, except the settings
```

It starts at boot and keeps its token. Token and options are in `/etc/vllm-monitor/env`; after a change, `sudo systemctl restart vllm-monitor`. The program goes to `/opt/vllm-monitor` with its
own copy of Node, and runs as a temporary user that can write nothing.

## Limits

- vLLM publishes totals, not single requests. It raises all its per-request totals at once when a request finishes, so the difference between two readings is that request. When several finish
  within the same second the row shows their average, marked `x2`, `x3` and so on. Which client or model a request was for is not known.
- A request whose client went away is not in vLLM's totals, and so not here.
- "Cache in use" is what running requests hold. Text kept for reuse counts as free, because vLLM drops it when it needs the room.
- Percentiles are estimates, since vLLM counts in ranges; `<` and `>` mark values beyond its first or last one. Averages are exact.
- "Reading" speed comes from `vllm:cudagraph_step_tokens`, which older versions do not have; there it shows `--`.
- While all running requests are still on their prompts the state is "Reading"; as soon as one writes, it is "Generating".
- With an API key on vLLM everything works but the longest context, which comes from `/v1/models`.
- GPU readings come from `nvidia-smi`.
- Checked with vLLM 0.36.0rc1 (nightly).

## Develop

```bash
pnpm dev            # run from source
pnpm test
pnpm test:coverage
pnpm typecheck
pnpm screenshots    # redraw the images of this README, logo included
```

The tests never touch the vLLM or the machine they run on: `test/fake.ts` makes both up. A pre-commit hook, turned on by `pnpm run prepare`, redraws the screenshots when a commit changes
`src/` or `scripts/`.

## License

[MIT](LICENSE). The screen layout follows [Strata](https://github.com/Niko1221/Strata), whose license is in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
