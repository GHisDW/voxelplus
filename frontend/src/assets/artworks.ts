import stone from './pixel/stone.png';
import cobblestone from './pixel/cobblestone.png';
import mossyStoneBricks from './pixel/mossy_stone_bricks.png';
import stoneBricks from './pixel/stone_bricks.png';
import grassTop from './pixel/grass_top.png';
import cherryPlanks from './pixel/cherry_planks.png';
import warpedPlanks from './pixel/warped_planks.png';
import bricks from './pixel/bricks.png';
import emeraldOre from './pixel/emerald_ore.png';
import oakPlanks from './pixel/oak_planks.png';
import darkOakPlanks from './pixel/dark_oak_planks.png';
import dirt from './pixel/dirt.png';

export interface ArtworkPreset {
  id: string;
  name: string;
  gradient: string;
  accentColor: string;
  theme: string;
}

/** Tints one block texture with a dark or coloured overlay so text stays readable. */
function blockStyle(texture: string, tint: string, size = 40): string {
  return `linear-gradient(${tint}, ${tint}), url(${texture}) center / ${size}px ${size}px repeat`;
}

export const ARTWORK_PRESETS: ArtworkPreset[] = [
  {
    id: 'preset:lush_caves',
    name: 'Lush Caves',
    gradient: blockStyle(grassTop, 'rgba(6, 32, 18, 0.5)'),
    accentColor: '#6ab84a',
    theme: 'green'
  },
  {
    id: 'preset:cherry_grove',
    name: 'Cherry Grove',
    gradient: blockStyle(cherryPlanks, 'rgba(48, 8, 22, 0.42)'),
    accentColor: '#e28aa8',
    theme: 'pink'
  },
  {
    id: 'preset:deep_dark',
    name: 'Deep Dark & Ancient City',
    gradient: blockStyle(warpedPlanks, 'rgba(6, 22, 24, 0.62)'),
    accentColor: '#4fb3c4',
    theme: 'teal'
  },
  {
    id: 'preset:nether_fortress',
    name: 'Nether Fortress & Crimson Forest',
    gradient: blockStyle(bricks, 'rgba(40, 8, 6, 0.55)'),
    accentColor: '#e05a4f',
    theme: 'red'
  },
  {
    id: 'preset:end_dimension',
    name: 'The End & Outer Islands',
    gradient: blockStyle(stoneBricks, 'rgba(18, 10, 34, 0.62)'),
    accentColor: '#c084fc',
    theme: 'purple'
  },
  {
    id: 'preset:sunset_plains',
    name: 'Sunset Savanna & Plains',
    gradient: blockStyle(oakPlanks, 'rgba(52, 30, 6, 0.48)'),
    accentColor: '#e8c14a',
    theme: 'gold'
  },
  {
    id: 'preset:mountain_vista',
    name: 'Frozen Peaks & Jagged Mountains',
    gradient: blockStyle(cobblestone, 'rgba(12, 22, 36, 0.55)'),
    accentColor: '#6fc9d8',
    theme: 'blue'
  }
];

/** Extra textures kept for use elsewhere in the pixel theme. */
export const PIXEL_TEXTURES = {
  stone,
  mossyStoneBricks,
  emeraldOre,
  darkOakPlanks,
  dirt
};

export function getArtworkStyle(artwork: string | null | undefined): string {
  if (!artwork) {
    return ARTWORK_PRESETS[0].gradient;
  }
  if (artwork.startsWith('preset:')) {
    const found = ARTWORK_PRESETS.find(p => p.id === artwork);
    return found ? found.gradient : ARTWORK_PRESETS[0].gradient;
  }
  // User custom uploaded data URL
  return `url('${artwork}') center/cover no-repeat`;
}
