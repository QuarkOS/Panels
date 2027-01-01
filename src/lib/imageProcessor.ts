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
  type DualBackingEntry,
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
  if (panels.length === 0) return [];
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
    return panels.map(() => ({ x: 0, y: 0, w: 1, h: 1 }));
  }
  const bounds = computeWallBounds(panels, layout);
  const wallW = Math.max(1, Number.isFinite(bounds.totalWidthMm) ? bounds.totalWidthMm : 1);
  const wallH = Math.max(1, Number.isFinite(bounds.totalHeightMm) ? bounds.totalHeightMm : 1);
  const imgAspect = srcW / Math.max(1, srcH);
  const wallAspect = wallW / Math.max(1, wallH);
  const userScale = Math.max(0.2, Number.isFinite(layout.imageScale) ? layout.imageScale : 1);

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
  const cFactor = Math.pow(Math.max(0, (tone.contrast + 100) / 100), 1.4);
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

export interface ProcessPanelPixelsOutput {
  layerGrid: Uint8Array;
  floatLayerGrid: Float32Array;
  fgGrid?: Uint8Array;
  bgGrid?: Uint8Array;
  simBytes: Uint8ClampedArray<ArrayBuffer>;
  mapBytes: Uint8ClampedArray<ArrayBuffer>;
}

const LUT_BITS = 12;
const LUT_SIZE = 1 << LUT_BITS; // 4096
const LUT_MAX = LUT_SIZE - 1; // 4095
// Fixed-point 16-bit fractional weights mapping RGB (0..255) -> quantized Rec.709 luma (0..4095)
const LUMA_R_W = Math.round(((0.2126 * LUT_MAX) / 255) * 65536);
const LUMA_G_W = Math.round(((0.7152 * LUT_MAX) / 255) * 65536);
const LUMA_B_W = Math.round(((0.0722 * LUT_MAX) / 255) * 65536);

interface CachedPixelLut {
  key: string;
  useMultiPalette: boolean;
  hasDither: boolean;
  toneScaled: Float32Array;
  step: Uint8Array;
  floatStep: Float32Array;
  sim32: Uint32Array;
  map32: Uint32Array;
  fg: Uint8Array | null;
  bg: Uint8Array | null;
}

let cachedPixelLut: CachedPixelLut | null = null;

function buildPixelLutKey(
  tone: ToneConfig,
  ditherStrength: number,
  totalSteps: number,
  curve: number[],
  palette: DualBackingEntry[] | null
): string {
  const tonePart = `${tone.invert ? 1 : 0}|${tone.brightness}|${tone.contrast}|${tone.gamma}|${tone.blackCrush}|${tone.whiteClip}|${ditherStrength}|${totalSteps}`;
  if (palette) {
    let palPart = `P${palette.length}`;
    for (let i = 0; i < palette.length; i++) {
      const e = palette[i];
      palPart += `,${e.brightness.toFixed(5)}:${e.layers}:${e.foreground[0]}${e.background[0]}`;
    }
    return `${tonePart}|${palPart}`;
  }
  let curvePart = `C${curve.length}`;
  for (let i = 0; i < curve.length; i++) {
    curvePart += `,${curve[i].toFixed(5)}`;
  }
  return `${tonePart}|${curvePart}`;
}

function getOrBuildPixelLut(
  tone: ToneConfig,
  ditherStrength: number,
  totalSteps: number,
  curve: number[],
  palette: DualBackingEntry[] | null
): CachedPixelLut {
  const key = buildPixelLutKey(tone, ditherStrength, totalSteps, curve, palette);
  if (cachedPixelLut && cachedPixelLut.key === key) {
    return cachedPixelLut;
  }

  const useMultiPalette = palette !== null;
  const hasDither = ditherStrength > 0;
  const colorCode = (id: 'black' | 'gray' | 'white') => (id === 'black' ? 0 : id === 'gray' ? 1 : 2);

  // Precompute packed little-endian RGBA u32 for layer map
  const lutCount = Math.max(1, totalSteps + 1);
  const mapPacked = new Uint32Array(lutCount);
  for (let s = 0; s < lutCount; s++) {
    const [mr, mg, mb] = layerStepToMapColor(s, totalSteps);
    mapPacked[s] = (255 << 24) | (mb << 16) | (mg << 8) | mr;
  }

  const toneScaled = new Float32Array(LUT_SIZE);
  const step = new Uint8Array(LUT_SIZE);
  const floatStep = new Float32Array(LUT_SIZE);
  const sim32 = new Uint32Array(LUT_SIZE);
  const map32 = new Uint32Array(LUT_SIZE);
  const fg = useMultiPalette ? new Uint8Array(LUT_SIZE) : null;
  const bg = useMultiPalette ? new Uint8Array(LUT_SIZE) : null;

  const invMax = 1 / LUT_MAX;
  for (let i = 0; i < LUT_SIZE; i++) {
    const rawLum = i * invMax;
    const tonedLum = applyTone(rawLum, tone);
    toneScaled[i] = tonedLum * LUT_MAX;

    // Without dithering, fuse tone + quantization into a single direct lookup;
    // with dithering, quantize table is indexed by post-dither luminance.
    const quantLum = hasDither ? rawLum : tonedLum;
    let s: number;
    let fs: number;
    let simBrightness: number;

    if (palette && fg && bg) {
      const entry = luminanceToPaletteEntry(quantLum, palette);
      s = entry.layers;
      fs = entry.layers;
      fg[i] = colorCode(entry.foreground);
      bg[i] = colorCode(entry.background);
      simBrightness = entry.brightness;
    } else {
      fs = luminanceToContinuousLayer(quantLum, curve);
      s = luminanceToLayer(quantLum, curve);
      simBrightness = curve[s] ?? 0;
    }

    step[i] = s;
    floatStep[i] = fs;
    const sv = Math.round(simBrightness * 255);
    sim32[i] = (255 << 24) | (sv << 16) | (sv << 8) | sv;
    map32[i] = mapPacked[s < lutCount ? s : lutCount - 1];
  }

  cachedPixelLut = {
    key,
    useMultiPalette,
    hasDither,
    toneScaled,
    step,
    floatStep,
    sim32,
    map32,
    fg,
    bg,
  };
  return cachedPixelLut;
}

