import type { CalibrationProfile, FilamentColorId, FilamentConfig, RampPairKey } from '../types';

export interface FilamentPreset {
  id: string;
  name: string;
  whiteTDMm: number;
  description: string;
}

export const FILAMENT_PRESETS: FilamentPreset[] = [
  {
    id: 'matte-white',
    name: 'Matte White PLA',
    whiteTDMm: 2.0,
    description: 'High opacity, sharp transition, fewer midtones',
  },
  {
    id: 'standard-white',
    name: 'Standard White PLA',
    whiteTDMm: 4.5,
    description: 'Balanced translucency for crisp grayscale steps',
  },
  {
    id: 'translucent-white',
    name: 'Warm / Translucent PLA',
    whiteTDMm: 7.5,
    description: 'Smooth broad grayscale ramp across more layers',
  },
  {
    id: 'ivory-white',
    name: 'Jade / Ivory PLA',
    whiteTDMm: 3.2,
    description: 'Popular lithophane-style white with clean highlights',
  },
];

const STORAGE_KEY = 'panelforge_calibration_profile_v1';

/** Convert linear reflectance [0..1] to sRGB [0..1]. */
export function linearToSrgb(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  if (c <= 0.0031308) {
    return 12.92 * c;
  }
  return 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** Convert sRGB [0..1] to linear reflectance [0..1]. */
export function srgbToLinear(srgb: number): number {
  const c = Math.max(0, Math.min(1, srgb));
  if (c <= 0.04045) {
    return c / 12.92;
  }
  return Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Total detail layer count above the backing slab.
 * In dual-backing mode (Black + Gray + White), both Black-backed and Gray-backed
 * regions share the exact same `0..whiteLayers` Z-schedule so thickness matches
 * the calibrated White-on-Black and White-on-Gray swatches.
 */
export function getTotalDetailLayers(config: Pick<FilamentConfig, 'whiteLayers' | 'useGrayFilament' | 'grayLayers'>): number {
  return config.whiteLayers;
}

export interface LayerHeightSchedule {
  initialLayerHeightMm: number;
  detailLayerHeightMm: number;
  earlyLayerHeightMm: number;
  backingLayerHeightMm: number;
  detailZBoundaries: number[]; // length totalDetail + 1: cumulative mm thickness of step 0..totalDetail
  detailZMm: number;
  backingZMm: number;
  totalZMm: number;
  allZLevels: number[]; // length backingLayers + totalDetail + 1, ordered bottom-to-top for chosen orientation
  heightRanges: Array<{ minZ: number; maxZ: number; layerHeightMm: number }>;
}

type ScheduleConfig = Pick<
  FilamentConfig,
  'layerHeightMm' | 'whiteLayers' | 'useGrayFilament' | 'grayLayers'
> &
  Partial<
    Pick<
      FilamentConfig,
      'orientation' | 'baseLayers' | 'initialLayerHeightMm' | 'variableLayerHeights' | 'earlyLayerHeightMm' | 'backingLayerHeightMm'
    >
  >;

/**
 * Compute exact cumulative Z layer boundaries accounting for:
 * - explicit `initialLayerHeightMm` (Layer 1 in Bambu Studio)
 * - optional `variableLayerHeights` (finer early bleed layers 2..4 + thicker opaque backing layers)
 */
export function getLayerHeightSchedule(config: ScheduleConfig): LayerHeightSchedule {
  const totalDetail = getTotalDetailLayers(config);
  const backingLayers = Math.max(2, config.baseLayers ?? 6);
  const orientation = config.orientation ?? 'face-down';
  const detailLayerHeightMm = Math.max(0.04, config.layerHeightMm);
  const initialLayerHeightMm = Math.max(0.04, config.initialLayerHeightMm ?? detailLayerHeightMm);
  const variable = Boolean(config.variableLayerHeights);
  const earlyLayerHeightMm = Math.max(0.04, config.earlyLayerHeightMm ?? 0.06);
  const backingLayerHeightMm = variable
    ? Math.max(0.08, config.backingLayerHeightMm ?? 0.2)
    : detailLayerHeightMm;

  const detailThicknesses: number[] = [];
  const detailZBoundaries: number[] = [0];
  let acc = 0;
  for (let k = 1; k <= totalDetail; k++) {
    let h = detailLayerHeightMm;
    if (k === 1) {
      h = initialLayerHeightMm;
    } else if (variable && k <= 4) {
      h = earlyLayerHeightMm;
    }
    detailThicknesses.push(h);
    acc = Math.round((acc + h) * 10000) / 10000;
    detailZBoundaries.push(acc);
  }
  const detailZMm = detailZBoundaries[totalDetail] ?? 0;
  const backingZMm = Math.round(backingLayers * backingLayerHeightMm * 10000) / 10000;
  const totalZMm = Math.round((detailZMm + backingZMm) * 10000) / 10000;

  // Build ordered bottom-to-top per-layer thicknesses for voxel meshes / Bambu ranges
  const layerThicknesses: number[] =
    orientation === 'face-down'
      ? [
          ...detailThicknesses,
          ...Array.from({ length: backingLayers }, () => backingLayerHeightMm),
        ]
      : [
          ...Array.from({ length: backingLayers }, () => backingLayerHeightMm),
          ...detailThicknesses,
        ];

  const allZLevels: number[] = [0];
  let z = 0;
  for (const h of layerThicknesses) {
    z = Math.round((z + h) * 10000) / 10000;
    allZLevels.push(z);
  }

  // Merge contiguous Z intervals (skipping Layer 1 since initial_layer_print_height handles it)
  const heightRanges: Array<{ minZ: number; maxZ: number; layerHeightMm: number }> = [];
  for (let i = 1; i < layerThicknesses.length; i++) {
    const h = layerThicknesses[i];
    if (Math.abs(h - detailLayerHeightMm) < 1e-4) continue;
    const minZ = allZLevels[i];
    const maxZ = allZLevels[i + 1];
    const last = heightRanges[heightRanges.length - 1];
    if (last && Math.abs(last.layerHeightMm - h) < 1e-4 && Math.abs(last.maxZ - minZ) < 1e-4) {
      last.maxZ = maxZ;
    } else {
      heightRanges.push({ minZ, maxZ, layerHeightMm: h });
    }
  }

  return {
    initialLayerHeightMm,
    detailLayerHeightMm,
    earlyLayerHeightMm,
    backingLayerHeightMm,
    detailZBoundaries,
    detailZMm,
    backingZMm,
    totalZMm,
    allZLevels,
    heightRanges,
  };
}

/**
 * Compute theoretical Beer-Lambert two-pass reflectance curve.
 * Returns perceived sRGB brightness in [0..1] for each layer step 0..totalSteps.
 *
 * Model:
 * Light penetrates thickness `t` of filament with transmission distance `TD`
 * (where ~63%–90% attenuation happens per TD; using standard TD half-distance
 * k = ln(10)/TD gives intuitive results matching HueForge-style TD values).
 * With two-pass attenuation, fraction of light reaching and reflecting from
 * the backing layer is T^2 = exp(-2 * k * t).
 */
export function computeTheoreticalCurve(
  config: Pick<FilamentConfig, 'layerHeightMm' | 'whiteLayers' | 'whiteTDMm' | 'useGrayFilament' | 'grayLayers' | 'grayTDMm'> &
    Partial<Pick<FilamentConfig, 'initialLayerHeightMm' | 'variableLayerHeights' | 'earlyLayerHeightMm' | 'backingLayerHeightMm'>>
): number[] {
  const totalSteps = getTotalDetailLayers(config);
  const schedule = getLayerHeightSchedule(config);
  const blackRefl = 0.025; // Typical matte/gloss black PLA reflectance
  const grayRefl = 0.32;   // Typical mid-gray PLA reflectance
  const whiteRefl = 0.94;  // Typical bright white PLA reflectance

  const curve: number[] = [];

  for (let step = 0; step <= totalSteps; step++) {
    if (step === 0) {
      curve.push(linearToSrgb(blackRefl));
      continue;
    }

    let refl = blackRefl;

    if (!config.useGrayFilament || config.grayLayers <= 0) {
      const t = schedule.detailZBoundaries[step] ?? step * config.layerHeightMm;
      const td = Math.max(0.2, config.whiteTDMm);
      const k = 2.302585 / td; // ln(10) / TD
      const trans = Math.exp(-k * t);
      const twoPass = trans * trans;
      refl = whiteRefl * (1 - twoPass) + blackRefl * twoPass;
    } else {
      const gLayers = config.grayLayers;
      if (step <= gLayers) {
        // Black -> Gray region
        const tG = schedule.detailZBoundaries[step] ?? step * config.layerHeightMm;
        const tdG = Math.max(0.2, config.grayTDMm);
        const kG = 2.302585 / tdG;
        const transG = Math.exp(-kG * tG);
        const twoPassG = transG * transG;
        refl = grayRefl * (1 - twoPassG) + blackRefl * twoPassG;
      } else {
        // Effective backing reflectance after full gray layers
        const tG = schedule.detailZBoundaries[gLayers] ?? gLayers * config.layerHeightMm;
        const tdG = Math.max(0.2, config.grayTDMm);
        const kG = 2.302585 / tdG;
        const transG = Math.exp(-kG * tG);
        const twoPassG = transG * transG;
        const backingRefl = grayRefl * (1 - twoPassG) + blackRefl * twoPassG;

        // White layered over gray backing
        const tW = Math.max(0, (schedule.detailZBoundaries[step] ?? 0) - tG);
        const tdW = Math.max(0.2, config.whiteTDMm);
        const kW = 2.302585 / tdW;
        const transW = Math.exp(-kW * tW);
        const twoPassW = transW * transW;
        refl = whiteRefl * (1 - twoPassW) + backingRefl * twoPassW;
      }
    }

    curve.push(linearToSrgb(refl));
  }

  return normalizeCurveMonotonic(curve);
}

/**
 * Clamp and enforce non-decreasing order on a brightness curve.
 */
export function normalizeCurveMonotonic(steps: number[]): number[] {
  if (steps.length === 0) return [0, 1];
  const out: number[] = [];
  let prev = 0;
  for (let i = 0; i < steps.length; i++) {
    const val = Math.max(0, Math.min(1, Number.isFinite(steps[i]) ? steps[i] : prev));
    const clamped = i === 0 ? val : Math.max(prev, val);
    out.push(clamped);
    prev = clamped;
  }
  return out;
}

/**
 * Resample a measured curve array to match a target number of steps (`totalSteps + 1`).
 */
export function resampleCurve(steps: number[], targetLength: number): number[] {
  if (targetLength <= 1) return [0];
  if (steps.length === 0) {
    return Array.from({ length: targetLength }, (_, i) => i / (targetLength - 1));
  }
  if (steps.length === targetLength) return normalizeCurveMonotonic(steps);

  const src = normalizeCurveMonotonic(steps);
  const out: number[] = [];
  for (let i = 0; i < targetLength; i++) {
    const t = (i / (targetLength - 1)) * (src.length - 1);
    const lo = Math.floor(t);
    const hi = Math.min(src.length - 1, lo + 1);
    const frac = t - lo;
    out.push(src[lo] * (1 - frac) + src[hi] * frac);
  }
  return normalizeCurveMonotonic(out);
}

/**
 * Compute theoretical Beer-Lambert two-pass reflectance curve for **White on Gray**
 * across `detailZBoundaries` (starting from mid-gray PLA reflectance `0.28`).
 */
export function computeTheoreticalWhiteOnGrayCurve(
  config: Pick<FilamentConfig, 'layerHeightMm' | 'whiteLayers' | 'whiteTDMm' | 'useGrayFilament' | 'grayLayers' | 'grayTDMm'> &
    Partial<Pick<FilamentConfig, 'initialLayerHeightMm' | 'variableLayerHeights' | 'earlyLayerHeightMm' | 'backingLayerHeightMm'>>
): number[] {
  const totalSteps = config.whiteLayers;
  const schedule = getLayerHeightSchedule(config);
  const grayRefl = 0.28;
  const whiteRefl = 0.94;
  const td = Math.max(0.2, config.whiteTDMm);
  const k = 2.302585 / td;

  const curve: number[] = [];
  for (let step = 0; step <= totalSteps; step++) {
    if (step === 0) {
      curve.push(linearToSrgb(grayRefl));
      continue;
    }
    const t = schedule.detailZBoundaries[step] ?? step * config.layerHeightMm;
    const trans = Math.exp(-k * t);
    const twoPass = trans * trans;
    const refl = whiteRefl * (1 - twoPass) + grayRefl * twoPass;
    curve.push(linearToSrgb(refl));
  }
  return normalizeCurveMonotonic(curve);
}

/**
 * Compute theoretical Beer-Lambert two-pass reflectance curve for any
 * `(foreground, background)` filament pair across `detailZBoundaries`.
 */
export function computeTheoreticalPairCurve(
  config: Pick<FilamentConfig, 'layerHeightMm' | 'whiteLayers' | 'whiteTDMm' | 'useGrayFilament' | 'grayLayers' | 'grayTDMm'> &
    Partial<Pick<FilamentConfig, 'initialLayerHeightMm' | 'variableLayerHeights' | 'earlyLayerHeightMm' | 'backingLayerHeightMm'>>,
  foreground: FilamentColorId,
  background: FilamentColorId
): number[] {
  const reflMap: Record<FilamentColorId, number> = {
    black: 0.025,
    gray: 0.28,
    white: 0.94,
  };
  const fgRefl = reflMap[foreground];
  const bgRefl = reflMap[background];
  const td = Math.max(0.2, foreground === 'gray' ? config.grayTDMm : foreground === 'black' ? 0.6 : config.whiteTDMm);
  const k = 2.302585 / td;
  const schedule = getLayerHeightSchedule(config);
  const totalSteps = config.whiteLayers;

  const curve: number[] = [];
  for (let step = 0; step <= totalSteps; step++) {
    if (step === 0 || foreground === background) {
      curve.push(linearToSrgb(bgRefl));
      continue;
    }
    const t = schedule.detailZBoundaries[step] ?? step * config.layerHeightMm;
    const trans = Math.exp(-k * t);
    const twoPass = trans * trans;
    const refl = fgRefl * (1 - twoPass) + bgRefl * twoPass;
    curve.push(Math.max(0, Math.min(1, linearToSrgb(refl))));
  }
  return curve;
}

/**
 * Return the active White-on-Black brightness curve (sRGB [0..1] per step 0..whiteLayers).
 */
export function getActiveCurve(config: FilamentConfig): number[] {
  const totalSteps = config.whiteLayers;
  if (config.calibrationMode === 'measured' && config.measuredSteps.length >= 2) {
    return resampleCurve(config.measuredSteps, totalSteps + 1);
  }
  return computeTheoreticalCurve(config);
}

/**
 * Return the active White-on-Gray brightness curve (sRGB [0..1] per step 0..whiteLayers).
 */
export function getActiveWhiteOnGrayCurve(config: FilamentConfig): number[] {
  const totalSteps = config.whiteLayers;
  if (config.measuredGraySteps && config.measuredGraySteps.length >= 2) {
    return resampleCurve(config.measuredGraySteps, totalSteps + 1);
  }
  return computeTheoreticalWhiteOnGrayCurve(config);
}

export function parseRampPairKey(key: RampPairKey): {
  foreground: FilamentColorId;
  background: FilamentColorId;
} {
  const [fg, bg] = key.split('-on-') as [FilamentColorId, FilamentColorId];
  return { foreground: fg, background: bg };
}

export function getActiveRampKeys(config: FilamentConfig): RampPairKey[] {
  if (config.activeRamps && config.activeRamps.length > 0) {
    return config.activeRamps;
  }
  return config.useGrayFilament ? ['white-on-black', 'white-on-gray'] : ['white-on-black'];
}

export function paletteUsesGray(config: FilamentConfig): boolean {
  return getActiveRampKeys(config).some((k) => k.includes('gray'));
}

export function toggleActiveRampKey(
  config: FilamentConfig,
  key: RampPairKey
): Pick<FilamentConfig, 'activeRamps' | 'useGrayFilament'> {
  const activeKeys = getActiveRampKeys(config);
  const isOn = activeKeys.includes(key);
  const next: RampPairKey[] = isOn
    ? activeKeys.length > 1
      ? activeKeys.filter((k) => k !== key)
      : activeKeys
    : [...activeKeys, key];
  return {
    activeRamps: next,
    useGrayFilament: next.some((k) => k.includes('gray')),
  };
}

export function setGrayFilamentEnabled(
  config: FilamentConfig,
  enabled: boolean
): Pick<FilamentConfig, 'activeRamps' | 'useGrayFilament'> {
  const activeKeys = getActiveRampKeys(config);
  if (enabled) {
    const next: RampPairKey[] = activeKeys.some((k) => k.includes('gray'))
      ? activeKeys
      : [...activeKeys, 'white-on-gray'];
    return {
      activeRamps: next,
      useGrayFilament: true,
    };
  }
  const nonGray = activeKeys.filter((k) => !k.includes('gray'));
  const next: RampPairKey[] = nonGray.length > 0 ? nonGray : ['white-on-black'];
  return {
    activeRamps: next,
    useGrayFilament: false,
  };
}

export function getRampCurve(config: FilamentConfig, key: RampPairKey): number[] {
  const totalSteps = config.whiteLayers;
  const fromMap = config.calibratedRamps?.[key];
  if (fromMap && fromMap.length >= 2) {
    return resampleCurve(fromMap, totalSteps + 1);
  }
  if (key === 'white-on-black' && config.calibrationMode === 'measured' && config.measuredSteps.length >= 2) {
    return resampleCurve(config.measuredSteps, totalSteps + 1);
  }
  if (key === 'white-on-gray' && config.measuredGraySteps && config.measuredGraySteps.length >= 2) {
    return resampleCurve(config.measuredGraySteps, totalSteps + 1);
  }
  if (
    key === 'gray-on-black' &&
    config.measuredGrayOnBlackSteps &&
    config.measuredGrayOnBlackSteps.length >= 2
  ) {
    return resampleCurve(config.measuredGrayOnBlackSteps, totalSteps + 1);
  }
  const { foreground, background } = parseRampPairKey(key);
  return computeTheoreticalPairCurve(config, foreground, background);
}

export interface DualBackingEntry {
  foreground: FilamentColorId;
  background: FilamentColorId;
  layers: number;
  pairKey: RampPairKey;
  backing: 'black' | 'gray'; // backward-compat alias
  whiteLayers: number; // backward-compat alias
  brightness: number; // sRGB [0..1]
}

/**
 * Merge all active calibration palettes into one sorted ramp so every pixel
 * can pick the nearest real printable tone across all active filament pairs.
 */
export function buildDualBackingPalette(config: FilamentConfig): DualBackingEntry[] {
  const activeKeys = getActiveRampKeys(config);
  const hasWhiteOnBlack = activeKeys.includes('white-on-black');
  const entries: DualBackingEntry[] = [];

  for (const key of activeKeys) {
    const { foreground, background } = parseRampPairKey(key);
    const curve = getRampCurve(config, key);
    const maxIdx =
      key === 'white-on-gray' && hasWhiteOnBlack
        ? Math.max(0, config.whiteLayers - 1)
        : config.whiteLayers;
    for (let layers = 0; layers <= maxIdx && layers < curve.length; layers++) {
      entries.push({
        foreground,
        background,
        layers,
        pairKey: key,
        backing: background === 'gray' ? 'gray' : 'black',
        whiteLayers: layers,
        brightness: curve[layers],
      });
    }
  }

  entries.sort((a, b) => {
    if (Math.abs(a.brightness - b.brightness) > 1e-6) return a.brightness - b.brightness;
    if (a.pairKey !== b.pairKey) {
      if (a.pairKey === 'white-on-black') return -1;
      if (b.pairKey === 'white-on-black') return 1;
    }
    return a.layers - b.layers;
  });

  return entries;
}

/**
 * Map artwork luminance [0..1] linearly across the combined palette's real
 * dynamic range `[palette[0].brightness .. palette[N].brightness]` and return
 * the nearest `(foreground, background, layers)` entry.
 */
export function luminanceToPaletteEntry(lum: number, palette: DualBackingEntry[]): DualBackingEntry {
  if (palette.length === 0) {
    return {
      foreground: 'white',
      background: 'black',
      layers: 0,
      pairKey: 'white-on-black',
      backing: 'black',
      whiteLayers: 0,
      brightness: 0,
    };
  }
  if (palette.length === 1) return palette[0];
  const clamped = Math.max(0, Math.min(1, lum));
  const minB = palette[0].brightness;
  const maxB = palette[palette.length - 1].brightness;
  const target = minB + clamped * (maxB - minB);

  let best = palette[0];
  let bestDist = Infinity;
  for (const entry of palette) {
    const dist = Math.abs(entry.brightness - target);
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }
  return best;
}

/**
 * Inverse lookup: given desired grayscale luminance [0..1], return the discrete
 * layer step index 0..(curve.length - 1) whose calibrated brightness is closest.
 * Maps artwork [0..1] linearly across the filament's real measured dynamic range
 * `[curve[0] .. curve[N]]` so A4-referenced curves (e.g. 28%..82%) never crush
 * shadows or clip highlights.
 */
export function luminanceToLayer(lum: number, curve: number[]): number {
  const clamped = Math.max(0, Math.min(1, lum));
  if (curve.length <= 1) return 0;
  const minC = curve[0];
  const maxC = curve[curve.length - 1];
  const spanC = maxC - minC;
  if (spanC < 1e-6) return 0;
  const target = minC + clamped * spanC;
  if (clamped <= 0) return 0;
  if (clamped >= 1) return curve.length - 1;

  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < curve.length; i++) {
    const dist = Math.abs(curve[i] - target);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Continuous inverse lookup: given desired grayscale luminance [0..1], return a
 * smooth floating-point layer position in [0 .. curve.length - 1] by linearly
 * interpolating between adjacent calibrated curve steps across `[curve[0] .. curve[N]]`.
 * Used for smooth Marching-Squares contour edges and non-pixelated slopes.
 */
export function luminanceToContinuousLayer(lum: number, curve: number[]): number {
  const clamped = Math.max(0, Math.min(1, lum));
  if (curve.length <= 1) return 0;
  const minC = curve[0];
  const maxC = curve[curve.length - 1];
  const spanC = maxC - minC;
  if (spanC < 1e-6) return 0;
  const target = minC + clamped * spanC;
  if (clamped <= 0) return 0;
  if (clamped >= 1) return curve.length - 1;

  for (let i = 0; i < curve.length - 1; i++) {
    const lo = curve[i];
    const hi = curve[i + 1];
    if (target >= lo && target <= hi) {
      const span = hi - lo;
      if (span < 1e-6) return i;
      return i + (target - lo) / span;
    }
  }
  return curve.length - 1;
}

/**
 * Sample average grayscale brightness at `stepCount` evenly spaced patches
 * along a line from (x1, y1) to (x2, y2) on a calibration swatch photo.
 * Coordinates are in image pixel space. Normalized linearly from min..max
 * onto [0.05..0.98] or raw [0..1] if already spanning well.
 */
export function samplePhotoAlongLine(
  imageData: ImageData,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  stepCount: number
): number[] {
  const { width, height, data } = imageData;
  const count = Math.max(2, stepCount);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lineLen = Math.hypot(dx, dy);
  const patchRadius = Math.max(2, Math.min(12, Math.round(lineLen / (count * 5))));

  const raw: number[] = [];

  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const cx = Math.round(x1 + dx * t);
    const cy = Math.round(y1 + dy * t);

    let sum = 0;
    let n = 0;
    for (let oy = -patchRadius; oy <= patchRadius; oy++) {
      const py = cy + oy;
      if (py < 0 || py >= height) continue;
      for (let ox = -patchRadius; ox <= patchRadius; ox++) {
        const px = cx + ox;
        if (px < 0 || px >= width) continue;
        const idx = (py * width + px) * 4;
        const r = data[idx] / 255;
        const g = data[idx + 1] / 255;
        const b = data[idx + 2] / 255;
        sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        n++;
      }
    }
    raw.push(n > 0 ? sum / n : i / (count - 1));
  }

  // Normalize relative to the sampled black (step 0) and white (step N-1)
  // so lighting exposure in the phone photo doesn't skew the tone ramp.
  const minVal = raw[0];
  const maxVal = raw[raw.length - 1];
  const span = maxVal - minVal;

  if (Math.abs(span) < 0.02) {
    return normalizeCurveMonotonic(raw);
  }

  const normalized = raw.map((v) => {
    const u = (v - minVal) / span;
    return Math.max(0, Math.min(1, u * 0.94 + 0.03));
  });

  return normalizeCurveMonotonic(normalized);
}

export interface A4SampleResult {
  curve: number[];
  lightingDriftPct: number;
  maxReflectancePct: number;
  paperSamplesLinear: number[];
}

function readPatchLinearLum(
  imageData: ImageData,
  cx: number,
  cy: number,
  radius: number
): number {
  const { width, height, data } = imageData;
  const rx = Math.round(cx);
  const ry = Math.round(cy);
  let sum = 0;
  let n = 0;
  for (let oy = -radius; oy <= radius; oy++) {
    const py = ry + oy;
    if (py < 0 || py >= height) continue;
    for (let ox = -radius; ox <= radius; ox++) {
      const px = rx + ox;
      if (px < 0 || px >= width) continue;
      const idx = (py * width + px) * 4;
      const r = srgbToLinear(data[idx] / 255);
      const g = srgbToLinear(data[idx + 1] / 255);
      const b = srgbToLinear(data[idx + 2] / 255);
      sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      n++;
    }
  }
  return n > 0 ? sum / n : 0;
}

/**
 * Sample a printed calibration swatch resting flat on a white sheet of A4 paper.
 *
 * Samples the white A4 paper at `+paperOffsetPx` and `-paperOffsetPx` perpendicular
 * to each swatch step in LINEAR light space, then divides `L_swatch(i) / L_paper(i)`
 * to cancel out uneven desk lamp gradients, shadows, and phone camera exposure.
 */
export function samplePhotoWithA4Reference(
  imageData: ImageData,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  stepCount: number,
  paperOffsetFraction = 0.18
): A4SampleResult {
  const count = Math.max(2, stepCount);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lineLen = Math.max(1, Math.hypot(dx, dy));
  const patchRadius = Math.max(2, Math.min(12, Math.round(lineLen / (count * 5))));

  // Unit perpendicular normal to the sampling line
  const nx = -dy / lineLen;
  const ny = dx / lineLen;
  const paperOffsetPx = Math.max(patchRadius * 2 + 4, lineLen * Math.max(0.06, Math.min(0.45, paperOffsetFraction)));

  const swatchLinear: number[] = [];
  const paperSamplesLinear: number[] = [];

  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const cx = x1 + dx * t;
    const cy = y1 + dy * t;

    const sLum = readPatchLinearLum(imageData, cx, cy, patchRadius);
    const pPlus = readPatchLinearLum(imageData, cx + nx * paperOffsetPx, cy + ny * paperOffsetPx, patchRadius);
    const pMinus = readPatchLinearLum(imageData, cx - nx * paperOffsetPx, cy - ny * paperOffsetPx, patchRadius);

    // Take the brighter side (or mean when both are similarly lit) to avoid cast shadows
    const pRef =
      pPlus > 0.05 && pMinus > 0.05
        ? Math.max(pPlus, pMinus) * 0.75 + Math.min(pPlus, pMinus) * 0.25
        : Math.max(pPlus, pMinus, 0.2);

    swatchLinear.push(sLum);
    paperSamplesLinear.push(Math.max(0.15, pRef));
  }

  const pMin = Math.min(...paperSamplesLinear);
  const pMax = Math.max(...paperSamplesLinear);
  const lightingDriftPct = pMax > 0.01 ? Math.round(((pMax - pMin) / pMax) * 100) : 0;

  // True A4-referenced linear reflectance for each step
  const refl = swatchLinear.map((s, i) => Math.max(0, Math.min(1.0, s / paperSamplesLinear[i])));
  const maxRefl = refl[refl.length - 1] ?? 0.9;
  const maxReflectancePct = Math.round(Math.max(0, Math.min(1, maxRefl)) * 100);

  // Convert linear reflectance directly to perceived sRGB [0..1] and enforce monotonicity
  const srgbCurve = refl.map((r) => Math.max(0, Math.min(1, linearToSrgb(r))));
  return {
    curve: normalizeCurveMonotonic(srgbCurve),
    lightingDriftPct,
    maxReflectancePct,
    paperSamplesLinear,
  };
}

/** Save calibrated profile to localStorage. */
export function saveCalibrationProfile(profile: CalibrationProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors
  }
}

