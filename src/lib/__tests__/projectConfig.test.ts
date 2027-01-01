import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import type {
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  ProjectConfigFile,
  ToneConfig,
} from '../../types';
import {
  mergeImportedFilament,
  parseProjectConfig,
  validateProjectConfig,
} from '../projectConfig';
import { StatusAlert } from '../../components/StatusAlert';
import { ErrorFallbackCard } from '../../components/ErrorBoundary';

function makeValidLayout(): LayoutConfig {
  return {
    panelCount: 3,
    panelWidthMm: 80,
    panelHeightMm: 240,
    gapMm: 10,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 0,
    connectorStyle: 'tab-hook',
    connectorClearanceMm: 0.1,
    connectorDrawMm: 0.15,
    connectorPocketDepthMm: 2.2,
    connectorProudMm: 0.6,
    connectorRibHeightMm: 2.8,
    connectorElephantFootMm: 0.15,
    seamContentAware: true,
    seamSearchWindowMm: 10,
    seamShiplap: true,
    seamDarkEdgeEnabled: true,
    seamDarkEdgeWidthMm: 0.45,
    seamDarkEdgeThreshold: 0.35,
    mappingMode: 'wall',
    imageScale: 1,
    imagePanX: 0,
    imagePanY: 0,
  };
}

function makeValidPanels(): PanelConfig[] {
  return [
    { id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: null },
    {
      id: 2,
      yOffsetMm: 25,
      heightMmOverride: 220,
      cropBox: { x: 0.1, y: 0.1, w: 0.3, h: 0.8 },
    },
  ];
}

function makeValidFilament(overrides: Partial<FilamentConfig> = {}): FilamentConfig {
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
    measuredGrayOnBlackSteps: [],
    resolutionMm: 0.4,
    curveSmoothing: 2,
    dithering: 'none',
    profileName: 'Standard White PLA',
    ...overrides,
  };
}

function makeValidTone(): ToneConfig {
  return {
    brightness: 0,
    contrast: 10,
    gamma: 1.0,
    blackCrush: 0,
    whiteClip: 0,
    smoothing: 0,
    invert: false,
  };
}

function makeValidConfig(): ProjectConfigFile {
  return {
    version: 1,
    savedAt: '2027-01-01T00:00:00.000Z',
    imageDataUrl: null,
    layout: makeValidLayout(),
    panels: makeValidPanels(),
    filament: makeValidFilament(),
    tone: makeValidTone(),
  };
}

