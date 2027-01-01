import type {
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  ProjectConfigFile,
  ToneConfig,
} from '../types';

/**
 * Serialize an HTMLImageElement or HTMLCanvasElement to a portable data URL
 * (capped at 2400px max dimension so saved configs stay fast while crisp).
 */
export function serializeSourceToDataUrl(
  source: HTMLImageElement | HTMLCanvasElement,
  maxDim = 2400
): string {
  const srcW =
    source instanceof HTMLCanvasElement
      ? source.width
      : source.naturalWidth || source.width;
  const srcH =
    source instanceof HTMLCanvasElement
      ? source.height
      : source.naturalHeight || source.height;

  const scale = Math.min(1, maxDim / Math.max(1, Math.max(srcW, srcH)));
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not create canvas context for config export');
  }
  ctx.drawImage(source, 0, 0, outW, outH);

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

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid config format.');
  }

  const obj = parsed as Partial<ProjectConfigFile>;
  if (!obj.layout || !Array.isArray(obj.panels) || !obj.filament || !obj.tone) {
    throw new Error('Config is missing required sections (layout, panels, filament, tone).');
  }

  if (obj.panels.length === 0) {
    throw new Error('Config contains zero panels.');
  }

  if (obj.imageDataUrl !== null && obj.imageDataUrl !== undefined && typeof obj.imageDataUrl !== 'string') {
    throw new Error('Config imageDataUrl must be a string or null.');
  }

  const rawFilament = obj.filament;
  const filament: FilamentConfig = {
    ...rawFilament,
    initialLayerHeightMm: rawFilament.initialLayerHeightMm ?? rawFilament.layerHeightMm ?? 0.08,
    variableLayerHeights: rawFilament.variableLayerHeights ?? false,
    earlyLayerHeightMm: rawFilament.earlyLayerHeightMm ?? 0.06,
    backingLayerHeightMm: rawFilament.backingLayerHeightMm ?? 0.2,
    measuredGraySteps: rawFilament.measuredGraySteps ?? [],
    measuredGrayOnBlackSteps: rawFilament.measuredGrayOnBlackSteps ?? [],
    calibratedRamps: rawFilament.calibratedRamps,
    activeRamps: rawFilament.activeRamps,
  };

  const rawLayout = obj.layout;
  const pocketDepthMm = rawLayout.connectorPocketDepthMm ?? 2.2;
  const proudMm = rawLayout.connectorProudMm ?? 0.6;
  const rawStyle = rawLayout.connectorStyle;
  const connectorStyle =
    rawStyle === 'tab-hook' ||
    rawStyle === 'tab-dovetail' ||
    rawStyle === 'slide-mixed' ||
    rawStyle === 'back-keys' ||
    rawStyle === 'none'
      ? rawStyle
      : 'tab-hook';
  const slideSeamOrientation =
    rawLayout.slideSeamOrientation === 'horizontal' ? 'horizontal' : 'vertical';
  const layout: LayoutConfig = {
    ...rawLayout,
    connectorStyle,
    slideSeamOrientation,
    connectorDrawMm: rawLayout.connectorDrawMm ?? 0.15,
    connectorPocketDepthMm: pocketDepthMm,
    connectorProudMm: proudMm,
    connectorRibHeightMm: rawLayout.connectorRibHeightMm ?? pocketDepthMm + proudMm,
    connectorElephantFootMm: rawLayout.connectorElephantFootMm ?? 0.15,
    seamContentAware: rawLayout.seamContentAware ?? true,
    seamSearchWindowMm: rawLayout.seamSearchWindowMm ?? 10,
    seamShiplap: rawLayout.seamShiplap ?? true,
    seamDarkEdgeEnabled: rawLayout.seamDarkEdgeEnabled ?? true,
    seamDarkEdgeWidthMm: rawLayout.seamDarkEdgeWidthMm ?? 0.45,
    seamDarkEdgeThreshold: rawLayout.seamDarkEdgeThreshold ?? 0.35,
  };

  return {
    version: 1,
    savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : new Date().toISOString(),
    imageDataUrl: obj.imageDataUrl ?? null,
    layout,
    panels: obj.panels,
    filament,
    tone: obj.tone,
  };
}

/**
 * Load an HTMLImageElement asynchronously from a data URL.
 */
export function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode embedded image from config.'));
    img.src = dataUrl;
  });
}
