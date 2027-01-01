// Draws the README screenshots: pnpm screenshots
// Renders the real interface on made-up data (no connection to vLLM) and saves each view as SVG in assets/, with the logo.
import { writeFileSync } from 'node:fs';
import { svg } from './ansi-to-svg.js';
import { NOW, sample } from './sample-data.js';

// Before Ink loads: true colours, and a fixed clock so that the images only change with the interface.
process.env.FORCE_COLOR = '3';
process.env.TZ = 'UTC';
Date.now = () => NOW;
const { renderToString } = await import('ink');
const { Screen, VIEWS } = await import('../src/ui/app.js');
const { THEMES } = await import('../src/ui/widgets.js');
const { logo } = await import('../src/web/logo.js');

const PROJECT = 'vllm-monitor';
const COLS = 132;
/** Terminal rows for each view, in the order of the views. */
const ROWS = [34, 25, 30, 20, 18, 29];

const write = (path: string, text: string) => writeFileSync(new URL(`../assets/${path}`, import.meta.url), text);

write('logo.svg', logo(`role="img" aria-label="${PROJECT}"`));
VIEWS.forEach(({ name }, view) => {
  const frame = renderToString(
    <Screen
      snapshot={sample} error={null} stale={false} frozen={false} label="local http://127.0.0.1:8000" view={view} theme={THEMES[0]!} width={COLS} height={ROWS[view]!}
      filter="" typing={false} selected={0} detail={null} help={false}
    />,
    { columns: COLS },
  );
  const file = `screen-${name.toLowerCase()}.svg`;
  write(file, svg(frame, { cols: COLS, title: PROJECT, label: `${PROJECT}, ${name} view with sample data` }));
  console.log(`assets/${file}`);
});
