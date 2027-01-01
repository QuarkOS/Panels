import type {
  CropBox,
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  ProcessedPanel,
  ToneConfig,
} from '../types';
import {
  buildDualBackingPalette,
  getActiveCurve,
  getActiveRampKeys,
  getLayerHeightSchedule,
  getTotalDetailLayers,
  luminanceToContinuousLayer,
  luminanceToLayer,
  luminanceToPaletteEntry,
} from './calibration';

// Normalized 4x4 Bayer threshold matrix centered around 0 (-0.5..+0.5)
const BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
].map((v) => (v + 0.5) / 16 - 0.5);

export function getPanelHeightMm(panel: PanelConfig, layout: LayoutConfig): number {
  return panel.heightMmOverride !== null ? panel.heightMmOverride : layout.panelHeightMm;
}

export interface WallBounds {
  totalWidthMm: number;
  minYMm: number;
  maxYMm: number;
  totalHeightMm: number;
  panelRects: Array<{
    id: number;
    x: number;
    y: number; // Top edge in wall coords where lower y = higher on wall
    width: number;
    height: number;
    yOffsetMm: number;
  }>;
}

/** Compute the physical wall bounding box and each panel's position in mm. */
export function computeWallBounds(panels: PanelConfig[], layout: LayoutConfig): WallBounds {
  const count = panels.length;
  const totalWidthMm = count * layout.panelWidthMm + Math.max(0, count - 1) * layout.gapMm;

  let minYMm = Infinity;
  let maxYMm = -Infinity;

  const panelRects = panels.map((p, i) => {
    const x = i * (layout.panelWidthMm + layout.gapMm);
    const height = getPanelHeightMm(p, layout);
    // Positive yOffsetMm lifts the panel UP on the wall (smaller CSS/image top Y)
    const centerY = 0;
    const y = centerY - height / 2 - p.yOffsetMm;
    if (y < minYMm) minYMm = y;
    if (y + height > maxYMm) maxYMm = y + height;
    return {
      id: p.id,
      x,
      y,
      width: layout.panelWidthMm,
      height,
      yOffsetMm: p.yOffsetMm,
    };
  });

  if (!Number.isFinite(minYMm)) {
    minYMm = -layout.panelHeightMm / 2;
    maxYMm = layout.panelHeightMm / 2;
  }

  return {
    totalWidthMm,
    minYMm,
    maxYMm,
    totalHeightMm: maxYMm - minYMm,
    panelRects,
  };
}

export type PanelImageSource = HTMLImageElement | HTMLCanvasElement | ImageBitmap;

function getSourceDimensions(img: PanelImageSource): { w: number; h: number } {
  if (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement) {
    return { w: img.width, h: img.height };
  }
  if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) {
    return { w: img.width, h: img.height };
  }
  const htmlImg = img as HTMLImageElement;
  return { w: htmlImg.naturalWidth || htmlImg.width, h: htmlImg.naturalHeight || htmlImg.height };
}

function createImageDataBuffer(
  width: number,
  height: number,
  data?: Uint8ClampedArray<ArrayBuffer>
): ImageData {
  if (typeof ImageData !== 'undefined') {
    return data ? new ImageData(data, width, height) : new ImageData(width, height);
  }
  return {
    width,
    height,
    data: data ?? new Uint8ClampedArray(width * height * 4),
    colorSpace: 'srgb',
  } as ImageData;
}

/**
 * Detect whether the current runtime can transfer an ImageBitmap to a Web Worker
 * and sample it via OffscreenCanvas 2D context (including blur filter if needed).
 */
