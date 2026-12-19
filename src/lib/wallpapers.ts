import type { CSSProperties } from 'react';
import constellationImg from '../assets/images/asturachat_chat_wallpaper_1797554667617.jpg';

export interface WallpaperPreset {
  id: string;
  label: string;
  description: string;
  style: CSSProperties;
}

export const WALLPAPER_PRESETS: WallpaperPreset[] = [
  {
    id: 'constellation',
    label: 'Gold Constellation',
    description: 'Signature obsidian stars',
    style: {
      backgroundImage: `linear-gradient(180deg, rgba(5, 5, 6, 0.35), rgba(5, 5, 6, 0.55)), url(${constellationImg})`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
    },
  },
  {
    id: 'obsidian',
    label: 'Pure Obsidian',
    description: 'Clean minimal surface',
    style: {
      backgroundColor: 'var(--bg-canvas)',
      backgroundImage: 'none',
    },
  },
  {
    id: 'gold-mist',
    label: 'Gold Mist',
    description: 'Soft luminous aurora',
    style: {
      backgroundImage:
        'radial-gradient(ellipse 80% 60% at 15% 10%, rgba(214, 175, 69, 0.24) 0%, transparent 62%), radial-gradient(ellipse 75% 55% at 88% 92%, rgba(248, 214, 107, 0.18) 0%, transparent 64%), linear-gradient(160deg, #0d0b07 0%, #171209 50%, #090806 100%)',
    },
  },
  {
    id: 'royal-silk',
    label: 'Royal Silk',
    description: 'Warm bronze satin sheen',
    style: {
      backgroundImage:
        'linear-gradient(135deg, rgba(214, 175, 69, 0.16) 0%, rgba(18, 13, 6, 0.92) 42%, rgba(148, 106, 14, 0.24) 100%)',
    },
  },
];

export function isCustomWallpaper(chatWallpaper?: string): boolean {
  return Boolean(chatWallpaper && chatWallpaper.startsWith('/api/media/'));
}

export function resolveWallpaperStyle(chatWallpaper?: string): CSSProperties {
  const value = (chatWallpaper || 'constellation').trim();
  if (value.startsWith('/api/media/')) {
    return {
      backgroundImage: `linear-gradient(180deg, rgba(0, 0, 0, 0.28), rgba(0, 0, 0, 0.42)), url(${value})`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
      backgroundRepeat: 'no-repeat',
    };
  }
  const preset = WALLPAPER_PRESETS.find((p) => p.id === value) || WALLPAPER_PRESETS[0];
  return preset.style;
}
