import { describe, expect, it } from 'vitest';
import type { FilamentConfig } from '../../types';
import {
  getActiveRampKeys,
  paletteUsesGray,
  setGrayFilamentEnabled,
  toggleActiveRampKey,
} from '../calibration';

function makeFilament(overrides: Partial<FilamentConfig> = {}): FilamentConfig {
  return {
    orientation: 'face-down',
    layerHeightMm: 0.08,
    initialLayerHeightMm: 0.08,
    variableLayerHeights: false,
    earlyLayerHeightMm: 0.06,
    backingLayerHeightMm: 0.2,
    baseLayers: 6,
    whiteLayers: 10,
    whiteTDMm: 4.5,
    useGrayFilament: false,
    grayLayers: 3,
    grayTDMm: 2.5,
    calibrationMode: 'td',
    measuredSteps: [],
    measuredGraySteps: [],
    resolutionMm: 0.4,
    curveSmoothing: 2,
    dithering: 'none',
    profileName: 'Standard White PLA',
    ...overrides,
  };
}

describe('mid-gray and activeRamps synchronization', () => {
  it('enables gray filament by adding white-on-gray and setting useGrayFilament=true', () => {
    const base = makeFilament({ activeRamps: ['white-on-black'], useGrayFilament: false });
    const next = { ...base, ...setGrayFilamentEnabled(base, true) };

    expect(next.activeRamps).toEqual(['white-on-black', 'white-on-gray']);
    expect(next.useGrayFilament).toBe(true);
    expect(getActiveRampKeys(next)).toEqual(['white-on-black', 'white-on-gray']);
    expect(paletteUsesGray(next)).toBe(true);
  });

  it('disables gray filament even when activeRamps was populated with multiple gray ramps', () => {
    const base = makeFilament({
      activeRamps: ['white-on-black', 'white-on-gray', 'gray-on-black'],
      useGrayFilament: true,
    });
    const next = { ...base, ...setGrayFilamentEnabled(base, false) };

    expect(next.activeRamps).toEqual(['white-on-black']);
    expect(next.useGrayFilament).toBe(false);
    expect(getActiveRampKeys(next)).toEqual(['white-on-black']);
    expect(paletteUsesGray(next)).toBe(false);
  });

  it('falls back to white-on-black when disabling gray if only gray ramps were active', () => {
    const base = makeFilament({
      activeRamps: ['white-on-gray'],
      useGrayFilament: true,
    });
    const next = { ...base, ...setGrayFilamentEnabled(base, false) };

    expect(next.activeRamps).toEqual(['white-on-black']);
    expect(next.useGrayFilament).toBe(false);
    expect(paletteUsesGray(next)).toBe(false);
  });

  it('keeps useGrayFilament and activeRamps synchronized when toggling individual palette chips', () => {
    const base = makeFilament();
    const withGray = { ...base, ...toggleActiveRampKey(base, 'gray-on-black') };
    expect(withGray.activeRamps).toEqual(['white-on-black', 'gray-on-black']);
    expect(withGray.useGrayFilament).toBe(true);
    expect(paletteUsesGray(withGray)).toBe(true);

    const withoutGray = { ...withGray, ...toggleActiveRampKey(withGray, 'gray-on-black') };
    expect(withoutGray.activeRamps).toEqual(['white-on-black']);
    expect(withoutGray.useGrayFilament).toBe(false);
    expect(paletteUsesGray(withoutGray)).toBe(false);

    // Cannot disable the last remaining active ramp
    const stillOne = { ...withoutGray, ...toggleActiveRampKey(withoutGray, 'white-on-black') };
    expect(stillOne.activeRamps).toEqual(['white-on-black']);
    expect(stillOne.useGrayFilament).toBe(false);
  });

  it('derives paletteUsesGray consistently from getActiveRampKeys when activeRamps is explicit', () => {
    const stale = makeFilament({
      activeRamps: ['white-on-black'],
      useGrayFilament: true,
    });
    expect(getActiveRampKeys(stale)).toEqual(['white-on-black']);
    expect(paletteUsesGray(stale)).toBe(false);

    const legacy = makeFilament({
      activeRamps: undefined,
      useGrayFilament: true,
    });
    expect(getActiveRampKeys(legacy)).toEqual(['white-on-black', 'white-on-gray']);
    expect(paletteUsesGray(legacy)).toBe(true);
  });
});
