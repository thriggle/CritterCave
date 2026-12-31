export interface HslColor {
  h: number; // 0..360
  s: number; // 0..1
  l: number; // 0..1
}

export interface SpriteRecolorProfile {
  sourceHue: number;      // Center hue of the sprite's native scale color (0..360)
  sourceLum: number;      // Typical midtone lightness of the sprite's native scales (0..1)
  hueFullRadius: number;  // Degrees from sourceHue receiving weight = 1
  hueFadeRadius: number;  // Degrees from sourceHue where weight fades to 0
  satMin: number;         // Below this saturation weight = 0 (protects gray stone/steel/whites)
  satFull: number;        // Above this saturation sat weight = 1
  lumMin: number;         // Below this lightness weight = 0 (protects dark ink outlines)
  lumLowFull: number;     // Above this lightness dark-protection weight = 1
  lumHighFull: number;    // Below this lightness highlight-protection weight = 1
  lumMax: number;         // Above this lightness weight = 0 (protects eyes/teeth/flames/glints)
  hueSpreadKeep: number;  // Fraction of original relative hue offset kept for painterly shading
  satBlend: number;       // Blend toward target saturation (0..1)
  lumBlend: number;       // Gentle blend toward scaled lightness (0..1)
  maxLumScale: number;    // Upper clamp on targetL/sourceL ratio
  minLumScale: number;    // Lower clamp on targetL/sourceL ratio
}

const BASE_SCALE_PROFILE: SpriteRecolorProfile = {
  sourceHue: 20,
  sourceLum: 0.47,
  hueFullRadius: 9,
  hueFadeRadius: 19,
  satMin: 0.31,
  satFull: 0.48,
  lumMin: 0.13,
  lumLowFull: 0.23,
  lumHighFull: 0.72,
  lumMax: 0.86,
  hueSpreadKeep: 0.35,
  satBlend: 0.85,
  lumBlend: 0.45,
  minLumScale: 0.68,
  maxLumScale: 1.32
};

const EMBER_SCALE_PROFILE: SpriteRecolorProfile = {
  sourceHue: 13,
  sourceLum: 0.44,
  hueFullRadius: 10,
  hueFadeRadius: 21,
  satMin: 0.38,
  satFull: 0.56,
  lumMin: 0.14,
  lumLowFull: 0.22,
  lumHighFull: 0.58,
  lumMax: 0.72,
  hueSpreadKeep: 0.35,
  satBlend: 0.7,
  lumBlend: 0.4,
  minLumScale: 0.7,
  maxLumScale: 1.28
};

const SHADOW_SCALE_PROFILE: SpriteRecolorProfile = {
  sourceHue: 246,
  sourceLum: 0.22,
  hueFullRadius: 26,
  hueFadeRadius: 44,
  satMin: 0.08,
  satFull: 0.18,
  lumMin: 0.08,
  lumLowFull: 0.14,
  lumHighFull: 0.34,
  lumMax: 0.5,
  hueSpreadKeep: 0.35,
  satBlend: 0.78,
  lumBlend: 0.38,
  minLumScale: 0.78,
  maxLumScale: 1.48
};

const BURROWER_SCALE_PROFILE: SpriteRecolorProfile = {
  sourceHue: 23,
  sourceLum: 0.32,
  hueFullRadius: 12,
  hueFadeRadius: 24,
  satMin: 0.18,
  satFull: 0.34,
  lumMin: 0.12,
  lumLowFull: 0.2,
  lumHighFull: 0.68,
  lumMax: 0.82,
  hueSpreadKeep: 0.35,
  satBlend: 0.74,
  lumBlend: 0.45,
  minLumScale: 0.7,
  maxLumScale: 1.42
};

const DRAGON_SCALE_PROFILE: SpriteRecolorProfile = {
  sourceHue: 15,
  sourceLum: 0.48,
  hueFullRadius: 10,
  hueFadeRadius: 20,
  satMin: 0.34,
  satFull: 0.52,
  lumMin: 0.14,
  lumLowFull: 0.24,
  lumHighFull: 0.58,
  lumMax: 0.72,
  hueSpreadKeep: 0.35,
  satBlend: 0.72,
  lumBlend: 0.38,
  minLumScale: 0.72,
  maxLumScale: 1.28
};

const GILDED_SCALE_PROFILE: SpriteRecolorProfile = {
  sourceHue: 42,
  sourceLum: 0.54,
  hueFullRadius: 14,
  hueFadeRadius: 26,
  satMin: 0.3,
  satFull: 0.5,
  lumMin: 0.14,
  lumLowFull: 0.24,
  lumHighFull: 0.76,
  lumMax: 0.9,
  hueSpreadKeep: 0.35,
  satBlend: 0.72,
  lumBlend: 0.4,
  minLumScale: 0.72,
  maxLumScale: 1.28
};

export function getSpriteRecolorProfile(spritePath: string): SpriteRecolorProfile {
  const lower = spritePath.toLowerCase();
  if (lower.includes('critter_ember')) return EMBER_SCALE_PROFILE;
  if (lower.includes('critter_shadow')) return SHADOW_SCALE_PROFILE;
  if (lower.includes('critter_burrower')) return BURROWER_SCALE_PROFILE;
  if (lower.includes('critter_dragon')) return DRAGON_SCALE_PROFILE;
  if (lower.includes('critter_gilded')) return GILDED_SCALE_PROFILE;
  return BASE_SCALE_PROFILE;
}

