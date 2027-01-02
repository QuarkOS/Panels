import { afterEach, describe, expect, it } from 'vitest';
import type { CalibrationProfile, FilamentConfig } from '../../types';
import {
  buildPaletteJson,
  clearCalibrationProfile,
  getActiveRampKeys,
  loadCalibrationProfile,
  loadSavedPalettes,
  paletteUsesGray,
  parsePaletteJson,
  saveCalibrationProfile,
  setGrayFilamentEnabled,
  toggleActiveRampKey,
  upsertSavedPalette,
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
