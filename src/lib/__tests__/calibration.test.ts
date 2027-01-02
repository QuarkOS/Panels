import { afterEach, describe, expect, it } from 'vitest';
import type { CalibrationProfile, FilamentConfig, RampPairKey } from '../../types';
import {
  ALL_RAMP_PAIR_KEYS,
  buildDualBackingPalette,
  buildPaletteJson,
  clearCalibrationProfile,
  computeTheoreticalPairCurve,
  getActiveRampKeys,
  getRampCurve,
  isDescendingRampPair,
  loadCalibrationProfile,
  loadSavedPalettes,
  luminanceToPaletteEntry,
  normalizeCurveMonotonic,
  paletteUsesGray,
  parsePaletteJson,
  parseRampPairKey,
  resampleCurve,
  samplePhotoAlongLine,
  samplePhotoWithA4Reference,
  saveCalibrationProfile,
  setGrayFilamentEnabled,
  toggleActiveRampKey,
  upsertSavedPalette,
} from '../calibration';
import { buildCalibrationSwatchParts, generateMultiMaterial3mfBlob } from '../mesh3mf';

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

function installMockLocalStorage() {
  const data = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, String(value));
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return data;
}

function makeSampleProfile(name = 'Test Palette'): CalibrationProfile {
  return {
    name,
    layerHeightMm: 0.08,
    initialLayerHeightMm: 0.08,
    whiteLayers: 10,
    whiteTDMm: 4.5,
    measuredSteps: [0.05, 0.2, 0.45, 0.75, 0.95],
    calibrationMode: 'measured',
    updatedAt: 1700000000000,
  };
}

describe('calibration storage & palette JSON backward compatibility', () => {
  const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('reads and migrates a calibration profile from the legacy panelforge localStorage key', () => {
    const store = installMockLocalStorage();
    const profile = makeSampleProfile('Legacy Profile');
    store.set('panelforge_calibration_profile_v1', JSON.stringify(profile));

    const loaded = loadCalibrationProfile();
    expect(loaded).not.toBeNull();
    expect(loaded!.name).toBe('Legacy Profile');
    expect(store.has('panel_calibration_profile_v1')).toBe(true);
    expect(store.has('panelforge_calibration_profile_v1')).toBe(false);
  });

  it('saves to the new panel key and clears both new and legacy keys', () => {
    const store = installMockLocalStorage();
    const profile = makeSampleProfile('Current Profile');
    store.set('panelforge_calibration_profile_v1', JSON.stringify(makeSampleProfile('Stale')));

    saveCalibrationProfile(profile);
    expect(store.has('panel_calibration_profile_v1')).toBe(true);
    expect(store.has('panelforge_calibration_profile_v1')).toBe(false);

    store.set('panelforge_calibration_profile_v1', JSON.stringify(profile));
    clearCalibrationProfile();
    expect(store.has('panel_calibration_profile_v1')).toBe(false);
    expect(store.has('panelforge_calibration_profile_v1')).toBe(false);
  });

  it('reads and migrates saved palettes from the legacy panelforge localStorage key', () => {
    const store = installMockLocalStorage();
    const palettes = [makeSampleProfile('Legacy Palette A'), makeSampleProfile('Legacy Palette B')];
    store.set('panelforge_saved_palettes_v1', JSON.stringify(palettes));

    const loaded = loadSavedPalettes();
    expect(loaded.map((p) => p.name)).toEqual(['Legacy Palette A', 'Legacy Palette B']);
    expect(store.has('panel_saved_palettes_v1')).toBe(true);
    expect(store.has('panelforge_saved_palettes_v1')).toBe(false);

    const updated = upsertSavedPalette(makeSampleProfile('New Palette C'));
    expect(updated[0].name).toBe('New Palette C');
    expect(store.has('panel_saved_palettes_v1')).toBe(true);
  });

  it('exports kind "panel-palette" and imports both "panel-palette" and legacy "panelforge-palette"', () => {
    const profile = makeSampleProfile('Exported Palette');
    const json = buildPaletteJson(profile);
    const parsedEnvelope = JSON.parse(json) as { version: number; kind: string; profile: CalibrationProfile };
    expect(parsedEnvelope.kind).toBe('panel-palette');

    const roundTripped = parsePaletteJson(json);
    expect(roundTripped.name).toBe('Exported Palette');
    expect(roundTripped.measuredSteps).toEqual(profile.measuredSteps);

    const legacyJson = JSON.stringify({
      version: 1,
      kind: 'panelforge-palette',
      profile: makeSampleProfile('Legacy Exported Palette'),
    });
    const legacyParsed = parsePaletteJson(legacyJson);
    expect(legacyParsed.name).toBe('Legacy Exported Palette');
    expect(legacyParsed.measuredSteps).toEqual(profile.measuredSteps);
  });
});