export function canUseOffscreenCanvasSampling(needsBlur: boolean): boolean {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') {
    return false;
  }
  try {
    const testCanvas = new OffscreenCanvas(1, 1);
    const ctx = testCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    if (needsBlur) {
      if (!('filter' in ctx)) return false;
      ctx.filter = 'blur(1px)';
      if (typeof ctx.filter !== 'string' || !ctx.filter.includes('blur')) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Adjust a crop box so its physical aspect ratio in image pixels matches
 * the panel's physical aspect ratio (panelWidthMm / panelHeightMm),
 * keeping its center and normalized height preserved.
 */
export function adjustCropBoxAspect(
  box: CropBox,
  srcW: number,
  srcH: number,
  panelWidthMm: number,
  panelHeightMm: number
): CropBox {
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const targetAspect = panelWidthMm / Math.max(1, panelHeightMm);
  const h = Math.max(0.08, box.h);
  const w = (h * safeSrcH * targetAspect) / safeSrcW;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return {
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
  };
}

/**
 * Project the current staggered wall layout onto the source image to create
 * initial aspect-locked normalized crop boxes for every panel.
 */
export function computeDefaultCropBoxes(
  source: HTMLImageElement | HTMLCanvasElement,
  panels: PanelConfig[],
  layout: LayoutConfig
): CropBox[] {
  const { w: srcW, h: srcH } = getSourceDimensions(source);
  const bounds = computeWallBounds(panels, layout);
  const wallW = bounds.totalWidthMm;
  const wallH = bounds.totalHeightMm;
  const imgAspect = srcW / Math.max(1, srcH);
  const wallAspect = wallW / Math.max(1, wallH);
  const userScale = Math.max(0.2, layout.imageScale);

  let fitW: number;
  let fitH: number;
  if (imgAspect > wallAspect) {
    fitH = wallH;
    fitW = fitH * imgAspect;
  } else {
    fitW = wallW;
    fitH = fitW / imgAspect;
  }

  const drawW = fitW * userScale;
  const drawH = fitH * userScale;
  const centerWallX = wallW / 2 + layout.imagePanX * (wallW * 0.45);
  const centerWallY = bounds.minYMm + wallH / 2 + layout.imagePanY * (wallH * 0.45);
  const imgLeftWall = centerWallX - drawW / 2;
  const imgTopWall = centerWallY - drawH / 2;

  return bounds.panelRects.map((rect) => ({
    x: (rect.x - imgLeftWall) / drawW,
    y: (rect.y - imgTopWall) / drawH,
    w: rect.width / drawW,
    h: rect.height / drawH,
  }));
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function packRgba(r: number, g: number, b: number, a = 255): number {
  return IS_LITTLE_ENDIAN
    ? ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

const LUT_SIZE = 4096;
const LUT_MAX = LUT_SIZE - 1;

let sharedOffscreenCanvas: HTMLCanvasElement | null = null;
let sharedOffscreenCtx: CanvasRenderingContext2D | null = null;

function getSharedOffscreenContext(cols: number, rows: number): CanvasRenderingContext2D {
  if (!sharedOffscreenCanvas) {
    sharedOffscreenCanvas = document.createElement('canvas');
    sharedOffscreenCtx = sharedOffscreenCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!sharedOffscreenCtx) {
    throw new Error('Could not acquire 2D canvas context');
  }
  if (sharedOffscreenCanvas.width !== cols) sharedOffscreenCanvas.width = cols;
  if (sharedOffscreenCanvas.height !== rows) sharedOffscreenCanvas.height = rows;
  return sharedOffscreenCtx;
}

/** Apply tone controls (brightness, contrast, gamma, black crush, white clip, invert). */
function applyTone(rawLum: number, tone: ToneConfig): number {
  let v = rawLum;
  if (tone.invert) v = 1 - v;

  // Brightness shift
  v += (tone.brightness / 100) * 0.45;

  // Contrast around 0.5
  const cFactor = Math.pow((tone.contrast + 100) / 100, 1.4);
  v = (v - 0.5) * cFactor + 0.5;

  v = Math.max(0, Math.min(1, v));

  // Gamma
  if (tone.gamma !== 1) {
    v = Math.pow(v, 1 / Math.max(0.2, tone.gamma));
  }

  // Black crush & white clip remap
  const bMin = (tone.blackCrush / 100) * 0.48;
  const wMax = 1 - (tone.whiteClip / 100) * 0.48;
  if (wMax > bMin + 0.01) {
    v = (v - bMin) / (wMax - bMin);
  } else {
    v = v >= bMin ? 1 : 0;
  }

  return Math.max(0, Math.min(1, v));
}

function buildToneLut(tone: ToneConfig): Float32Array {
  const lut = new Float32Array(LUT_SIZE);
  const invert = tone.invert;
  const brightShift = (tone.brightness / 100) * 0.45;
  const cFactor = Math.pow((tone.contrast + 100) / 100, 1.4);
  const useGamma = tone.gamma !== 1;
  const invGamma = useGamma ? 1 / Math.max(0.2, tone.gamma) : 1;
  const bMin = (tone.blackCrush / 100) * 0.48;
  const wMax = 1 - (tone.whiteClip / 100) * 0.48;
  const hasRange = wMax > bMin + 0.01;
  const invRange = hasRange ? 1 / (wMax - bMin) : 0;

  for (let i = 0; i < LUT_SIZE; i++) {
    let v = i / LUT_MAX;
    if (invert) v = 1 - v;
    v = (v + brightShift - 0.5) * cFactor + 0.5;
    if (v <= 0) v = 0;
    else if (v >= 1) v = 1;
    if (useGamma) v = Math.pow(v, invGamma);
    v = hasRange ? (v - bMin) * invRange : v >= bMin ? 1 : 0;
    lut[i] = v <= 0 ? 0 : v >= 1 ? 1 : v;
  }
  return lut;
}

/**
 * Color ramp for the "Layer map" preview mode: deep slate-black -> cool blue -> cyan -> bright white.
 */
export function layerStepToMapColor(step: number, maxStep: number): [number, number, number] {
  const t = maxStep > 0 ? step / maxStep : 0;
  if (t <= 0) return [18, 22, 29];
  if (t < 0.33) {
    const u = t / 0.33;
    return [
      Math.round(18 + u * 22),
      Math.round(22 + u * 75),
      Math.round(29 + u * 168),
    ];
  }
  if (t < 0.66) {
    const u = (t - 0.33) / 0.33;
    return [
      Math.round(40 + u * 18),
      Math.round(97 + u * 100),
      Math.round(197 + u * 35),
    ];
  }
  const u = (t - 0.66) / 0.34;
  return [
    Math.round(58 + u * 192),
    Math.round(197 + u * 55),
    Math.round(232 + u * 20),
  ];
}

function makeEmptyImageData(): ImageData {
  if (typeof ImageData !== 'undefined') {
    return new ImageData(1, 1);
  }
  return { width: 1, height: 1, data: new Uint8ClampedArray(4), colorSpace: 'srgb' } as ImageData;
}

/**
 * Builds a CSS linear-gradient matching `layerStepToMapColor` from backing (0) to peak detail layers.
 */
export function getLayerMapGradientCss(): string {
  const stops = [0, 0.33, 0.66, 1].map((t) => {
    const [r, g, b] = layerStepToMapColor(t * 100, 100);
    return `rgb(${r}, ${g}, ${b}) ${Math.round(t * 100)}%`;
  });
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

export interface PanelGridGeometry {
  bounds: WallBounds;
  rect: WallBounds['panelRects'][number];
  widthMm: number;
  heightMm: number;
  exactCols: number;
  exactRows: number;
  cols: number;
  rows: number;
}

export function computePanelGridSize(
  panel: PanelConfig,
  allPanels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  options: { forExport?: boolean; maxPreviewDim?: number } = {}
): PanelGridGeometry {
  const bounds = computeWallBounds(allPanels, layout);
  const rect = bounds.panelRects.find((r) => r.id === panel.id) ?? bounds.panelRects[0];
  const widthMm = rect.width;
  const heightMm = rect.height;

  const exactCols = Math.max(2, Math.round(widthMm / Math.max(0.2, filament.resolutionMm)) + 1);
  const exactRows = Math.max(2, Math.round(heightMm / Math.max(0.2, filament.resolutionMm)) + 1);

  let cols = exactCols;
  let rows = exactRows;

  if (!options.forExport) {
    const maxDim = options.maxPreviewDim ?? 220;
    const scale = Math.min(1, maxDim / Math.max(cols, rows));
    if (scale < 1) {
      cols = Math.max(2, Math.round(cols * scale));
      rows = Math.max(2, Math.round(rows * scale));
    }
  }

  return { bounds, rect, widthMm, heightMm, exactCols, exactRows, cols, rows };
}

/**
 * Pure RGBA-to-ProcessedPanel core (DOM-free, usable in Web Workers and main thread).
 */
export function processPanelRgba(
  srcBytes: Uint8ClampedArray,
  cols: number,
  rows: number,
  exactCols: number,
  exactRows: number,
  panelId: number,
  widthMm: number,
  heightMm: number,
  yOffsetMm: number,
  filament: FilamentConfig,
  tone: ToneConfig,
  options: { forExport?: boolean; sourceData?: ImageData } = {}
): ProcessedPanel {
  const pixelCount = cols * rows;
  const curve = getActiveCurve(filament);
  const activeKeys = getActiveRampKeys(filament);
  const useMultiPalette = activeKeys.length > 1 || activeKeys[0] !== 'white-on-black';
  const palette = useMultiPalette ? buildDualBackingPalette(filament) : null;
  const totalSteps = getTotalDetailLayers(filament);

  const layerGrid = new Uint8Array(pixelCount);
  const floatLayerGrid = new Float32Array(pixelCount);
  const backingGrid = useMultiPalette ? new Uint8Array(pixelCount) : undefined;
  const fgGrid = useMultiPalette ? new Uint8Array(pixelCount) : undefined;
  const bgGrid = useMultiPalette ? new Uint8Array(pixelCount) : undefined;
  const colorCode = (id: 'black' | 'gray' | 'white') => (id === 'black' ? 0 : id === 'gray' ? 1 : 2);

  const buildPreview = !options.forExport;
  const simulatedData = buildPreview ? createImageDataBuffer(cols, rows) : makeEmptyImageData();
  const layerMapData = buildPreview ? createImageDataBuffer(cols, rows) : makeEmptyImageData();
  const simU32 = buildPreview ? new Uint32Array(simulatedData.data.buffer) : null;
  const mapU32 = buildPreview ? new Uint32Array(layerMapData.data.buffer) : null;

  const mapColorU32 = new Uint32Array(totalSteps + 1);
  for (let s = 0; s <= totalSteps; s++) {
    const [mr, mg, mb] = layerStepToMapColor(s, totalSteps);
    mapColorU32[s] = packRgba(mr, mg, mb);
  }

  const toneLut = buildToneLut(tone);
  const ditherStrength = filament.dithering === 'bayer' ? 1 / Math.max(4, totalSteps * 1.1) : 0;
  // Scale factor mapping 0.2126*R + 0.7152*G + 0.0722*B (in 0..255) -> 0..LUT_MAX
  const lumScale = LUT_MAX / 255;

  if (palette && backingGrid && fgGrid && bgGrid) {
    const stepLut = new Uint8Array(LUT_SIZE);
    const fgLut = new Uint8Array(LUT_SIZE);
    const bgLut = new Uint8Array(LUT_SIZE);
    const backingLut = new Uint8Array(LUT_SIZE);
    const simLutU32 = new Uint32Array(LUT_SIZE);

    for (let i = 0; i < LUT_SIZE; i++) {
      const entry = luminanceToPaletteEntry(i / LUT_MAX, palette);
      stepLut[i] = entry.layers;
      fgLut[i] = colorCode(entry.foreground);
      bgLut[i] = colorCode(entry.background);
      backingLut[i] = entry.background === 'gray' ? 1 : 0;
      const sv = Math.round(entry.brightness * 255);
      simLutU32[i] = packRgba(sv, sv, sv);
    }

    if (ditherStrength === 0) {
      for (let idx = 0, p = 0; idx < pixelCount; idx++, p += 4) {
        const rawIdx = ((0.2126 * srcBytes[p] + 0.7152 * srcBytes[p + 1] + 0.0722 * srcBytes[p + 2]) * lumScale + 0.5) | 0;
        const tIdx = (toneLut[rawIdx] * LUT_MAX + 0.5) | 0;
        const step = stepLut[tIdx];
        layerGrid[idx] = step;
        floatLayerGrid[idx] = step;
        fgGrid[idx] = fgLut[tIdx];
        bgGrid[idx] = bgLut[tIdx];
        backingGrid[idx] = backingLut[tIdx];
        if (simU32 && mapU32) {
          simU32[idx] = simLutU32[tIdx];
          mapU32[idx] = mapColorU32[step];
        }
      }
    } else {
      for (let r = 0; r < rows; r++) {
        const bRow = (r & 3) * 4;
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          const idx = rowOff + c;
          const p = idx * 4;
          const rawIdx = ((0.2126 * srcBytes[p] + 0.7152 * srcBytes[p + 1] + 0.0722 * srcBytes[p + 2]) * lumScale + 0.5) | 0;
          let lum = toneLut[rawIdx] + BAYER_4X4[bRow + (c & 3)] * ditherStrength;
          if (lum < 0) lum = 0;
          else if (lum > 1) lum = 1;
          const tIdx = (lum * LUT_MAX + 0.5) | 0;
          const step = stepLut[tIdx];
          layerGrid[idx] = step;
          floatLayerGrid[idx] = step;
          fgGrid[idx] = fgLut[tIdx];
          bgGrid[idx] = bgLut[tIdx];
          backingGrid[idx] = backingLut[tIdx];
          if (simU32 && mapU32) {
            simU32[idx] = simLutU32[tIdx];
            mapU32[idx] = mapColorU32[step];
          }
        }
      }
    }
  } else {
    const stepLut = new Uint8Array(LUT_SIZE);
    const fStepLut = new Float32Array(LUT_SIZE);
    const curveSimU32 = new Uint32Array(curve.length);
    for (let s = 0; s < curve.length; s++) {
      const sv = Math.round(curve[s] * 255);
      curveSimU32[s] = packRgba(sv, sv, sv);
    }
    for (let i = 0; i < LUT_SIZE; i++) {
      const lum = i / LUT_MAX;
      fStepLut[i] = luminanceToContinuousLayer(lum, curve);
      stepLut[i] = luminanceToLayer(lum, curve);
    }

    if (ditherStrength === 0) {
      for (let idx = 0, p = 0; idx < pixelCount; idx++, p += 4) {
        const rawIdx = ((0.2126 * srcBytes[p] + 0.7152 * srcBytes[p + 1] + 0.0722 * srcBytes[p + 2]) * lumScale + 0.5) | 0;
        const tIdx = (toneLut[rawIdx] * LUT_MAX + 0.5) | 0;
        const step = stepLut[tIdx];
        floatLayerGrid[idx] = fStepLut[tIdx];
        layerGrid[idx] = step;
        if (simU32 && mapU32) {
          simU32[idx] = curveSimU32[step];
          mapU32[idx] = mapColorU32[step];
        }
      }
    } else {
      for (let r = 0; r < rows; r++) {
        const bRow = (r & 3) * 4;
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          const idx = rowOff + c;
          const p = idx * 4;
          const rawIdx = ((0.2126 * srcBytes[p] + 0.7152 * srcBytes[p + 1] + 0.0722 * srcBytes[p + 2]) * lumScale + 0.5) | 0;
          let lum = toneLut[rawIdx] + BAYER_4X4[bRow + (c & 3)] * ditherStrength;
          if (lum < 0) lum = 0;
          else if (lum > 1) lum = 1;
          const tIdx = (lum * LUT_MAX + 0.5) | 0;
          const step = stepLut[tIdx];
          floatLayerGrid[idx] = fStepLut[tIdx];
          layerGrid[idx] = step;
          if (simU32 && mapU32) {
            simU32[idx] = curveSimU32[step];
            mapU32[idx] = mapColorU32[step];
          }
        }
      }
    }
  }

  const schedule = getLayerHeightSchedule(filament);
  const baseZMm = schedule.backingZMm;
  const maxZMm = schedule.totalZMm;

  const perimeter = 2 * (exactCols - 1) + 2 * (exactRows - 1);
  const triangleCount = 2 * (exactCols - 1) * (exactRows - 1) + 2 * perimeter + perimeter;

  const sourceData =
    options.sourceData ??
    (buildPreview ? createImageDataBuffer(cols, rows, new Uint8ClampedArray(srcBytes)) : makeEmptyImageData());

  return {
    id: panelId,
    widthMm,
    heightMm,
    yOffsetMm,
    cols,
    rows,
    layerGrid,
    floatLayerGrid,
    ...(backingGrid ? { backingGrid } : {}),
    ...(fgGrid ? { fgGrid } : {}),
    ...(bgGrid ? { bgGrid } : {}),
    simulatedData,
    sourceData,
    layerMapData,
    maxZMm,
    baseZMm,
    triangleCount,
  };
}

/**
 * Sample a cropped panel's RGBA bytes from the source image/canvas.
 * Used both by `processPanel` and by the main thread when handing off raw RGBA
 * buffers to Web Workers for parallel export.
 */
export function samplePanelSourceRgba(
  source: PanelImageSource,
  panel: PanelConfig,
  allPanels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  tone: ToneConfig,
  options: { forExport?: boolean; maxPreviewDim?: number; preferOffscreen?: boolean } = {}
): {
  sourceData: ImageData;
  cols: number;
  rows: number;
  exactCols: number;
  exactRows: number;
  widthMm: number;
  heightMm: number;
} {
  const { w: srcW, h: srcH } = getSourceDimensions(source);
  const { bounds, rect, widthMm, heightMm, exactCols, exactRows, cols, rows } = computePanelGridSize(
    panel,
    allPanels,
    layout,
    filament,
    options
  );

  const useOffscreen =
    typeof OffscreenCanvas !== 'undefined' &&
    (options.preferOffscreen || typeof document === 'undefined');

  let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (useOffscreen) {
    const offscreen = new OffscreenCanvas(cols, rows);
    ctx = offscreen.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context');
    }
  } else {
    ctx = getSharedOffscreenContext(cols, rows);
  }

  ctx.filter = 'none';
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, cols, rows);

  if (tone.smoothing > 0) {
    ctx.filter = `blur(${(tone.smoothing * 0.65).toFixed(2)}px)`;
  }

  const userScale = Math.max(0.2, layout.imageScale);

  const drawSourceRegion = (sx: number, sy: number, sw: number, sh: number) => {
    const dx = sx < 0 ? (-sx / sw) * cols : 0;
    const dy = sy < 0 ? (-sy / sh) * rows : 0;
    const sxClamped = Math.max(0, sx);
    const syClamped = Math.max(0, sy);
    const sRight = Math.min(srcW, sx + sw);
    const sBottom = Math.min(srcH, sy + sh);
    const swClamped = sRight - sxClamped;
    const shClamped = sBottom - syClamped;

    if (swClamped > 0 && shClamped > 0) {
      const dw = (swClamped / sw) * cols;
      const dh = (shClamped / sh) * rows;
      ctx.drawImage(source, sxClamped, syClamped, swClamped, shClamped, dx, dy, dw, dh);
    }
  };

  if (layout.mappingMode === 'boxes' && panel.cropBox) {
    const box = panel.cropBox;
    drawSourceRegion(box.x * srcW, box.y * srcH, box.w * srcW, box.h * srcH);
  } else if (layout.mappingMode === 'wall') {
    const wallW = bounds.totalWidthMm;
    const wallH = bounds.totalHeightMm;
    const imgAspect = srcW / Math.max(1, srcH);
    const wallAspect = wallW / Math.max(1, wallH);

    let fitW: number;
    let fitH: number;
    if (imgAspect > wallAspect) {
      fitH = wallH;
      fitW = fitH * imgAspect;
    } else {
      fitW = wallW;
      fitH = fitW / imgAspect;
    }

    const drawW = fitW * userScale;
    const drawH = fitH * userScale;
    const centerWallX = wallW / 2 + layout.imagePanX * (wallW * 0.45);
    const centerWallY = bounds.minYMm + wallH / 2 + layout.imagePanY * (wallH * 0.45);

    const imgLeftWall = centerWallX - drawW / 2;
    const imgTopWall = centerWallY - drawH / 2;

    const sx = ((rect.x - imgLeftWall) / drawW) * srcW;
    const sy = ((rect.y - imgTopWall) / drawH) * srcH;
    const sw = (rect.width / drawW) * srcW;
    const sh = (rect.height / drawH) * srcH;

    drawSourceRegion(sx, sy, sw, sh);
  } else {
    const imgAspect = srcW / Math.max(1, srcH);
    const panelAspect = widthMm / Math.max(1, heightMm);
    let drawW: number;
    let drawH: number;
    if (imgAspect > panelAspect) {
      drawH = rows * userScale;
      drawW = drawH * imgAspect;
    } else {
      drawW = cols * userScale;
      drawH = drawW / imgAspect;
    }
    const dx = (cols - drawW) / 2 - layout.imagePanX * cols * 0.4;
    const dy = (rows - drawH) / 2 - layout.imagePanY * rows * 0.4;
    ctx.drawImage(source, 0, 0, srcW, srcH, dx, dy, drawW, drawH);
  }

  ctx.filter = 'none';
  const sourceData = ctx.getImageData(0, 0, cols, rows);
  return { sourceData, cols, rows, exactCols, exactRows, widthMm, heightMm };
}

/**
 * Sample the cropped source image pixels for a single panel into an ImageData of size (cols x rows).
 * Uses OffscreenCanvas when running in a Web Worker (or when `preferOffscreen` is enabled),
 * otherwise uses the shared HTMLCanvasElement on the main thread.
 */
export function samplePanelImageData(
  source: PanelImageSource,
  panel: PanelConfig,
  allPanels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  tone: ToneConfig,
  options: { forExport?: boolean; maxPreviewDim?: number; preferOffscreen?: boolean } = {}
): ImageData {
  return samplePanelSourceRgba(source, panel, allPanels, layout, filament, tone, options).sourceData;
}

/**
 * Pure pixel-to-layer processor operating on pre-sampled ImageData without any DOM dependencies.
 * Safe to invoke inside Web Workers or Node/Vitest environments.
 */
export function processPanelFromImageData(
  sourceData: ImageData,
  panel: PanelConfig,
  allPanels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  tone: ToneConfig,
  options: { forExport?: boolean; maxPreviewDim?: number } = {}
): ProcessedPanel {
  const { widthMm, heightMm, exactCols, exactRows } = computePanelGridSize(
    panel,
    allPanels,
    layout,
    filament,
    options
  );
  return processPanelRgba(
    sourceData.data,
    sourceData.width,
    sourceData.height,
    exactCols,
    exactRows,
    panel.id,
    widthMm,
    heightMm,
    panel.yOffsetMm,
    filament,
    tone,
    { forExport: options.forExport, sourceData }
  );
}

/**
 * Process a single panel into a discrete layer grid and 3 preview ImageDatas.
 * When `forExport` is true, uses exact mesh resolution (`panelWidth / resolutionMm`)
 * and skips generating preview ImageDatas.
 * For interactive previews, caps grid resolution so dragging/sliders stay 60fps.
 */
export function processPanel(
  source: PanelImageSource,
  panel: PanelConfig,
  allPanels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  tone: ToneConfig,
  options: { forExport?: boolean; maxPreviewDim?: number; preferOffscreen?: boolean } = {}
): ProcessedPanel {
  const sampled = samplePanelSourceRgba(source, panel, allPanels, layout, filament, tone, options);
  return processPanelRgba(
    sampled.sourceData.data,
    sampled.cols,
    sampled.rows,
    sampled.exactCols,
    sampled.exactRows,
    panel.id,
    sampled.widthMm,
    sampled.heightMm,
    panel.yOffsetMm,
    filament,
    tone,
    { forExport: options.forExport, sourceData: sampled.sourceData }
  );
}

// Keep applyTone referenced for any future callers
void applyTone;