/**
 * Pure pixel-processing kernel for `processPanel`: luminance, tone curve,
 * Bayer 4x4 dithering, curve/palette quantization, and preview RGBA synthesis.
 * Uses a cached 4096-entry LUT + packed Uint32Array writes (amortized across all panels
 * on a wall update) for O(1) per-pixel execution without WASM marshaling copies.
 */
export function processPanelPixels(
  srcBytes: Uint8ClampedArray,
  cols: number,
  rows: number,
  tone: ToneConfig,
  ditherStrength: number,
  totalSteps: number,
  curve: number[],
  palette: DualBackingEntry[] | null,
  skipPreviewBytes = false
): ProcessPanelPixelsOutput {
  const pixelCount = cols * rows;
  const useMultiPalette = palette !== null;
  const layerGrid = new Uint8Array(pixelCount);
  const floatLayerGrid = new Float32Array(pixelCount);
  const fgGrid = useMultiPalette ? new Uint8Array(pixelCount) : undefined;
  const bgGrid = useMultiPalette ? new Uint8Array(pixelCount) : undefined;
  const simBytes = skipPreviewBytes ? new Uint8ClampedArray(0) : new Uint8ClampedArray(pixelCount * 4);
  const mapBytes = skipPreviewBytes ? new Uint8ClampedArray(0) : new Uint8ClampedArray(pixelCount * 4);

  if (pixelCount <= 0) {
    return { layerGrid, floatLayerGrid, fgGrid, bgGrid, simBytes, mapBytes };
  }

  const lut = getOrBuildPixelLut(tone, ditherStrength, totalSteps, curve, palette);
  const lutStep = lut.step;
  const lutFloat = lut.floatStep;
  const lutSim32 = lut.sim32;
  const lutMap32 = lut.map32;
  const lutFg = lut.fg;
  const lutBg = lut.bg;
  const sim32 = skipPreviewBytes ? null : new Uint32Array(simBytes.buffer);
  const map32 = skipPreviewBytes ? null : new Uint32Array(mapBytes.buffer);

  if (!lut.hasDither) {
    if (useMultiPalette && fgGrid && bgGrid && lutFg && lutBg) {
      if (sim32 && map32) {
        for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
          const li = (srcBytes[p] * LUMA_R_W + srcBytes[p + 1] * LUMA_G_W + srcBytes[p + 2] * LUMA_B_W + 32768) >>> 16;
          layerGrid[i] = lutStep[li];
          floatLayerGrid[i] = lutFloat[li];
          fgGrid[i] = lutFg[li];
          bgGrid[i] = lutBg[li];
          sim32[i] = lutSim32[li];
          map32[i] = lutMap32[li];
        }
      } else {
        for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
          const li = (srcBytes[p] * LUMA_R_W + srcBytes[p + 1] * LUMA_G_W + srcBytes[p + 2] * LUMA_B_W + 32768) >>> 16;
          layerGrid[i] = lutStep[li];
          floatLayerGrid[i] = lutFloat[li];
          fgGrid[i] = lutFg[li];
          bgGrid[i] = lutBg[li];
        }
      }
    } else if (sim32 && map32) {
      for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
        const li = (srcBytes[p] * LUMA_R_W + srcBytes[p + 1] * LUMA_G_W + srcBytes[p + 2] * LUMA_B_W + 32768) >>> 16;
        layerGrid[i] = lutStep[li];
        floatLayerGrid[i] = lutFloat[li];
        sim32[i] = lutSim32[li];
        map32[i] = lutMap32[li];
      }
    } else {
      for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
        const li = (srcBytes[p] * LUMA_R_W + srcBytes[p + 1] * LUMA_G_W + srcBytes[p + 2] * LUMA_B_W + 32768) >>> 16;
        layerGrid[i] = lutStep[li];
        floatLayerGrid[i] = lutFloat[li];
      }
    }
  } else {
    const toneScaled = lut.toneScaled;
    const bayerScaled = new Float32Array(16);
    for (let k = 0; k < 16; k++) {
      bayerScaled[k] = BAYER_4X4[k] * ditherStrength * LUT_MAX;
    }

    if (useMultiPalette && fgGrid && bgGrid && lutFg && lutBg) {
      for (let r = 0; r < rows; r++) {
        const rowBase = r * cols;
        const bRow = (r & 3) * 4;
        for (let c = 0; c < cols; c++) {
          const i = rowBase + c;
          const p = i * 4;
          const rawIdx = (srcBytes[p] * LUMA_R_W + srcBytes[p + 1] * LUMA_G_W + srcBytes[p + 2] * LUMA_B_W + 32768) >>> 16;
          let qIdx = (toneScaled[rawIdx] + bayerScaled[bRow + (c & 3)] + 0.5) | 0;
          if (qIdx < 0) qIdx = 0;
          else if (qIdx > LUT_MAX) qIdx = LUT_MAX;
          layerGrid[i] = lutStep[qIdx];
          floatLayerGrid[i] = lutFloat[qIdx];
          fgGrid[i] = lutFg[qIdx];
          bgGrid[i] = lutBg[qIdx];
          if (sim32 && map32) {
            sim32[i] = lutSim32[qIdx];
            map32[i] = lutMap32[qIdx];
          }
        }
      }
    } else {
      for (let r = 0; r < rows; r++) {
        const rowBase = r * cols;
        const bRow = (r & 3) * 4;
        for (let c = 0; c < cols; c++) {
          const i = rowBase + c;
          const p = i * 4;
          const rawIdx = (srcBytes[p] * LUMA_R_W + srcBytes[p + 1] * LUMA_G_W + srcBytes[p + 2] * LUMA_B_W + 32768) >>> 16;
          let qIdx = (toneScaled[rawIdx] + bayerScaled[bRow + (c & 3)] + 0.5) | 0;
          if (qIdx < 0) qIdx = 0;
          else if (qIdx > LUT_MAX) qIdx = LUT_MAX;
          layerGrid[i] = lutStep[qIdx];
          floatLayerGrid[i] = lutFloat[qIdx];
          if (sim32 && map32) {
            sim32[i] = lutSim32[qIdx];
            map32[i] = lutMap32[qIdx];
          }
        }
      }
    }
  }

  return {
    layerGrid,
    floatLayerGrid,
    fgGrid,
    bgGrid,
    simBytes,
    mapBytes,
  };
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
  const fallbackWidth =
    Number.isFinite(layout.panelWidthMm) && layout.panelWidthMm > 0 ? layout.panelWidthMm : 1;
  const rawFallbackHeight = panel.heightMmOverride ?? layout.panelHeightMm;
  const fallbackHeight =
    Number.isFinite(rawFallbackHeight) && rawFallbackHeight > 0 ? rawFallbackHeight : 1;
  const rect =
    bounds.panelRects.find((r) => r.id === panel.id) ??
    bounds.panelRects[0] ?? {
      id: panel.id,
      x: 0,
      y: Number.isFinite(panel.yOffsetMm) ? panel.yOffsetMm : 0,
      width: fallbackWidth,
      height: fallbackHeight,
    };
  const widthMm = Number.isFinite(rect.width) && rect.width > 0 ? rect.width : fallbackWidth;
  const heightMm = Number.isFinite(rect.height) && rect.height > 0 ? rect.height : fallbackHeight;
  const safeResMm = Number.isFinite(filament.resolutionMm)
    ? Math.max(0.2, filament.resolutionMm)
    : 0.4;

  const exactCols = Math.max(2, Math.round(widthMm / safeResMm) + 1);
  const exactRows = Math.max(2, Math.round(heightMm / safeResMm) + 1);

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
  const curve = getActiveCurve(filament);
  const activeKeys = getActiveRampKeys(filament);
  const useMultiPalette = activeKeys.length > 1 || activeKeys[0] !== 'white-on-black';
  const palette = useMultiPalette ? buildDualBackingPalette(filament) : null;
  const totalSteps = getTotalDetailLayers(filament);
  const ditherStrength = filament.dithering === 'bayer' ? 1 / Math.max(4, totalSteps * 1.1) : 0;

  const buildPreview = !options.forExport;
  const {
    layerGrid,
    floatLayerGrid,
    fgGrid,
    bgGrid,
    simBytes,
    mapBytes,
  } = processPanelPixels(
    srcBytes,
    cols,
    rows,
    tone,
    ditherStrength,
    totalSteps,
    curve,
    palette,
    !buildPreview
  );

  const simulatedData = buildPreview ? createImageDataBuffer(cols, rows, simBytes) : makeEmptyImageData();
  const layerMapData = buildPreview ? createImageDataBuffer(cols, rows, mapBytes) : makeEmptyImageData();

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
function samplePanelSourceRgba(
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

  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
    ctx.filter = 'none';
    const sourceData = ctx.getImageData(0, 0, cols, rows);
    return { sourceData, cols, rows, exactCols, exactRows, widthMm, heightMm };
  }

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