function makeSyntheticSwatchPhoto(
  width: number,
  height: number,
  stepValues: number[]
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  // Fill entire frame with bright white A4 paper (240/255)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 240;
    data[i + 1] = 240;
    data[i + 2] = 240;
    data[i + 3] = 255;
  }
  // Draw horizontal swatch strip in the vertical middle band (y in 42%..58%)
  const y0 = Math.round(height * 0.42);
  const y1 = Math.round(height * 0.58);
  const x0 = Math.round(width * 0.1);
  const x1 = Math.round(width * 0.9);
  const stripW = x1 - x0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const t = (x - x0) / Math.max(1, stripW);
      const stepIdx = Math.min(stepValues.length - 1, Math.floor(t * stepValues.length));
      const v = Math.round(Math.max(0, Math.min(1, stepValues[stepIdx])) * 240);
      const idx = (y * width + x) * 4;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data, colorSpace: 'srgb' } as ImageData;
}

describe('full 6-pair ramp calibration & 3MF swatch pipeline', () => {
  it('exposes all 6 canonical ramp pairs with accurate ascending/descending polarity', () => {
    expect(ALL_RAMP_PAIR_KEYS).toEqual([
      'white-on-gray',
      'gray-on-black',
      'white-on-black',
      'gray-on-white',
      'black-on-white',
      'black-on-gray',
    ]);

    const filament = makeFilament({ whiteLayers: 6 });
    for (const key of ALL_RAMP_PAIR_KEYS) {
      const { foreground, background } = parseRampPairKey(key);
      const curve = computeTheoreticalPairCurve(filament, foreground, background);
      expect(curve).toHaveLength(7);
      if (isDescendingRampPair(key)) {
        expect(curve[0]).toBeGreaterThan(curve[curve.length - 1]);
      } else {
        expect(curve[curve.length - 1]).toBeGreaterThan(curve[0]);
      }
    }
  });

  it('preserves descending curves through normalizeCurveMonotonic, resampleCurve, and getRampCurve', () => {
    const rawDesc = [0.95, 0.78, 0.81, 0.52, 0.31, 0.16];
    const normDesc = normalizeCurveMonotonic(rawDesc, 'descending');
    expect(normDesc).toEqual([0.95, 0.78, 0.78, 0.52, 0.31, 0.16]);

    const resampled = resampleCurve(normDesc, 11, 'descending');
    expect(resampled).toHaveLength(11);
    expect(resampled[0]).toBeCloseTo(0.95, 4);
    expect(resampled[10]).toBeCloseTo(0.16, 4);
    for (let i = 1; i < resampled.length; i++) {
      expect(resampled[i]).toBeLessThanOrEqual(resampled[i - 1] + 1e-6);
    }

    const filament = makeFilament({
      whiteLayers: 8,
      calibratedRamps: {
        'black-on-white': [0.96, 0.65, 0.38, 0.18],
      },
    });
    const resolved = getRampCurve(filament, 'black-on-white');
    expect(resolved).toHaveLength(9);
    expect(resolved[0]).toBeGreaterThan(resolved[8]);
  });

  it('samples descending swatch photos accurately with and without White A4 reference', () => {
    const steps = [0.95, 0.76, 0.58, 0.4, 0.25, 0.12];
    const photo = makeSyntheticSwatchPhoto(240, 120, steps);

    const a4 = samplePhotoWithA4Reference(photo, 34, 60, 206, 60, steps.length, 0.18, 'descending');
    expect(a4.curve).toHaveLength(steps.length);
    expect(a4.curve[0]).toBeGreaterThan(0.8);
    expect(a4.curve[steps.length - 1]).toBeLessThan(0.25);
    expect(a4.maxReflectancePct).toBeGreaterThan(75);
    for (let i = 1; i < a4.curve.length; i++) {
      expect(a4.curve[i]).toBeLessThanOrEqual(a4.curve[i - 1] + 1e-6);
    }

    const direct = samplePhotoAlongLine(photo, 34, 60, 206, 60, steps.length, 'descending');
    expect(direct).toHaveLength(steps.length);
    expect(direct[0]).toBeGreaterThan(0.9);
    expect(direct[steps.length - 1]).toBeLessThan(0.1);
    for (let i = 1; i < direct.length; i++) {
      expect(direct[i]).toBeLessThanOrEqual(direct[i - 1] + 1e-6);
    }
  });

  it('merges all 6 active ramp pairs into a sorted dual-backing palette and maps luminance cleanly', () => {
    const filament = makeFilament({
      whiteLayers: 6,
      useGrayFilament: true,
      activeRamps: [...ALL_RAMP_PAIR_KEYS],
    });
    const palette = buildDualBackingPalette(filament);
    const presentPairs = new Set<RampPairKey>(palette.map((e) => e.pairKey));
    for (const key of ALL_RAMP_PAIR_KEYS) {
      expect(presentPairs.has(key)).toBe(true);
    }
    for (let i = 1; i < palette.length; i++) {
      expect(palette[i].brightness).toBeGreaterThanOrEqual(palette[i - 1].brightness - 1e-6);
    }

    const darkEntry = luminanceToPaletteEntry(0, palette);
    const midEntry = luminanceToPaletteEntry(0.5, palette);
    const lightEntry = luminanceToPaletteEntry(1, palette);
    expect(darkEntry.brightness).toBeLessThanOrEqual(midEntry.brightness);
    expect(midEntry.brightness).toBeLessThanOrEqual(lightEntry.brightness);
  });

  it('builds valid multi-material calibration swatches and 3MF blobs for all 6 ramp pairs', async () => {
    const filament = makeFilament({ whiteLayers: 4, baseLayers: 4, useGrayFilament: true });
    const expectedExtruder = { black: 1, white: 2, gray: 3 } as const;

    for (const key of ALL_RAMP_PAIR_KEYS) {
      const { foreground, background } = parseRampPairKey(key);
      const { parts, widthMm, heightMm, stepCount } = buildCalibrationSwatchParts(filament, {
        foreground,
        background,
      });
      expect(stepCount).toBe(5);
      expect(parts).toHaveLength(2);
      expect(parts[0].extruder).toBe(expectedExtruder[background]);
      expect(parts[1].extruder).toBe(expectedExtruder[foreground]);
      expect(parts[0].mesh.triangles.length).toBeGreaterThan(0);
      expect(parts[1].mesh.triangles.length).toBeGreaterThan(0);

      const blob = await generateMultiMaterial3mfBlob(
        [{ name: `swatch_${key}`, parts, plateIndex: 1, widthMm, heightMm }],
        {
          title: `Swatch ${key}`,
          orientation: filament.orientation,
          layerHeightMm: filament.layerHeightMm,
          baseLayers: filament.baseLayers,
          whiteLayers: filament.whiteLayers,
          useGrayFilament: key.includes('gray'),
          grayLayers: 0,
          profileName: key,
        }
      );
      expect(blob.size).toBeGreaterThan(500);
    }
  });
});

