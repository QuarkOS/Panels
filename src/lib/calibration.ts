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

const STORAGE_KEY = 'panel_calibration_profile_v1';
const LEGACY_STORAGE_KEY = 'panelforge_calibration_profile_v1';

/** Convert linear reflectance [0..1] to sRGB [0..1]. */
export function linearToSrgb(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  if (c <= 0.0031308) {
    return 12.92 * c;
  }
  return 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** Convert sRGB [0..1] to linear reflectance [0..1]. */
function srgbToLinear(srgb: number): number {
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
  const safeFinite = (v: number | undefined, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const totalDetail = getTotalDetailLayers(config);
  const backingLayers = Math.max(2, Math.round(safeFinite(config.baseLayers, 6)));
  const orientation = config.orientation ?? 'face-down';
  const detailLayerHeightMm = Math.max(0.04, safeFinite(config.layerHeightMm, 0.08));
  const initialLayerHeightMm = Math.max(
    0.04,
    safeFinite(config.initialLayerHeightMm, detailLayerHeightMm)
  );
  const variable = Boolean(config.variableLayerHeights);
  const earlyLayerHeightMm = Math.max(0.04, safeFinite(config.earlyLayerHeightMm, 0.06));
  const backingLayerHeightMm = variable
    ? Math.max(0.08, safeFinite(config.backingLayerHeightMm, 0.2))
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

export const ALL_RAMP_PAIR_KEYS: readonly RampPairKey[] = [
  'white-on-gray',
  'gray-on-black',
  'white-on-black',
  'gray-on-white',
  'black-on-white',
  'black-on-gray',
];

export const RAMP_PAIR_LABELS: Record<RampPairKey, { full: string; short: string }> = {
  'white-on-gray': { full: 'White on Gray', short: 'W / Gray' },
  'gray-on-black': { full: 'Gray on Black', short: 'G / Black' },
  'white-on-black': { full: 'White on Black', short: 'W / Black' },
  'gray-on-white': { full: 'Gray on White', short: 'G / White' },
  'black-on-white': { full: 'Black on White', short: 'B / White' },
  'black-on-gray': { full: 'Black on Gray', short: 'B / Gray' },
};

export function isDescendingRampPair(key: RampPairKey): boolean {
  return key === 'gray-on-white' || key === 'black-on-white' || key === 'black-on-gray';
}

/**
 * Clamp and enforce monotonic order on a brightness curve.
 * Defaults to ascending (non-decreasing) for light-on-dark ramps; pass `'descending'`
 * for dark-on-light ramps such as black-on-white, black-on-gray, and gray-on-white.
 */
export function normalizeCurveMonotonic(
  steps: number[],
  direction: 'ascending' | 'descending' = 'ascending'
): number[] {
  if (steps.length === 0) return direction === 'descending' ? [1, 0] : [0, 1];
  const out: number[] = [];
  let prev = direction === 'descending' ? 1 : 0;
  for (let i = 0; i < steps.length; i++) {
    const val = Math.max(0, Math.min(1, Number.isFinite(steps[i]) ? steps[i] : prev));
    const clamped =
      i === 0 ? val : direction === 'descending' ? Math.min(prev, val) : Math.max(prev, val);
    out.push(clamped);
    prev = clamped;
  }
  return out;
}

/**
 * Resample a measured curve array to match a target number of steps (`totalSteps + 1`).
 */
export function resampleCurve(
  steps: number[],
  targetLength: number,
  direction?: 'ascending' | 'descending'
): number[] {
  const effectiveDirection: 'ascending' | 'descending' =
    direction ??
    (steps.length >= 2 && steps[steps.length - 1] < steps[0] ? 'descending' : 'ascending');
  if (targetLength <= 1) return [effectiveDirection === 'descending' ? 1 : 0];
  if (steps.length === 0) {
    return Array.from({ length: targetLength }, (_, i) =>
      effectiveDirection === 'descending'
        ? 1 - i / (targetLength - 1)
        : i / (targetLength - 1)
    );
  }
  if (steps.length === targetLength) return normalizeCurveMonotonic(steps, effectiveDirection);

  const src = normalizeCurveMonotonic(steps, effectiveDirection);
  const out: number[] = [];
  for (let i = 0; i < targetLength; i++) {
    const t = (i / (targetLength - 1)) * (src.length - 1);
    const lo = Math.floor(t);
    const hi = Math.min(src.length - 1, lo + 1);
    const frac = t - lo;
    out.push(src[lo] * (1 - frac) + src[hi] * frac);
  }
  return normalizeCurveMonotonic(out, effectiveDirection);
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
  const dir = isDescendingRampPair(key) ? 'descending' : 'ascending';
  const fromMap = config.calibratedRamps?.[key];
  if (fromMap && fromMap.length >= 2) {
    return resampleCurve(fromMap, totalSteps + 1, dir);
  }
  if (key === 'white-on-black' && config.calibrationMode === 'measured' && config.measuredSteps.length >= 2) {
    return resampleCurve(config.measuredSteps, totalSteps + 1, 'ascending');
  }
  if (key === 'white-on-gray' && config.measuredGraySteps && config.measuredGraySteps.length >= 2) {
    return resampleCurve(config.measuredGraySteps, totalSteps + 1, 'ascending');
  }
  if (
    key === 'gray-on-black' &&
    config.measuredGrayOnBlackSteps &&
    config.measuredGrayOnBlackSteps.length >= 2
  ) {
    return resampleCurve(config.measuredGrayOnBlackSteps, totalSteps + 1, 'ascending');
  }
  const { foreground, background } = parseRampPairKey(key);
  return computeTheoreticalPairCurve(config, foreground, background);
}

export interface DualBackingEntry {
  foreground: FilamentColorId;
  background: FilamentColorId;
  layers: number;
  pairKey: RampPairKey;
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
function mapLuminanceToCurveTarget(
  lum: number,
  curve: number[]
): { kind: 'edge'; value: number } | { kind: 'target'; value: number } {
  const clamped = Math.max(0, Math.min(1, lum));
  if (curve.length <= 1) return { kind: 'edge', value: 0 };
  const minC = curve[0];
  const maxC = curve[curve.length - 1];
  const spanC = maxC - minC;
  if (spanC < 1e-6) return { kind: 'edge', value: 0 };
  if (clamped <= 0) return { kind: 'edge', value: 0 };
  if (clamped >= 1) return { kind: 'edge', value: curve.length - 1 };
  return { kind: 'target', value: minC + clamped * spanC };
}

export function luminanceToLayer(lum: number, curve: number[]): number {
  const mapped = mapLuminanceToCurveTarget(lum, curve);
  if (mapped.kind === 'edge') return mapped.value;
  const target = mapped.value;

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
  const mapped = mapLuminanceToCurveTarget(lum, curve);
  if (mapped.kind === 'edge') return mapped.value;
  const target = mapped.value;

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
  stepCount: number,
  direction?: 'ascending' | 'descending'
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

  const effectiveDirection: 'ascending' | 'descending' =
    direction ?? (raw[raw.length - 1] < raw[0] ? 'descending' : 'ascending');

  // Normalize relative to the sampled endpoints so lighting exposure in the phone photo
  // doesn't skew the tone ramp, preserving ascending vs descending ramp polarity.
  const loVal = effectiveDirection === 'descending' ? raw[raw.length - 1] : raw[0];
  const hiVal = effectiveDirection === 'descending' ? raw[0] : raw[raw.length - 1];
  const span = hiVal - loVal;

  if (Math.abs(span) < 0.02) {
    return normalizeCurveMonotonic(raw, effectiveDirection);
  }

  const normalized = raw.map((v) => {
    const u = (v - loVal) / span;
    return Math.max(0, Math.min(1, u * 0.94 + 0.03));
  });

  return normalizeCurveMonotonic(normalized, effectiveDirection);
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
  paperOffsetFraction = 0.18,
  direction?: 'ascending' | 'descending'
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
  const maxRefl = refl.length > 0 ? Math.max(...refl) : 0.9;
  const maxReflectancePct = Math.round(Math.max(0, Math.min(1, maxRefl)) * 100);

  // Convert linear reflectance directly to perceived sRGB [0..1] and enforce monotonicity
  const srgbCurve = refl.map((r) => Math.max(0, Math.min(1, linearToSrgb(r))));
  const effectiveDirection: 'ascending' | 'descending' =
    direction ?? (srgbCurve[srgbCurve.length - 1] < srgbCurve[0] ? 'descending' : 'ascending');
  return {
    curve: normalizeCurveMonotonic(srgbCurve, effectiveDirection),
    lightingDriftPct,
    maxReflectancePct,
    paperSamplesLinear,
  };
}

/** Save calibrated profile to localStorage. */
export function saveCalibrationProfile(profile: CalibrationProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore storage quota errors
  }
}

/** Load calibrated profile from localStorage (migrating legacy key if present). */
export function loadCalibrationProfile(): CalibrationProfile | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw) as CalibrationProfile;
      if (!parsed || !Array.isArray(parsed.measuredSteps)) return null;
      return parsed;
    }

    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!legacyRaw) return null;
    const parsed = JSON.parse(legacyRaw) as CalibrationProfile;
    if (!parsed || !Array.isArray(parsed.measuredSteps)) return null;

    try {
      localStorage.setItem(STORAGE_KEY, legacyRaw);
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // Ignore storage quota errors; legacy key remains intact as fallback
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Clear saved calibration profile. */
export function clearCalibrationProfile(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

const SAVED_PALETTES_KEY = 'panel_saved_palettes_v1';
const LEGACY_SAVED_PALETTES_KEY = 'panelforge_saved_palettes_v1';
const PALETTE_KIND = 'panel-palette';
const LEGACY_PALETTE_KIND = 'panelforge-palette';

/** Load all named saved palettes from localStorage (migrating legacy key if present). */
export function loadSavedPalettes(): CalibrationProfile[] {
  try {
    const raw = localStorage.getItem(SAVED_PALETTES_KEY);
    const isLegacy = raw === null;
    const effectiveRaw = isLegacy ? localStorage.getItem(LEGACY_SAVED_PALETTES_KEY) : raw;
    if (!effectiveRaw) return [];
    const parsed = JSON.parse(effectiveRaw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (item): item is CalibrationProfile =>
        Boolean(item && typeof item.name === 'string' && Array.isArray(item.measuredSteps))
    );
    if (isLegacy) {
      try {
        localStorage.setItem(SAVED_PALETTES_KEY, JSON.stringify(valid));
        localStorage.removeItem(LEGACY_SAVED_PALETTES_KEY);
      } catch {
        // Ignore storage quota errors; legacy key remains intact as fallback
      }
    }
    return valid;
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
    localStorage.removeItem(LEGACY_SAVED_PALETTES_KEY);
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
    localStorage.removeItem(LEGACY_SAVED_PALETTES_KEY);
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
      kind: PALETTE_KIND,
      profile,
    },
    null,
    2
  );
}

const VALID_PALETTE_RAMP_KEYS: ReadonlySet<string> = new Set<RampPairKey>([
  'white-on-black',
  'white-on-gray',
  'gray-on-black',
  'black-on-white',
  'black-on-gray',
  'gray-on-white',
]);

function isPlainPaletteObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePaletteNumber(
  value: unknown,
  fallback: number,
  label: string,
  opts: { positive?: boolean; min?: number; max?: number } = {}
): number {
  if (value === undefined || value === null) return fallback;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid palette ${label}: must be a finite number.`);
  }
  if (opts.positive && num <= 0) {
    throw new Error(`Invalid palette ${label}: must be greater than zero.`);
  }
  if (opts.min !== undefined && num < opts.min) {
    throw new Error(`Invalid palette ${label}: must be at least ${opts.min}.`);
  }
  if (opts.max !== undefined && num > opts.max) {
    throw new Error(`Invalid palette ${label}: must be at most ${opts.max}.`);
  }
  return num;
}

function parseOptionalPaletteNumber(
  value: unknown,
  label: string,
  opts: { positive?: boolean; min?: number; max?: number } = {}
): number | undefined {
  if (value === undefined || value === null) return undefined;
  return parsePaletteNumber(value, 0, label, opts);
}

function parsePaletteStepArray(value: unknown, label: string): number[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid palette ${label}: must be an array of numbers.`);
  }
  if (value.length > 256) {
    throw new Error(`Invalid palette ${label}: exceeds maximum length.`);
  }
  return value.map((item) => {
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      throw new Error(`Invalid palette ${label}: entries must be finite numbers.`);
    }
    return item;
  });
}