describe('parseProjectConfig and validateProjectConfig', () => {
  it('parses a valid project config and fills optional defaults', () => {
    const cfg = makeValidConfig();
    delete cfg.layout.connectorDrawMm;
    delete cfg.layout.seamShiplap;
    const raw = JSON.stringify(cfg);

    const parsed = parseProjectConfig(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.panels).toHaveLength(2);
    expect(parsed.layout.connectorDrawMm).toBe(0.15);
    expect(parsed.layout.seamShiplap).toBe(true);
    expect(parsed.filament.profileName).toBe('Standard White PLA');
  });

  it('rejects invalid JSON syntax', () => {
    expect(() => parseProjectConfig('{not json')).toThrow(/Invalid JSON file/i);
  });

  it('rejects non-object root and missing sections', () => {
    expect(() => parseProjectConfig('[]')).toThrow(/Invalid project config format/i);
    expect(() => parseProjectConfig(JSON.stringify({ layout: {} }))).toThrow(
      /missing required sections/i
    );
  });

  it('rejects NaN and Infinity in nested numeric fields', () => {
    const withNaN = makeValidConfig();
    withNaN.layout.panelWidthMm = Number.NaN;
    expect(() => validateProjectConfig(withNaN)).toThrow(/layout settings.*panel width/i);
    // When serialized via JSON.stringify, NaN becomes null — parseProjectConfig must also reject it
    expect(() => parseProjectConfig(JSON.stringify(withNaN))).toThrow(
      /layout settings.*panel width/i
    );

    const withInfinity = makeValidConfig();
    withInfinity.tone.gamma = Number.POSITIVE_INFINITY;
    expect(() => validateProjectConfig(withInfinity)).toThrow(/tone settings.*gamma/i);

    const withStringNaN = makeValidConfig() as unknown as Record<string, unknown>;
    (withStringNaN.tone as Record<string, unknown>).brightness = 'NaN';
    expect(() => parseProjectConfig(JSON.stringify(withStringNaN))).toThrow(
      /tone settings.*brightness/i
    );
  });

  it('rejects negative and zero dimensions', () => {
    const negWidth = makeValidConfig();
    negWidth.layout.panelWidthMm = -50;
    expect(() => parseProjectConfig(JSON.stringify(negWidth))).toThrow(
      /layout settings.*panel width.*greater than zero/i
    );

    const zeroPlate = makeValidConfig();
    zeroPlate.layout.plateHeightMm = 0;
    expect(() => parseProjectConfig(JSON.stringify(zeroPlate))).toThrow(
      /layout settings.*build plate height.*greater than zero/i
    );

    const negLayer = makeValidConfig();
    negLayer.filament.layerHeightMm = -0.08;
    expect(() => parseProjectConfig(JSON.stringify(negLayer))).toThrow(
      /filament settings.*layer height.*greater than zero/i
    );

    const zeroGamma = makeValidConfig();
    zeroGamma.tone.gamma = 0;
    expect(() => parseProjectConfig(JSON.stringify(zeroGamma))).toThrow(
      /tone settings.*gamma.*greater than zero/i
    );
  });

  it('rejects malformed panels items and invalid cropBox shapes', () => {
    const emptyPanels = makeValidConfig();
    emptyPanels.panels = [];
    expect(() => parseProjectConfig(JSON.stringify(emptyPanels))).toThrow(
      /at least one panel/i
    );

    const nonObjectPanel = makeValidConfig() as unknown as { panels: unknown[] };
    nonObjectPanel.panels = ['bad-panel'];
    expect(() => parseProjectConfig(JSON.stringify(nonObjectPanel))).toThrow(
      /panel 1.*must be an object/i
    );

    const negOverride = makeValidConfig();
    negOverride.panels[0].heightMmOverride = -10;
    expect(() => parseProjectConfig(JSON.stringify(negOverride))).toThrow(
      /panel 1.*height override.*greater than zero/i
    );

    const badCropBox = makeValidConfig();
    badCropBox.panels[1].cropBox = { x: 0.1, y: 0.1, w: 0, h: 0.5 };
    expect(() => parseProjectConfig(JSON.stringify(badCropBox))).toThrow(
      /panel 2.*crop box width.*greater than zero/i
    );
  });

  it('rejects invalid enum values across layout and filament sections', () => {
    const badMapping = makeValidConfig();
    (badMapping.layout as unknown as Record<string, unknown>).mappingMode = 'grid';
    expect(() => parseProjectConfig(JSON.stringify(badMapping))).toThrow(
      /layout settings.*mapping mode/i
    );

    const badConnector = makeValidConfig();
    (badConnector.layout as unknown as Record<string, unknown>).connectorStyle = 'magnetic';
    expect(() => parseProjectConfig(JSON.stringify(badConnector))).toThrow(
      /layout settings.*connector style/i
    );

    const badOrientation = makeValidConfig();
    (badOrientation.filament as unknown as Record<string, unknown>).orientation = 'sideways';
    expect(() => parseProjectConfig(JSON.stringify(badOrientation))).toThrow(
      /filament settings.*print orientation/i
    );

    const badCalibration = makeValidConfig();
    (badCalibration.filament as unknown as Record<string, unknown>).calibrationMode = 'auto';
    expect(() => parseProjectConfig(JSON.stringify(badCalibration))).toThrow(
      /filament settings.*calibration mode/i
    );

    const badDithering = makeValidConfig();
    (badDithering.filament as unknown as Record<string, unknown>).dithering = 'floyd';
    expect(() => parseProjectConfig(JSON.stringify(badDithering))).toThrow(
      /filament settings.*dithering mode/i
    );

    const badRamp = makeValidConfig();
    (badRamp.filament as unknown as Record<string, unknown>).activeRamps = ['red-on-blue'];
    expect(() => parseProjectConfig(JSON.stringify(badRamp))).toThrow(
      /filament settings.*active ramp pair/i
    );
  });
});