/** Load calibrated profile from localStorage. */
export function loadCalibrationProfile(): CalibrationProfile | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CalibrationProfile;
    if (!parsed || !Array.isArray(parsed.measuredSteps)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Clear saved calibration profile. */
export function clearCalibrationProfile(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}

const SAVED_PALETTES_KEY = 'panelforge_saved_palettes_v1';

/** Load all named saved palettes from localStorage. */
export function loadSavedPalettes(): CalibrationProfile[] {
  try {
    const raw = localStorage.getItem(SAVED_PALETTES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CalibrationProfile =>
        Boolean(item && typeof item.name === 'string' && Array.isArray(item.measuredSteps))
    );
  } catch {
    return [];
  }
}

/** Save or update a named palette in localStorage and return the updated list. */
export function upsertSavedPalette(profile: CalibrationProfile): CalibrationProfile[] {
  const key = profile.name.trim().toLowerCase();
  const existing = loadSavedPalettes().filter((p) => p.name.trim().toLowerCase() !== key);
  const next = [profile, ...existing];
  try {
    localStorage.setItem(SAVED_PALETTES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

/** Delete a named palette from localStorage and return the updated list. */
export function deleteSavedPalette(name: string): CalibrationProfile[] {
  const key = name.trim().toLowerCase();
  const next = loadSavedPalettes().filter((p) => p.name.trim().toLowerCase() !== key);
  try {
    localStorage.setItem(SAVED_PALETTES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

/** Serialize a CalibrationProfile to a portable `.json` palette file string. */
export function buildPaletteJson(profile: CalibrationProfile): string {
  return JSON.stringify(
    {
      version: 1,
      kind: 'panelforge-palette',
      profile,
    },
    null,
    2
  );
}

/** Parse and validate an imported `.json` palette file string. */
export function parsePaletteJson(jsonText: string): CalibrationProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid palette JSON file.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid palette format.');
  }
  const obj = parsed as { kind?: string; profile?: unknown };
  const candidate = (obj.kind === 'panelforge-palette' && obj.profile ? obj.profile : parsed) as Partial<CalibrationProfile>;

  if (!candidate || typeof candidate.name !== 'string' || !candidate.name.trim()) {
    throw new Error('Palette JSON is missing a valid name.');
  }
  const hasSteps = Array.isArray(candidate.measuredSteps) && candidate.measuredSteps.length >= 2;
  const hasRamps =
    candidate.calibratedRamps &&
    typeof candidate.calibratedRamps === 'object' &&
    Object.keys(candidate.calibratedRamps).length > 0;
  if (!hasSteps && !hasRamps) {
    throw new Error('Palette JSON is missing calibrated step arrays.');
  }

  return {
    name: candidate.name.trim(),
    layerHeightMm: Number(candidate.layerHeightMm) || 0.08,
    initialLayerHeightMm: candidate.initialLayerHeightMm ? Number(candidate.initialLayerHeightMm) : undefined,
    variableLayerHeights:
      typeof candidate.variableLayerHeights === 'boolean' ? candidate.variableLayerHeights : undefined,
    earlyLayerHeightMm: candidate.earlyLayerHeightMm ? Number(candidate.earlyLayerHeightMm) : undefined,
    backingLayerHeightMm: candidate.backingLayerHeightMm ? Number(candidate.backingLayerHeightMm) : undefined,
    whiteLayers: Number(candidate.whiteLayers) || 10,
    whiteTDMm: Number(candidate.whiteTDMm) || 4.5,
    measuredSteps: Array.isArray(candidate.measuredSteps) ? candidate.measuredSteps : [],
    measuredGraySteps: Array.isArray(candidate.measuredGraySteps) ? candidate.measuredGraySteps : undefined,
    measuredGrayOnBlackSteps: Array.isArray(candidate.measuredGrayOnBlackSteps)
      ? candidate.measuredGrayOnBlackSteps
      : undefined,
    calibratedRamps: candidate.calibratedRamps,
    activeRamps: Array.isArray(candidate.activeRamps) ? candidate.activeRamps : undefined,
    calibrationMode: candidate.calibrationMode === 'td' ? 'td' : 'measured',
    updatedAt: Number(candidate.updatedAt) || Date.now(),
  };
}
