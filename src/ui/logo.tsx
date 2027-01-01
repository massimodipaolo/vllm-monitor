import { Box, Text } from 'ink';
import { BLUE, TILE } from '../web/logo.js';

/** The logo in a few characters, for the title. */
export const FACE = '(•>';

const COLORS: Record<string, string | undefined> = { T: TILE, K: '#17191C', W: '#FFFFFF', O: '#E8501A', B: BLUE };

/** assets/logo.svg as 18×18 pixels: T tile, K body, W face, O beak and feet, B the long stroke of the V, "." transparent. */
const PIXELS = [
  '.TTTTTTTTTTTTTTTT.',
  'TTTTTTTTTTTTTTTTTT',
  'TTTTTTKKKKKKTTTTTT',
  'TTTTKKKKKKKKKKTTTT',
  'TTTKKKKKKKKKKKKTTT',
  'TTTKKKWWKKWWKKKTTT',
  'TTTKKWWWWWWWWKKTTT',
  'TTTKKWKWWWWKWKKTTT',
  'TTTKKWKWWWWKWKKTTT',
  'TTTKKWWOWWKWBKKTTT',
  'TTTKKWWWOWKWBKKTTT',
  'TTTKKWWOWWWBWKKTTT',
  'TTTKKWWWWWWWWKKTTT',
  'TTTKKWWWWWWWWKKTTT',
  'TTTKKKKKKKKKKKKTTT',
  'TTTTTOOOTTOOOTTTTT',
  'TTTTTTTTTTTTTTTTTT',
  '.TTTTTTTTTTTTTTTT.',
];

export const LOGO_HEIGHT = PIXELS.length / 2;

/** With fewer than 256 colours the logo would be a smudge. */
export const manyColors = () => (process.stdout.getColorDepth?.() ?? 1) >= 8;

/** One character per two stacked pixels; neighbours with the same colours share a Text. */
function runs(top: string, bottom: string) {
  const out: { text: string; color?: string; backgroundColor?: string }[] = [];
  for (let x = 0; x < top.length; x++) {
    const upper = COLORS[top[x]!];
    const lower = COLORS[bottom[x]!];
    const cell = upper ? { text: '▀', color: upper, backgroundColor: lower } : { text: lower ? '▄' : ' ', color: lower, backgroundColor: undefined };
    const last = out.at(-1);
    if (last?.text[0] === cell.text && last.color === cell.color && last.backgroundColor === cell.backgroundColor) last.text += cell.text;
    else out.push(cell);
  }
  return out;
}

const LINES = Array.from({ length: LOGO_HEIGHT }, (_, i) => runs(PIXELS[2 * i]!, PIXELS[2 * i + 1]!));

export function Logo() {
  return (
    <Box flexDirection="column" flexShrink={0}>
      {LINES.map((line, i) => (
        <Text key={i}>{line.map(({ text, ...colors }, j) => <Text key={j} {...colors}>{text}</Text>)}</Text>
      ))}
    </Box>
  );
}

const splashHeight = (width: number, text: string) => LOGO_HEIGHT + 2 + Math.ceil(text.length / width); // a blank line, the name and the text
export const hasSplash = (width: number, height: number, text: string) => height >= splashHeight(width, text) && manyColors();

/** Shown until the first reading. Without the room or the colours for the logo only the text is left. */
export function Splash({ width, height, text, color }: { width: number; height: number; text: string; color?: string }) {
  if (!hasSplash(width, height, text)) return <Text color={color}>{text}</Text>;
  // Whole rows: with justifyContent="center" an odd remainder makes the lines overlap.
  return (
    <Box flexDirection="column" width={width} alignItems="center" paddingTop={Math.floor((height - splashHeight(width, text)) / 2)}>
      <Logo />
      <Text> </Text>
      <Text bold>vllm-monitor</Text>
      <Text color={color} dimColor={!color}>{text}</Text>
    </Box>
  );
}