describe('mergeImportedFilament', () => {
  it('deterministically preserves the active measured palette when imported config lacks calibration', () => {
    const activeMeasured = makeValidFilament({
      calibrationMode: 'measured',
      profileName: 'Bambu Matte White Calibrated',
      measuredSteps: [0.05, 0.25, 0.5, 0.75, 0.95],
      useGrayFilament: true,
      activeRamps: ['white-on-black', 'white-on-gray'],
      layerHeightMm: 0.06,
      whiteLayers: 12,
    });
    const importedTd = makeValidFilament({
      calibrationMode: 'td',
      profileName: 'Standard White PLA',
      measuredSteps: [],
      baseLayers: 8,
    });

    const { nextFilament, keptPaletteName } = mergeImportedFilament(activeMeasured, importedTd);
    expect(keptPaletteName).toBe('Bambu Matte White Calibrated');
    expect(nextFilament.calibrationMode).toBe('measured');
    expect(nextFilament.profileName).toBe('Bambu Matte White Calibrated');
    expect(nextFilament.measuredSteps).toEqual([0.05, 0.25, 0.5, 0.75, 0.95]);
    expect(nextFilament.baseLayers).toBe(8);
  });

  it('uses the imported calibration when the imported config includes measured steps', () => {
    const activeMeasured = makeValidFilament({
      calibrationMode: 'measured',
      profileName: 'Old Palette',
      measuredSteps: [0.1, 0.9],
    });
    const importedMeasured = makeValidFilament({
      calibrationMode: 'measured',
      profileName: 'Imported Palette',
      measuredSteps: [0.05, 0.45, 0.92],
      activeRamps: ['white-on-black', 'white-on-gray'],
    });

    const { nextFilament, keptPaletteName } = mergeImportedFilament(
      activeMeasured,
      importedMeasured
    );
    expect(keptPaletteName).toBeNull();
    expect(nextFilament.profileName).toBe('Imported Palette');
    expect(nextFilament.useGrayFilament).toBe(true);
  });
});

describe('StatusAlert and ErrorFallbackCard accessibility semantics', () => {
  it('renders error notices with role="alert", aria-live="assertive", error styling, and Retry/Dismiss buttons', () => {
    const html = renderToStaticMarkup(
      React.createElement(StatusAlert, {
        status: {
          severity: 'error',
          message: 'Swatch export failed: disk full',
          onRetry: () => {},
        },
        onDismiss: () => {},
      })
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).toContain('status-error');
    expect(html).not.toContain('status-ok');
    expect(html).toContain('Retry');
    expect(html).toContain('Dismiss alert');
  });

  it('renders success and info notices with role="status" and aria-live="polite"', () => {
    const successHtml = renderToStaticMarkup(
      React.createElement(StatusAlert, {
        status: { severity: 'success', message: 'Saved project config (.json)' },
      })
    );
    expect(successHtml).toContain('role="status"');
    expect(successHtml).toContain('aria-live="polite"');
    expect(successHtml).toContain('status-ok');

    const infoHtml = renderToStaticMarkup(
      React.createElement(StatusAlert, {
        status: { severity: 'info', message: 'Building multi-plate .3MF...' },
      })
    );
    expect(infoHtml).toContain('role="status"');
    expect(infoHtml).toContain('aria-live="polite"');
    expect(infoHtml).toContain('status-info');
  });

  it('renders ErrorFallbackCard with role="alert" and recovery actions', () => {
    const html = renderToStaticMarkup(
      React.createElement(ErrorFallbackCard, {
        variant: 'view',
        title: '3D preview encountered an error',
        description: 'Your artwork is safe.',
        primaryLabel: 'Return to Wall View',
        onPrimary: () => {},
        secondaryLabel: 'Retry',
        onSecondary: () => {},
      })
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('Return to Wall View');
    expect(html).toContain('Retry');
  });
});
