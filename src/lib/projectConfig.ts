import type {
  CalibrationMode,
  ConnectorStyle,
  CropBox,
  DitheringMode,
  FilamentConfig,
  LayoutConfig,
  MappingMode,
  PanelConfig,
  PrintOrientation,
  ProjectConfigFile,
  RampPairKey,
  ToneConfig,
} from '../types';
import { renderSourceToScaledCanvas } from './workspaceStorage';

const VALID_MAPPING_MODES: readonly MappingMode[] = ['wall', 'boxes', 'panel'];
const VALID_CONNECTOR_STYLES: readonly ConnectorStyle[] = [
  'tab-hook',
  'tab-dovetail',
  'back-keys',
  'none',
];
const VALID_ORIENTATIONS: readonly PrintOrientation[] = ['face-down', 'face-up'];
const VALID_CALIBRATION_MODES: readonly CalibrationMode[] = ['td', 'measured'];
const VALID_DITHERING_MODES: readonly DitheringMode[] = ['none', 'bayer'];
const VALID_RAMP_PAIR_KEYS: readonly RampPairKey[] = [
  'white-on-black',
  'white-on-gray',
  'gray-on-black',
  'black-on-white',
  'black-on-gray',
  'gray-on-white',
];
const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_IMAGE_DATA_URL_LENGTH = 50 * 1024 * 1024;
const MAX_PANEL_COUNT = 24;
const MAX_CALIBRATION_STEPS = 256;
const MAX_PROFILE_NAME_LENGTH = 200;

function validateImageDataUrl(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error('Config embedded image data must be a valid data URL or null.');
  }
  if (value.length > MAX_IMAGE_DATA_URL_LENGTH) {
    throw new Error('Config embedded image data exceeds the maximum allowed size.');
  }
  if (!SAFE_IMAGE_DATA_URL_RE.test(value)) {
    throw new Error(
      'Config embedded image data must be a base64 PNG, JPEG, WebP, or GIF data URL.'
    );
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface NumberConstraints {
  min?: number;
  max?: number;
  positive?: boolean;
  integer?: boolean;
}

function requireFiniteNumber(
  value: unknown,
  section: string,
  label: string,
  constraints: NumberConstraints = {}
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid ${section}: ${label} must be a valid number.`);
  }
  if (constraints.integer && !Number.isInteger(value)) {
    throw new Error(`Invalid ${section}: ${label} must be a whole number.`);
  }
  if (constraints.positive && value <= 0) {
    throw new Error(`Invalid ${section}: ${label} must be greater than zero.`);
  }
  if (constraints.min !== undefined && value < constraints.min) {
    throw new Error(`Invalid ${section}: ${label} must be at least ${constraints.min}.`);
  }
  if (constraints.max !== undefined && value > constraints.max) {
    throw new Error(`Invalid ${section}: ${label} must be at most ${constraints.max}.`);
  }
  return value;
}

function optionalFiniteNumber(
  value: unknown,
  fallback: number,
  section: string,
  label: string,
  constraints: NumberConstraints = {}
): number {
  if (value === undefined) return fallback;
  return requireFiniteNumber(value, section, label, constraints);
}

function requireBoolean(value: unknown, section: string, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid ${section}: ${label} must be true or false.`);
  }
  return value;
}

function optionalBoolean(value: unknown, fallback: boolean, section: string, label: string): boolean {
  if (value === undefined) return fallback;
  return requireBoolean(value, section, label);
}

function requireEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  section: string,
  label: string
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new Error(`Invalid ${section}: ${label} must be one of ${allowed.join(', ')}.`);
  }
  return value as T;
}

