export const STYLE = String.raw`
:root {
  color-scheme: light;
  --page: #f9f9f9; --surface: #ffffff; --ink: #191919; --ink-2: #666666; --line: #e7e7e7;
  --series: #257de0; --reading: #f47230; --good: #0aac23; --warning: #fbb315; --critical: #dc3c3d;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --page: #0b0b0b; --surface: #191919; --ink: #efefef; --ink-2: #9c9c9c; --line: #303030;
    --series: #338ced; --reading: #e76624;
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--page); color: var(--ink); font: 14px/1.45 system-ui, sans-serif; }
header, main { max-width: 1280px; margin: 0 auto; padding: 16px; }
header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; padding-bottom: 0; }
h1 { font-size: 18px; margin: 0; }
h2 { font-size: 14px; margin: 0 0 10px; }
.muted { color: var(--ink-2); }
.grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.badge { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.badge::before { content: ''; width: 9px; height: 9px; border-radius: 50%; background: var(--ink-2); }
.good::before { background: var(--good); }
.warning::before { background: var(--warning); }
.critical::before { background: var(--critical); }
.generating::before { background: var(--series); }
.reading::before { background: var(--reading); }
button, input { font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; padding: 6px 10px; }
button { cursor: pointer; }
:focus-visible { outline: 2px solid var(--series); outline-offset: 1px; }
main, #board { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
#notes:empty { display: none; }
#login { width: 100%; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 14px; min-width: 0; }
.tiles { display: grid; gap: 12px; grid-template-columns: repeat(4, minmax(0, 1fr)); }
.pair { display: grid; gap: 16px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
@media (max-width: 900px) { .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } .pair { grid-template-columns: minmax(0, 1fr); } }
.value { font-size: 22px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.note { color: var(--ink-2); font-size: 12px; min-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.plot { position: relative; margin-top: 8px; border-bottom: 1px solid var(--line); touch-action: pan-y; }
.plot svg { display: block; width: 100%; height: 48px; overflow: visible; }
.plot path { fill: none; stroke: var(--series); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
.cross { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--ink-2); pointer-events: none; }
.tip { position: absolute; bottom: 100%; margin-bottom: 4px; transform: translateX(-50%); background: var(--ink); color: var(--surface); border-radius: 4px; padding: 2px 7px; font-size: 12px; white-space: nowrap; pointer-events: none; z-index: 1; }
.three { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
.meter + .meter, .muted + .meter { margin-top: 10px; }
.row { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 12px; }
.bar { height: 6px; border-radius: 3px; background: var(--line); overflow: hidden; margin: 5px 0; }
.bar > i { display: block; height: 100%; background: var(--series); border-radius: 0 3px 3px 0; }
.bar.reading > i { background: var(--reading); }
.scroll { overflow: auto; max-height: 340px; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 5px 10px 5px 0; border-bottom: 1px solid var(--line); white-space: nowrap; }
th { position: sticky; top: 0; background: var(--surface); color: var(--ink-2); font-weight: 500; font-size: 12px; }
.num { text-align: right; }
#requests { max-height: 380px; }
#engine:not(:empty) { margin-top: 8px; }
#filter { width: 100%; }
#notes .badge { white-space: normal; display: flex; }
h2 .muted { font-weight: 400; }
[data-key] { cursor: pointer; }
tr[data-key]:hover td { background: var(--page); }
tr[data-key]:focus-visible { outline-offset: -2px; }
dialog { width: min(640px, calc(100vw - 24px)); max-height: 85vh; overflow: auto; background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: 10px; padding: 16px; }
dialog::backdrop { background: rgb(0 0 0 / 0.4); }
dialog h2 { font-size: 16px; overflow-wrap: anywhere; min-width: 0; }
dialog h3 { font-size: 13px; margin: 16px 0 4px; }
dl { display: grid; grid-template-columns: minmax(90px, 150px) minmax(0, 1fr); gap: 4px 12px; margin: 0; }
dt { color: var(--ink-2); }
dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
@media (max-width: 700px) { .value { font-size: 17px; } #where { order: 1; flex-basis: 100%; } h1 { flex: 1; } }
#login { max-width: 400px; margin: 12vh auto 0; }
#login form { display: grid; gap: 10px; }
summary { cursor: pointer; font-weight: 600; }
details .scroll { margin-top: 10px; }
`;
