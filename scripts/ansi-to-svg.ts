// Turns a frame of the terminal, with its ANSI codes, into an SVG that looks like a terminal window.

const BAR = 34, PAD = 14, CW = 8.4, LH = 20;
const LOOKS = {
  dark: { bg: '#0C0C0C', fg: '#CCCCCC', bar: '#1F1F1F' },
  light: { bg: '#FFFFFF', fg: '#27272A', bar: '#E4E4E7' },
};
/** The colours a terminal has names for, by the code that sets them; 10 more is the background. */
const FOREGROUND: Record<number, string> = {
  30: '#0C0C0C', 31: '#E74856', 32: '#4EC94E', 33: '#E5C454', 34: '#5B8DEF', 35: '#C386F1', 36: '#4CC9D9', 37: '#CCCCCC',
  90: '#767676', 91: '#FF6B76', 92: '#6EE07A', 93: '#FFE07A', 94: '#82AAFF', 95: '#DDA6FF', 96: '#7DE3F0', 97: '#FFFFFF',
};
interface Style { fg?: string; bg?: string; bold?: boolean; dim?: boolean; inverse?: boolean }

function parse(line: string) {
  const cells: { ch: string; st: Style }[] = [];
  let st: Style = {};
  for (const part of line.split(/(\x1b\[[0-9;?]*[A-Za-z])/)) {
    const code = /^\x1b\[([0-9;]*)m$/.exec(part)?.[1];
    if (code === undefined) {
      // Other sequences move the cursor or clear the screen: nothing to draw.
      if (!part.startsWith('\x1b')) for (const ch of part) cells.push({ ch, st });
      continue;
    }
    const [k, kind, ...rgb] = code.split(';').map(Number);
    if (!k) st = {};
    else if (k === 1) st = { ...st, bold: true };
    else if (k === 2) st = { ...st, dim: true };
    else if (k === 22) st = { ...st, bold: false, dim: false };
    else if (k === 7 || k === 27) st = { ...st, inverse: k === 7 };
    else if (k === 38 && kind === 2) st = { ...st, fg: `rgb(${rgb.join(',')})` };
    else if (k === 48 && kind === 2) st = { ...st, bg: `rgb(${rgb.join(',')})` };
    else if (k === 49) st = { ...st, bg: undefined };
    else if (k === 39) st = { ...st, fg: undefined };
    else if (k in FOREGROUND) st = { ...st, fg: FOREGROUND[k] };
    else if (k - 10 in FOREGROUND) st = { ...st, bg: FOREGROUND[k - 10] };
    else throw new Error(`ANSI code not handled: ${code}`);
  }
  return cells;
}

const n = (v: number) => +v.toFixed(2);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Borders, bars and sparklines are drawn, not written: fonts leave gaps between them. */
const BLOCKS = '▁▂▃▄▅▆▇█';
const CORNERS: Record<string, string> = {
  '│': `m${CW / 2} 0v${LH}`,
  '╭': `m${CW / 2} ${LH}v-6q0 -4 ${CW / 2} -4`,
  '╮': `m${CW / 2} ${LH}v-6q0 -4 -${CW / 2} -4`,
  '╰': `m${CW / 2} 0v6q0 4 ${CW / 2} 4`,
  '╯': `m${CW / 2} 0v6q0 4 -${CW / 2} 4`,
};

export interface Picture {
  cols: number;
  /** In the title bar of the window. */
  title: string;
  /** For who cannot see the image. */
  label: string;
  look?: keyof typeof LOOKS;
}

export function svg(frame: string, { cols, title, label, look = 'dark' }: Picture): string {
  const { bg, fg, bar } = LOOKS[look];
  const lines = frame.replace(/\n$/, '').split('\n');
  const w = n(cols * CW + 2 * PAD), h = BAR + 8 + lines.length * LH + 10;
  let body = '';
  lines.forEach((line, row) => {
    const y = BAR + 8 + row * LH;
    const cells = parse(line);
    for (let i = 0, j = 0; i < cells.length; i = j) {
      const { st } = cells[i]!;
      while (j < cells.length && cells[j]!.st === st) j++;
      const text = cells.slice(i, j).map((cell) => cell.ch).join('');
      const color = st.fg ?? fg;
      const [ink, ground] = st.inverse ? [st.bg ?? bg, color] : [color, st.bg];
      const dim = st.dim ? ' opacity=".6"' : '';
      const x = (k: number) => n(PAD + (i + k) * CW);
      if (ground) body += `<path fill="${ground}" d="M${x(0)} ${y}h${n(text.length * CW + 0.2)}v${LH}H${x(0)}z"/>\n`;
      for (const { 0: t, index } of text.matchAll(/─+|[│╭╮╰╯]/g)) {
        body += `<path fill="none" stroke="${ink}"${dim} d="M${x(index)} ${y}${t[0] === '─' ? `m0 ${LH / 2}h${n(t.length * CW)}` : CORNERS[t]}"/>\n`;
      }
      for (const { 0: t, index } of text.matchAll(/█+|░+/g)) {
        body += `<path fill="${ink}"${t[0] === '░' ? ' opacity=".18"' : dim} d="M${x(index)} ${y + 2}h${n(t.length * CW)}v${LH - 5}H${x(index)}z"/>\n`;
      }
      for (const { 0: t, index } of text.matchAll(/[▁▂▃▄▅▆▇]+/g)) {
        const d = [...t].map((c, k) => `M${x(index + k)} ${y + LH - 3}v-${n(((BLOCKS.indexOf(c) + 1) / 8) * (LH - 5))}h${CW}V${y + LH - 3}z`);
        body += `<path fill="${ink}"${dim} d="${d.join('')}"/>\n`;
      }
      for (const { 0: t, index } of text.matchAll(/[^\s─│╭╮╰╯░▁▂▃▄▅▆▇█]+(?: [^\s─│╭╮╰╯░▁▂▃▄▅▆▇█]+)*/g)) {
        body += `<text x="${x(index)}" y="${y + 14.5}" fill="${ink}"${dim}${st.bold ? ' font-weight="700"' : ''} textLength="${n(t.length * CW)}" lengthAdjust="spacingAndGlyphs">${esc(t)}</text>\n`;
      }
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(label)}" font-family="ui-monospace,'Cascadia Mono',Menlo,Consolas,'DejaVu Sans Mono',monospace" font-size="14">
<rect width="${w}" height="${h}" rx="10" fill="${bg}"/>
<path fill="${bar}" d="M0 ${BAR}V10a10 10 0 0 1 10-10H${w - 10}a10 10 0 0 1 10 10V${BAR}z"/>
<circle cx="20" cy="17" r="6" fill="#FF5F57"/><circle cx="40" cy="17" r="6" fill="#FEBC2E"/><circle cx="60" cy="17" r="6" fill="#28C840"/>
<text x="${w / 2}" y="22" text-anchor="middle" font-size="12.5" fill="${fg}" opacity=".7">${esc(title)}</text>
${body}</svg>
`;
}
