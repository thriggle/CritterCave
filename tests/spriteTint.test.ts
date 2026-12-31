import { describe, expect, it } from 'vitest';

import {
  computeScaleMaskWeight,
  getSpriteRecolorProfile,
  hexToHsl,
  hslToRgb,
  normalizeHexColor,
  recolorSpritePixels,
  rgbToHsl
} from '../src/render/spriteTint';

describe('Selective HSL Sprite Recolor', () => {
  it('normalizes 3-digit and 6-digit hex colors and rejects invalid strings', () => {
    expect(normalizeHexColor('#8F8')).toBe('#88ff88');
    expect(normalizeHexColor('  #89CF88 ')).toBe('#89cf88');
    expect(normalizeHexColor('')).toBeNull();
    expect(normalizeHexColor('green')).toBeNull();
    expect(normalizeHexColor('#12345')).toBeNull();
  });

  it('round-trips RGB <-> HSL cleanly across primaries and neutrals', () => {
    for (const [r, g, b] of [
      [137, 207, 136], // #89cf88
      [217, 65, 93],   // #d9415d
      [78, 168, 189],  // #4ea8bd
      [40, 40, 40],
      [245, 245, 245]
    ] as const) {
      const hsl = rgbToHsl(r, g, b);
      const [rr, gg, bb] = hslToRgb(hsl.h, hsl.s, hsl.l);
      expect(Math.abs(rr - r)).toBeLessThanOrEqual(1);
      expect(Math.abs(gg - g)).toBeLessThanOrEqual(1);
      expect(Math.abs(bb - b)).toBeLessThanOrEqual(1);
    }
  });

  it('masks terracotta base scales while leaving moss green cloak, gray stone, dark outlines, and white highlights untouched', () => {
    const profile = getSpriteRecolorProfile('./assets/sprites/critters/critter_scout.png');
    const skin = rgbToHsl(204, 114, 68);       // warm terracotta scale
    const cloak = rgbToHsl(92, 138, 62);       // leafy moss cloak
    const stone = rgbToHsl(138, 136, 132);     // neutral stone pickaxe
    const outline = rgbToHsl(30, 18, 14);      // dark ink outline
    const whiteGlint = rgbToHsl(245, 238, 228); // eye highlight

    expect(computeScaleMaskWeight(skin, profile)).toBeGreaterThan(0.8);
    expect(computeScaleMaskWeight(cloak, profile)).toBe(0);
    expect(computeScaleMaskWeight(stone, profile)).toBe(0);
    expect(computeScaleMaskWeight(outline, profile)).toBe(0);
    expect(computeScaleMaskWeight(whiteGlint, profile)).toBe(0);
  });

  it('recolors base terracotta pixels to sage green (#89cf88) while keeping cloak and outlines intact', () => {
    const pixels = new Uint8ClampedArray([
      204, 114, 68, 255,   // pixel 0: terracotta skin -> should shift toward green (G > R)
      92, 138, 62, 255,    // pixel 1: moss cloak -> unchanged
      30, 18, 14, 255,     // pixel 2: dark outline -> unchanged
      204, 114, 68, 0      // pixel 3: transparent -> unchanged
    ]);

    const changed = recolorSpritePixels(pixels, '#89cf88', './assets/sprites/critters/critter_base.png');
    expect(changed).toBe(true);

    // Skin pixel shifted to green
    expect(pixels[1]).toBeGreaterThan(pixels[0]);
    const shiftedHsl = rgbToHsl(pixels[0], pixels[1], pixels[2]);
    const targetHsl = hexToHsl('#89cf88')!;
    expect(Math.abs(shiftedHsl.h - targetHsl.h)).toBeLessThan(12);

    // Moss cloak untouched
    expect([pixels[4], pixels[5], pixels[6], pixels[7]]).toEqual([92, 138, 62, 255]);
    // Dark outline untouched
    expect([pixels[8], pixels[9], pixels[10], pixels[11]]).toEqual([30, 18, 14, 255]);
    // Transparent pixel untouched
    expect([pixels[12], pixels[13], pixels[14], pixels[15]]).toEqual([204, 114, 68, 0]);
  });

  it('uses dedicated hue profiles for shadow, ember, burrower, and dragon sprites', () => {
    const shadowProfile = getSpriteRecolorProfile('./assets/sprites/critters/critter_shadow.png');
    const shadowBody = rgbToHsl(48, 46, 66);
    const shadowEye = rgbToHsl(215, 210, 252);
    expect(computeScaleMaskWeight(shadowBody, shadowProfile)).toBeGreaterThan(0.4);
    expect(computeScaleMaskWeight(shadowEye, shadowProfile)).toBe(0);

    const dragonProfile = getSpriteRecolorProfile('./assets/sprites/critters/critter_dragon_hatchling.png');
    const dragonFlame = rgbToHsl(255, 200, 70);
    expect(computeScaleMaskWeight(dragonFlame, dragonProfile)).toBe(0);
  });
});
