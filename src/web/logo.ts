export const TILE = '#FFD166';
/** The long stroke of the V. */
export const BLUE = '#2B8FE8';

/**
 * The logo as SVG. The penguin is the one of coolify-tui and ollama-monitor: per project only the tile's colour and what it wears and says change.
 * assets/logo.svg is written from here by `pnpm screenshots`.
 */
export const logo = (attributes: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" ${attributes}>
  <rect width="120" height="120" rx="26" fill="${TILE}"/>
  <g transform="translate(60 60) scale(.8) translate(-60 -61)">
    <path fill="#E8501A" d="M34 102h20v10H34zM66 102h20v10H66z"/>
    <path fill="#17191C" d="M20 104V50a40 40 0 0 1 80 0v54z"/>
    <path fill="#FFF" d="M32 95V52a15 15 0 0 1 28-7 15 15 0 0 1 28 7v43z"/>
    <circle cx="46" cy="52" r="5" fill="#17191C"/>
    <circle cx="74" cy="52" r="5" fill="#17191C"/>
    <path fill="none" stroke="#E8501A" stroke-width="8" stroke-linecap="square" d="M50 65l11 9-11 9"/>
    <path fill="#17191C" d="M70 69h5.5l4 19h-4z"/>
    <path fill="${BLUE}" d="M75.5 88h5.5l5-24h-5.5z"/>
  </g>
</svg>
`;