/** Parse and validate an imported `.json` palette file string. */
export function parsePaletteJson(jsonText: string): CalibrationProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid palette JSON file.');
  }
  if (!isPlainPaletteObject(parsed)) {
    throw new Error('Invalid palette format.');
  }
  const obj = parsed as { kind?: unknown; profile?: unknown };
  const isPaletteEnvelope =
    (obj.kind === PALETTE_KIND || obj.kind === LEGACY_PALETTE_KIND) && obj.profile !== undefined;
  const rawCandidate = isPaletteEnvelope ? obj.profile : parsed;
  if (!isPlainPaletteObject(rawCandidate)) {
    throw new Error('Invalid palette profile object.');
  }
  const candidate = rawCandidate as Partial<CalibrationProfile>;

  if (typeof candidate.name !== 'string' || !candidate.name.trim()) {
    throw new Error('Palette JSON is missing a valid name.');
  }

  let measuredSteps: number[] = [];
  if (candidate.measuredSteps !== undefined) {
    measuredSteps = parsePaletteStepArray(candidate.measuredSteps, 'measuredSteps');
  }
  const measuredGraySteps =
    candidate.measuredGraySteps !== undefined
      ? parsePaletteStepArray(candidate.measuredGraySteps, 'measuredGraySteps')
      : undefined;
  const measuredGrayOnBlackSteps =
    candidate.measuredGrayOnBlackSteps !== undefined
      ? parsePaletteStepArray(candidate.measuredGrayOnBlackSteps, 'measuredGrayOnBlackSteps')
      : undefined;

  let calibratedRamps: Partial<Record<RampPairKey, number[]>> | undefined;
  if (candidate.calibratedRamps !== undefined) {
    if (!isPlainPaletteObject(candidate.calibratedRamps)) {
      throw new Error('Invalid palette calibratedRamps: must be an object.');
    }
    calibratedRamps = {};
    for (const [key, curve] of Object.entries(candidate.calibratedRamps)) {
      if (!VALID_PALETTE_RAMP_KEYS.has(key)) {
        throw new Error(`Invalid palette calibratedRamps key: ${key}.`);
      }
      if (curve !== undefined) {
        calibratedRamps[key as RampPairKey] = parsePaletteStepArray(curve, `calibratedRamps.${key}`);
      }
    }
  }

  let activeRamps: RampPairKey[] | undefined;
  if (candidate.activeRamps !== undefined) {
    if (!Array.isArray(candidate.activeRamps)) {
      throw new Error('Invalid palette activeRamps: must be an array.');
    }
    activeRamps = candidate.activeRamps.map((key) => {
      if (typeof key !== 'string' || !VALID_PALETTE_RAMP_KEYS.has(key)) {
        throw new Error(`Invalid palette activeRamps key: ${String(key)}.`);
      }
      return key as RampPairKey;
    });
  }

  const hasSteps = measuredSteps.length >= 2;
  const hasRamps =
    calibratedRamps !== undefined &&
    Object.values(calibratedRamps).some((arr) => Array.isArray(arr) && arr.length >= 2);
  if (!hasSteps && !hasRamps) {
    throw new Error('Palette JSON is missing calibrated step arrays.');
  }

  const layerHeightMm = parsePaletteNumber(candidate.layerHeightMm, 0.08, 'layerHeightMm', {
    positive: true,
    max: 2,
  });
  const initialLayerHeightMm = parseOptionalPaletteNumber(
    candidate.initialLayerHeightMm,
    'initialLayerHeightMm',
    { positive: true, max: 2 }
  );
  const earlyLayerHeightMm = parseOptionalPaletteNumber(
    candidate.earlyLayerHeightMm,
    'earlyLayerHeightMm',
    { positive: true, max: 2 }
  );
  const backingLayerHeightMm = parseOptionalPaletteNumber(
    candidate.backingLayerHeightMm,
    'backingLayerHeightMm',
    { positive: true, max: 2 }
  );
  const whiteLayers = Math.round(
    parsePaletteNumber(candidate.whiteLayers, 10, 'whiteLayers', { min: 0, max: 200 })
  );
  const whiteTDMm = parsePaletteNumber(candidate.whiteTDMm, 4.5, 'whiteTDMm', {
    positive: true,
    max: 100,
  });
  const updatedAt = parsePaletteNumber(candidate.updatedAt, Date.now(), 'updatedAt', { min: 0 });

  return {
    name: candidate.name.trim(),
    layerHeightMm,
    initialLayerHeightMm,
    variableLayerHeights:
      typeof candidate.variableLayerHeights === 'boolean'
        ? candidate.variableLayerHeights
        : undefined,
    earlyLayerHeightMm,
    backingLayerHeightMm,
    whiteLayers,
    whiteTDMm,
    measuredSteps,
    measuredGraySteps,
    measuredGrayOnBlackSteps,
    calibratedRamps,
    activeRamps,
    calibrationMode: candidate.calibrationMode === 'td' ? 'td' : 'measured',
    updatedAt,
  };
}