export function normalizeHexColor(color: string | null | undefined): string | null {
  if (!color) return null;
  const trimmed = color.trim();
  const match = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!match) return null;
  const raw = match[1].toLowerCase();
  if (raw.length === 3) {
    return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`;
  }
  return `#${raw}`;
}

export function rgbToHsl(rByte: number, gByte: number, bByte: number): HslColor {
  const r = rByte / 255;
  const g = gByte / 255;
  const b = bByte / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) * 0.5;

  if (d === 0) {
    return { h: 0, s: 0, l };
  }

  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  } else if (max === g) {
    h = ((b - r) / d + 2) * 60;
  } else {
    h = ((r - g) / d + 4) * 60;
  }

  return { h, s, l };
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));

  if (sat === 0) {
    const v = Math.round(lig * 255);
    return [v, v, v];
  }

  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const hk = hue / 360;

  const channel = (t: number): number => {
    let tc = t;
    if (tc < 0) tc += 1;
    if (tc > 1) tc -= 1;
    if (tc < 1 / 6) return p + (q - p) * 6 * tc;
    if (tc < 1 / 2) return q;
    if (tc < 2 / 3) return p + (q - p) * (2 / 3 - tc) * 6;
    return p;
  };

  return [
    Math.round(channel(hk + 1 / 3) * 255),
    Math.round(channel(hk) * 255),
    Math.round(channel(hk - 1 / 3) * 255)
  ];
}

export function hexToHsl(hex: string): HslColor | null {
  const norm = normalizeHexColor(hex);
  if (!norm) return null;
  const r = parseInt(norm.slice(1, 3), 16);
  const g = parseInt(norm.slice(3, 5), 16);
  const b = parseInt(norm.slice(5, 7), 16);
  return rgbToHsl(r, g, b);
}

function signedHueDelta(a: number, b: number): number {
  let d = ((a - b + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

function smoothStep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function computeScaleMaskWeight(hsl: HslColor, profile: SpriteRecolorProfile): number {
  const hDist = Math.abs(signedHueDelta(hsl.h, profile.sourceHue));
  if (hDist >= profile.hueFadeRadius) return 0;
  if (hsl.s <= profile.satMin || hsl.l <= profile.lumMin || hsl.l >= profile.lumMax) return 0;

  const hWeight = 1 - smoothStep(profile.hueFullRadius, profile.hueFadeRadius, hDist);
  const sWeight = smoothStep(profile.satMin, profile.satFull, hsl.s);
  const lLowWeight = smoothStep(profile.lumMin, profile.lumLowFull, hsl.l);
  const lHighWeight = 1 - smoothStep(profile.lumHighFull, profile.lumMax, hsl.l);

  return hWeight * sWeight * lLowWeight * lHighWeight;
}

export function recolorSpritePixels(
  rgba: Uint8ClampedArray,
  targetHex: string,
  spritePath: string
): boolean {
  const target = hexToHsl(targetHex);
  if (!target) return false;

  const profile = getSpriteRecolorProfile(spritePath);
  const rawLumScale = profile.sourceLum > 0.01 ? target.l / profile.sourceLum : 1;
  const lumScale = Math.max(profile.minLumScale, Math.min(profile.maxLumScale, rawLumScale));

  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 8) continue;

    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const hsl = rgbToHsl(r, g, b);
    const weight = computeScaleMaskWeight(hsl, profile);
    if (weight <= 0.004) continue;

    const hOffset = signedHueDelta(hsl.h, profile.sourceHue) * profile.hueSpreadKeep;
    const newHue = (target.h + hOffset + 360) % 360;
    const newSat = Math.max(
      0,
      Math.min(1, hsl.s * (1 - profile.satBlend) + target.s * profile.satBlend)
    );
    const scaledLum = Math.max(0.06, Math.min(0.94, hsl.l * lumScale));
    const newLum = hsl.l * (1 - profile.lumBlend) + scaledLum * profile.lumBlend;

    const [nr, ng, nb] = hslToRgb(newHue, newSat, newLum);
    rgba[i] = Math.round(r + (nr - r) * weight);
    rgba[i + 1] = Math.round(g + (ng - g) * weight);
    rgba[i + 2] = Math.round(b + (nb - b) * weight);
  }

  return true;
}

const recoloredSpriteCache = new Map<string, HTMLCanvasElement>();

export function getRecoloredSprite(
  spriteImg: HTMLImageElement,
  spritePath: string,
  scaleColor: string | null | undefined
): HTMLImageElement | HTMLCanvasElement {
  const normHex = normalizeHexColor(scaleColor);
  if (!normHex || typeof document === 'undefined') return spriteImg;

  const key = `${spritePath}|${normHex}`;
  const cached = recoloredSpriteCache.get(key);
  if (cached) return cached;

  const w = spriteImg.naturalWidth;
  const h = spriteImg.naturalHeight;
  if (w <= 0 || h <= 0) return spriteImg;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return spriteImg;

  try {
    ctx.drawImage(spriteImg, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    if (!recolorSpritePixels(imgData.data, normHex, spritePath)) {
      return spriteImg;
    }
    ctx.putImageData(imgData, 0, 0);
    recoloredSpriteCache.set(key, canvas);
    return canvas;
  } catch {
    return spriteImg;
  }
}