function requireFiniteNumberArray(
  value: unknown,
  section: string,
  label: string,
  maxLength = MAX_CALIBRATION_STEPS
): number[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid ${section}: ${label} must be a list of numbers.`);
  }
  if (value.length > maxLength) {
    throw new Error(`Invalid ${section}: ${label} must have at most ${maxLength} entries.`);
  }
  return value.map((item, idx) => {
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      throw new Error(`Invalid ${section}: ${label} entry ${idx + 1} must be a valid number.`);
    }
    return item;
  });
}

function validateCropBox(value: unknown, panelLabel: string): CropBox | null {
  if (value === null || value === undefined) return null;
  if (!isPlainObject(value)) {
    throw new Error(`Invalid ${panelLabel}: crop box must be an object or null.`);
  }
  return {
    x: requireFiniteNumber(value.x, panelLabel, 'crop box X', { min: -10, max: 10 }),
    y: requireFiniteNumber(value.y, panelLabel, 'crop box Y', { min: -10, max: 10 }),
    w: requireFiniteNumber(value.w, panelLabel, 'crop box width', { positive: true, max: 10 }),
    h: requireFiniteNumber(value.h, panelLabel, 'crop box height', { positive: true, max: 10 }),
  };
}

function validatePanels(rawPanels: unknown): PanelConfig[] {
  if (!Array.isArray(rawPanels) || rawPanels.length === 0) {
    throw new Error('Project config must include at least one panel.');
  }
  if (rawPanels.length > MAX_PANEL_COUNT) {
    throw new Error(`Project config must include at most ${MAX_PANEL_COUNT} panels.`);
  }
  const seenIds = new Set<number>();
  return rawPanels.map((item, index) => {
    const label = `panel ${index + 1}`;
    if (!isPlainObject(item)) {
      throw new Error(`Invalid ${label}: panel entry must be an object.`);
    }
    const id = requireFiniteNumber(item.id, label, 'panel ID', {
      integer: true,
      min: 1,
      max: 10000,
    });
    if (seenIds.has(id)) {
      throw new Error(`Invalid ${label}: duplicate panel ID ${id}.`);
    }
    seenIds.add(id);
    const yOffsetMm = requireFiniteNumber(item.yOffsetMm, label, 'vertical offset', {
      min: -5000,
      max: 5000,
    });
    let heightMmOverride: number | null = null;
    if (item.heightMmOverride !== null && item.heightMmOverride !== undefined) {
      heightMmOverride = requireFiniteNumber(
        item.heightMmOverride,
        label,
        'panel height override',
        { positive: true, min: 5, max: 5000 }
      );
    }
    const cropBox = validateCropBox(item.cropBox, label);
    return {
      id,
      yOffsetMm,
      heightMmOverride,
      cropBox,
    };
  });
}

function validateLayout(raw: unknown): LayoutConfig {
  if (!isPlainObject(raw)) {
    throw new Error('Project config is missing a valid layout section.');
  }
  const section = 'layout settings';
  const connectorStyle: ConnectorStyle =
    raw.connectorStyle === undefined
      ? 'tab-hook'
      : requireEnum(raw.connectorStyle, VALID_CONNECTOR_STYLES, section, 'connector style');
  const pocketDepthMm = optionalFiniteNumber(
    raw.connectorPocketDepthMm,
    2.2,
    section,
    'connector pocket depth',
    { positive: true, max: 50 }
  );
  const proudMm = optionalFiniteNumber(
    raw.connectorProudMm,
    0.6,
    section,
    'connector proud height',
    { min: 0, max: 50 }
  );

  return {
    panelCount: requireFiniteNumber(raw.panelCount, section, 'panel count', {
      integer: true,
      min: 1,
      max: MAX_PANEL_COUNT,
    }),
    panelWidthMm: requireFiniteNumber(raw.panelWidthMm, section, 'panel width', {
      positive: true,
      min: 5,
      max: 5000,
    }),
    panelHeightMm: requireFiniteNumber(raw.panelHeightMm, section, 'panel height', {
      positive: true,
      min: 5,
      max: 5000,
    }),
    gapMm: requireFiniteNumber(raw.gapMm, section, 'panel gap', { min: 0, max: 1000 }),
    plateWidthMm: requireFiniteNumber(raw.plateWidthMm, section, 'build plate width', {
      positive: true,
      min: 20,
      max: 2000,
    }),
    plateHeightMm: requireFiniteNumber(raw.plateHeightMm, section, 'build plate height', {
      positive: true,
      min: 20,
      max: 2000,
    }),
    sectionsPerPanel: requireFiniteNumber(raw.sectionsPerPanel, section, 'sections per panel', {
      integer: true,
      min: 0,
      max: 100,
    }),
    connectorStyle,
    connectorClearanceMm: requireFiniteNumber(raw.connectorClearanceMm, section, 'connector clearance', {
      min: 0,
      max: 5,
    }),
    connectorDrawMm: optionalFiniteNumber(raw.connectorDrawMm, 0.15, section, 'connector draw', {
      min: 0,
      max: 5,
    }),
    connectorPocketDepthMm: pocketDepthMm,
    connectorProudMm: proudMm,
    connectorRibHeightMm: optionalFiniteNumber(
      raw.connectorRibHeightMm,
      pocketDepthMm + proudMm,
      section,
      'connector rib height',
      { positive: true, max: 100 }
    ),
    connectorElephantFootMm: optionalFiniteNumber(
      raw.connectorElephantFootMm,
      0,
      section,
      'elephant foot compensation',
      { min: 0, max: 5 }
    ),
    seamContentAware: optionalBoolean(raw.seamContentAware, true, section, 'content-aware seam option'),
    seamSearchWindowMm: optionalFiniteNumber(
      raw.seamSearchWindowMm,
      10,
      section,
      'seam search window',
      { min: 0, max: 500 }
    ),
    seamShiplap: optionalBoolean(raw.seamShiplap, true, section, 'shiplap seam option'),
    seamDarkEdgeEnabled: optionalBoolean(raw.seamDarkEdgeEnabled, true, section, 'dark edge seam option'),
    seamDarkEdgeWidthMm: optionalFiniteNumber(
      raw.seamDarkEdgeWidthMm,
      0.45,
      section,
      'dark edge width',
      { min: 0, max: 50 }
    ),
    seamDarkEdgeThreshold: optionalFiniteNumber(
      raw.seamDarkEdgeThreshold,
      0.35,
      section,
      'dark edge threshold',
      { min: 0, max: 1 }
    ),
    mappingMode: requireEnum(raw.mappingMode, VALID_MAPPING_MODES, section, 'mapping mode'),
    imageScale: requireFiniteNumber(raw.imageScale, section, 'image scale', {
      positive: true,
      min: 0.05,
      max: 50,
    }),
    imagePanX: requireFiniteNumber(raw.imagePanX, section, 'horizontal image pan', {
      min: -10,
      max: 10,
    }),
    imagePanY: requireFiniteNumber(raw.imagePanY, section, 'vertical image pan', {
      min: -10,
      max: 10,
    }),
  };
}

function validateFilament(raw: unknown): FilamentConfig {
  if (!isPlainObject(raw)) {
    throw new Error('Project config is missing a valid filament section.');
  }
  const section = 'filament settings';
  const layerHeightMm = requireFiniteNumber(raw.layerHeightMm, section, 'layer height', {
    positive: true,
    min: 0.02,
    max: 2,
  });

  let calibratedRamps: Partial<Record<RampPairKey, number[]>> | undefined;
  if (raw.calibratedRamps !== undefined) {
    if (!isPlainObject(raw.calibratedRamps)) {
      throw new Error(`Invalid ${section}: calibrated ramps must be an object.`);
    }
    calibratedRamps = {};
    for (const [key, curve] of Object.entries(raw.calibratedRamps)) {
      const validKey = requireEnum(key, VALID_RAMP_PAIR_KEYS, section, 'calibration ramp pair');
      if (curve !== undefined) {
        calibratedRamps[validKey] = requireFiniteNumberArray(curve, section, `${validKey} ramp`);
      }
    }
  }

  let activeRamps: RampPairKey[] | undefined;
  if (raw.activeRamps !== undefined) {
    if (!Array.isArray(raw.activeRamps)) {
      throw new Error(`Invalid ${section}: active ramps must be a list.`);
    }
    if (raw.activeRamps.length > VALID_RAMP_PAIR_KEYS.length) {
      throw new Error(`Invalid ${section}: active ramps contains too many entries.`);
    }
    activeRamps = raw.activeRamps.map((key) =>
      requireEnum(key, VALID_RAMP_PAIR_KEYS, section, 'active ramp pair')
    );
  }

  if (typeof raw.profileName !== 'string') {
    throw new Error(`Invalid ${section}: profile name must be text.`);
  }
  if (raw.profileName.length > MAX_PROFILE_NAME_LENGTH) {
    throw new Error(
      `Invalid ${section}: profile name must be at most ${MAX_PROFILE_NAME_LENGTH} characters.`
    );
  }

  return {
    orientation: requireEnum(raw.orientation, VALID_ORIENTATIONS, section, 'print orientation'),
    layerHeightMm,
    initialLayerHeightMm: optionalFiniteNumber(
      raw.initialLayerHeightMm,
      layerHeightMm,
      section,
      'initial layer height',
      { positive: true, min: 0.02, max: 2 }
    ),
    variableLayerHeights: optionalBoolean(
      raw.variableLayerHeights,
      false,
      section,
      'variable layer heights'
    ),
    earlyLayerHeightMm: optionalFiniteNumber(
      raw.earlyLayerHeightMm,
      0.06,
      section,
      'early layer height',
      { positive: true, min: 0.02, max: 2 }
    ),
    backingLayerHeightMm: optionalFiniteNumber(
      raw.backingLayerHeightMm,
      0.2,
      section,
      'backing layer height',
      { positive: true, min: 0.02, max: 2 }
    ),
    baseLayers: requireFiniteNumber(raw.baseLayers, section, 'base layers', {
      integer: true,
      min: 1,
      max: 200,
    }),
    whiteLayers: requireFiniteNumber(raw.whiteLayers, section, 'white layers', {
      integer: true,
      min: 1,
      max: 200,
    }),
    whiteTDMm: requireFiniteNumber(raw.whiteTDMm, section, 'white transmission distance', {
      positive: true,
      max: 100,
    }),
    useGrayFilament: requireBoolean(raw.useGrayFilament, section, 'gray filament toggle'),
    grayLayers: requireFiniteNumber(raw.grayLayers, section, 'gray layers', {
      integer: true,
      min: 0,
      max: 200,
    }),
    grayTDMm: requireFiniteNumber(raw.grayTDMm, section, 'gray transmission distance', {
      positive: true,
      max: 100,
    }),
    calibrationMode: requireEnum(raw.calibrationMode, VALID_CALIBRATION_MODES, section, 'calibration mode'),
    measuredSteps: requireFiniteNumberArray(raw.measuredSteps, section, 'measured steps'),
    measuredGraySteps:
      raw.measuredGraySteps === undefined
        ? []
        : requireFiniteNumberArray(raw.measuredGraySteps, section, 'measured gray steps'),
    measuredGrayOnBlackSteps:
      raw.measuredGrayOnBlackSteps === undefined
        ? []
        : requireFiniteNumberArray(
            raw.measuredGrayOnBlackSteps,
            section,
            'measured gray-on-black steps'
          ),
    calibratedRamps,
    activeRamps,
    resolutionMm: requireFiniteNumber(raw.resolutionMm, section, 'resolution', {
      positive: true,
      min: 0.05,
      max: 10,
    }),
    curveSmoothing: requireFiniteNumber(raw.curveSmoothing, section, 'curve smoothing', {
      min: 0,
      max: 10,
    }),
    dithering: requireEnum(raw.dithering, VALID_DITHERING_MODES, section, 'dithering mode'),
    profileName: raw.profileName,
  };
}

function validateTone(raw: unknown): ToneConfig {
  if (!isPlainObject(raw)) {
    throw new Error('Project config is missing a valid tone section.');
  }
  const section = 'tone settings';
  return {
    brightness: requireFiniteNumber(raw.brightness, section, 'brightness', { min: -100, max: 100 }),
    contrast: requireFiniteNumber(raw.contrast, section, 'contrast', { min: -100, max: 100 }),
    gamma: requireFiniteNumber(raw.gamma, section, 'gamma', { positive: true, min: 0.1, max: 10 }),
    blackCrush: requireFiniteNumber(raw.blackCrush, section, 'black crush', { min: 0, max: 100 }),
    whiteClip: requireFiniteNumber(raw.whiteClip, section, 'white clip', { min: 0, max: 100 }),
    smoothing: requireFiniteNumber(raw.smoothing, section, 'smoothing', { min: 0, max: 20 }),
    invert: requireBoolean(raw.invert, section, 'invert toggle'),
  };
}

/**
 * Validate a parsed unknown value as a PanelForge ProjectConfigFile.
 */
export function validateProjectConfig(parsed: unknown): ProjectConfigFile {
  if (!isPlainObject(parsed)) {
    throw new Error('Invalid project config format.');
  }

  if (parsed.version !== undefined && parsed.version !== 1) {
    throw new Error('Unsupported project config version.');
  }

  if (
    !isPlainObject(parsed.layout) ||
    !Array.isArray(parsed.panels) ||
    !isPlainObject(parsed.filament) ||
    !isPlainObject(parsed.tone)
  ) {
    throw new Error('Config is missing required sections (layout, panels, filament, tone).');
  }

  const imageDataUrl = validateImageDataUrl(parsed.imageDataUrl);

  const layout = validateLayout(parsed.layout);
  const panels = validatePanels(parsed.panels);
  const filament = validateFilament(parsed.filament);
  const tone = validateTone(parsed.tone);

  return {
    version: 1,
    savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
    imageDataUrl,
    layout,
    panels,
    filament,
    tone,
  };
}

/**
 * Deterministically merge an imported filament config with the currently active filament config,
 * preserving an active measured calibration palette when the imported config has none.
 */
export function mergeImportedFilament(
  currentFilament: FilamentConfig,
  importedFilament: FilamentConfig
): { nextFilament: FilamentConfig; keptPaletteName: string | null } {
  const importedHasCalibration =
    importedFilament.calibrationMode === 'measured' &&
    ((importedFilament.measuredSteps?.length ?? 0) >= 2 ||
      Object.keys(importedFilament.calibratedRamps ?? {}).length > 0);

  if (importedHasCalibration) {
    return {
      nextFilament: {
        ...importedFilament,
        useGrayFilament:
          importedFilament.useGrayFilament ||
          Boolean(importedFilament.activeRamps?.some((k) => k.includes('gray'))),
      },
      keptPaletteName: null,
    };
  }

  if (currentFilament.calibrationMode === 'measured') {
    return {
      nextFilament: {
        ...importedFilament,
        calibrationMode: currentFilament.calibrationMode,
        measuredSteps: currentFilament.measuredSteps,
        measuredGraySteps: currentFilament.measuredGraySteps,
        measuredGrayOnBlackSteps: currentFilament.measuredGrayOnBlackSteps,
        calibratedRamps: currentFilament.calibratedRamps,
        activeRamps: currentFilament.activeRamps,
        useGrayFilament: currentFilament.useGrayFilament,
        layerHeightMm: currentFilament.layerHeightMm,
        initialLayerHeightMm: currentFilament.initialLayerHeightMm,
        variableLayerHeights: currentFilament.variableLayerHeights,
        earlyLayerHeightMm: currentFilament.earlyLayerHeightMm,
        backingLayerHeightMm: currentFilament.backingLayerHeightMm,
        whiteLayers: currentFilament.whiteLayers,
        profileName: currentFilament.profileName,
      },
      keptPaletteName: currentFilament.profileName,
    };
  }

  return {
    nextFilament: importedFilament,
    keptPaletteName: null,
  };
}

/**
 * Serialize an HTMLImageElement or HTMLCanvasElement to a portable data URL
 * (capped at 2400px max dimension so saved configs stay fast while crisp).
 */
function serializeSourceToDataUrl(
  source: HTMLImageElement | HTMLCanvasElement,
  maxDim = 2400
): string {
  const canvas = renderSourceToScaledCanvas(source, maxDim);
  if (!canvas) {
    throw new Error('Could not create canvas context for config export');
  }

  // Use WebP when smaller for photographic images, falling back to PNG
  const webp = canvas.toDataURL('image/webp', 0.92);
  if (webp.startsWith('data:image/webp')) {
    return webp;
  }
  return canvas.toDataURL('image/png');
}

/**
 * Build a portable JSON string containing the embedded artwork, custom character boxes,
 * layout, stagger offsets, print/filament settings, and tone settings.
 */
export function buildProjectConfigJson(
  source: HTMLImageElement | HTMLCanvasElement | null,
  layout: LayoutConfig,
  panels: PanelConfig[],
  filament: FilamentConfig,
  tone: ToneConfig
): string {
  const payload: ProjectConfigFile = {
    version: 1,
    savedAt: new Date().toISOString(),
    imageDataUrl: source ? serializeSourceToDataUrl(source) : null,
    layout,
    panels,
    filament,
    tone,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Parse and validate an imported PanelForge JSON config string.
 */
export function parseProjectConfig(jsonText: string): ProjectConfigFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file. Could not parse config.');
  }
  return validateProjectConfig(parsed);
}

/**
 * Load an HTMLImageElement asynchronously from a data URL.
 */
export function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    let safeUrl: string | null;
    try {
      safeUrl = validateImageDataUrl(dataUrl);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Invalid image data URL.'));
      return;
    }
    if (!safeUrl) {
      reject(new Error('Config embedded image data must be a valid data URL.'));
      return;
    }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode embedded image from config.'));
    img.src = safeUrl;
  });
}
