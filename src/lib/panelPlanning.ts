import type {
  ConnectorStyle,
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  ProcessedPanel,
} from '../types';
import { getLayerHeightSchedule, paletteUsesGray } from './calibration';

export interface PanelSectionPlan {
  segCols: number;
  segRows: number;
  sectionCount: number; // segCols * segRows
  sectionWidthMm: number;
  sectionHeightMm: number;
  maxPlateSpanMm: number;
}

export const BAMBU_MAX_PLATES = 36;
export const DEFAULT_CONNECTOR_STYLE: ConnectorStyle = 'tab-hook';
export const DEFAULT_CONNECTOR_POCKET_DEPTH_MM = 2.2;
export const DEFAULT_CONNECTOR_PROUD_MM = 0.6;
export const CONNECTOR_MIN_BLACK_FLOOR_MM = 0.6;
export const DEFAULT_SEAM_SEARCH_WINDOW_MM = 10;
export const PLA_DENSITY_G_PER_MM3 = 0.00124;
export const TAB_PLATE_SHRINKAGE_PER_SIDE_MM = 0.075;
export const TAB_SLOT_DEPTH_MM = 3.0;
export const TAB_HOOK_PRONG_HEIGHT_MM = 2.4;
export const TAB_HOOK_WEDGE_STRAP_HEIGHT_MM = 0.6;
export const TAB_DOVETAIL_HEIGHT_MM = 2.8;

export function isConnectorEnabled(style: ConnectorStyle): boolean {
  return style !== 'none';
}

export function isTabConnectorStyle(style: ConnectorStyle): style is 'tab-hook' | 'tab-dovetail' {
  return style === 'tab-hook' || style === 'tab-dovetail';
}

/**
 * Compute 2D panel segmentation so every segment fits cleanly inside the build plate.
 * `sectionsPerPanel === 0` means Auto 2D fit to plate.
 * Manual `1..4` sets `segRows` explicitly while still splitting `segCols` if wider than plate.
 */
export function computePanelSections(
  panelHeightMm: number,
  plateWidthMm: number,
  plateHeightMm: number,
  panelWidthMm: number,
  sectionsPerPanel: number
): PanelSectionPlan {
  const usableW = Math.max(40, plateWidthMm - 16);
  const usableH = Math.max(40, plateHeightMm - 16);
  const maxPlateSpanMm = Math.max(usableW, usableH);

  let segCols: number;
  let segRows: number;

  if (sectionsPerPanel <= 0) {
    const colsA = Math.max(1, Math.ceil(panelWidthMm / usableW));
    const rowsA = Math.max(1, Math.ceil(panelHeightMm / usableH));
    const colsB = Math.max(1, Math.ceil(panelWidthMm / usableH));
    const rowsB = Math.max(1, Math.ceil(panelHeightMm / usableW));

    if (colsA * rowsA <= colsB * rowsB) {
      segCols = colsA;
      segRows = rowsA;
    } else {
      segCols = colsB;
      segRows = rowsB;
    }
  } else {
    segRows = Math.max(1, Math.min(4, Math.round(sectionsPerPanel)));
    segCols = Math.max(1, Math.ceil(panelWidthMm / maxPlateSpanMm));
  }

  return {
    segCols,
    segRows,
    sectionCount: segCols * segRows,
    sectionWidthMm: panelWidthMm / segCols,
    sectionHeightMm: panelHeightMm / segRows,
    maxPlateSpanMm,
  };
}

/**
 * Compute how many bowtie connector keys belong along a single internal seam edge.
 */
export function getPocketPositionsAlongSeam(seamLengthMm: number): number[] {
  const count = Math.max(2, Math.round(seamLengthMm / 70));
  const positions: number[] = [];
  for (let i = 0; i < count; i++) {
    positions.push(((i + 0.5) / count) * seamLengthMm);
  }
  return positions;
}

export function countKeysForSectionPlan(
  plan: PanelSectionPlan,
  panelWidthMm: number,
  panelHeightMm: number
): number {
  const hSeamCount = Math.max(0, plan.segRows - 1);
  const vSeamCount = Math.max(0, plan.segCols - 1);
  const keysPerHSeam = hSeamCount > 0 ? getPocketPositionsAlongSeam(panelWidthMm).length : 0;
  const keysPerVSeam = vSeamCount > 0 ? getPocketPositionsAlongSeam(panelHeightMm).length : 0;
  return hSeamCount * keysPerHSeam + vSeamCount * keysPerVSeam;
}

export function getConnectorPocketDepthLayers(
  filament: Pick<FilamentConfig, 'layerHeightMm' | 'baseLayers'> &
    Partial<
      Pick<
        FilamentConfig,
        | 'variableLayerHeights'
        | 'backingLayerHeightMm'
        | 'initialLayerHeightMm'
        | 'earlyLayerHeightMm'
        | 'whiteLayers'
        | 'useGrayFilament'
        | 'grayLayers'
      >
    >,
  targetPocketDepthMm?: number
): number {
  const backingLh = filament.variableLayerHeights
    ? Math.max(0.08, filament.backingLayerHeightMm ?? 0.2)
    : Math.max(0.04, filament.layerHeightMm);
  const target = Math.max(0.4, targetPocketDepthMm ?? DEFAULT_CONNECTOR_POCKET_DEPTH_MM);
  return Math.max(2, Math.round(target / backingLh));
}

export interface ResolvedConnectorGeometry {
  backingLayerHeightMm: number;
  pocketDepthLayers: number;
  pocketDepthMm: number;
  minBlackFloorLayers: number;
  minBlackFloorMm: number;
  grayBufferLayers: number;
  grayBufferMm: number;
  baseBackingLayers: number;
  baseBackingMm: number;
  requiredBackingLayers: number;
  requiredBackingMm: number;
  bossExtraLayers: number;
  bossExtraHeightMm: number;
  detailZMm: number;
  artTopZMm: number;
  slabTopZMm: number;
  bossTopZMm: number;
  pocketFloorZMm: number;
  proudMm: number;
  keyTotalHeightMm: number;
  engagementRatio: number;
}

export interface ConnectorFilamentImpact {
  baseBackingMm: number;
  bossExtraHeightMm: number;
  bossTopZMm: number;
  pocketDepthMm: number;
  keyTotalHeightMm: number;
  minBlackFloorMm: number;
  baselineV2Grams: number;
  localBossExtraGrams: number;
  localBossExtraPct: number;
  wholeBackingExtraGrams: number;
  wholeBackingExtraPct: number;
  filamentSavingsGrams: number;
  totalKeys: number;
}

export interface SeamVisibilityMetric {
  axis: 'horizontal' | 'vertical';
  seamIndex: number;
  nominalCell: number;
  chosenCell: number;
  nominalPosMm: number;
  chosenPosMm: number;
  shiftMm: number;
  nominalMeanLuminance: number;
  chosenMeanLuminance: number;
  nominalDetailEnergy: number;
  chosenDetailEnergy: number;
  nominalScore: number;
  chosenScore: number;
  darknessImprovementPct: number;
}

export interface ContentAwareSeamPlan {
  rowCuts: number[];
  colCuts: number[];
  seams: SeamVisibilityMetric[];
  avgNominalLuminance: number;
  avgChosenLuminance: number;
  avgDarknessImprovementPct: number;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function resolveConnectorGeometry(
  filament: Pick<
    FilamentConfig,
    'layerHeightMm' | 'whiteLayers' | 'useGrayFilament' | 'grayLayers'
  > &
    Partial<
      Pick<
        FilamentConfig,
        | 'orientation'
        | 'baseLayers'
        | 'initialLayerHeightMm'
        | 'variableLayerHeights'
        | 'earlyLayerHeightMm'
        | 'backingLayerHeightMm'
      >
    >,
  opts?: {
    connectorStyle?: ConnectorStyle;
    connectorPocketDepthMm?: number;
    connectorProudMm?: number;
    isThreeColor?: boolean;
  }
): ResolvedConnectorGeometry {
  const schedule = getLayerHeightSchedule(filament);
  const backingLayerHeightMm = schedule.backingLayerHeightMm;
  const isTab = isTabConnectorStyle(opts?.connectorStyle ?? 'back-keys');
  const targetPocket = isTab
    ? TAB_SLOT_DEPTH_MM
    : Math.max(0.4, opts?.connectorPocketDepthMm ?? DEFAULT_CONNECTOR_POCKET_DEPTH_MM);
  const pocketDepthLayers = Math.max(
    isTab ? 4 : 2,
    isTab ? Math.ceil(targetPocket / backingLayerHeightMm) : Math.round(targetPocket / backingLayerHeightMm)
  );
  const pocketDepthMm = round4(pocketDepthLayers * backingLayerHeightMm);
  const minBlackFloorLayers = Math.max(2, Math.ceil(CONNECTOR_MIN_BLACK_FLOOR_MM / backingLayerHeightMm));
  const minBlackFloorMm = round4(minBlackFloorLayers * backingLayerHeightMm);
  const baseBackingLayers = Math.max(2, filament.baseLayers ?? 6);
  const isThreeColor = Boolean(opts?.isThreeColor);
  const grayBufferLayers = isThreeColor ? Math.min(2, Math.max(1, baseBackingLayers - 1)) : 0;
  const grayBufferMm = round4(grayBufferLayers * backingLayerHeightMm);
  const baseBackingMm = round4(baseBackingLayers * backingLayerHeightMm);
  const requiredBackingLayers = grayBufferLayers + minBlackFloorLayers + pocketDepthLayers;
  const requiredBackingMm = round4(requiredBackingLayers * backingLayerHeightMm);
  const bossExtraLayers = Math.max(0, requiredBackingLayers - baseBackingLayers);
  const bossExtraHeightMm = round4(bossExtraLayers * backingLayerHeightMm);
  const detailZMm = schedule.detailZMm;
  const artTopZMm = round4(detailZMm + grayBufferMm);
  const slabTopZMm = schedule.totalZMm;
  const bossTopZMm = round4(slabTopZMm + bossExtraHeightMm);
  const pocketFloorZMm = round4(bossTopZMm - pocketDepthMm);
  const proudMm = isTab ? 0 : Math.max(0, opts?.connectorProudMm ?? DEFAULT_CONNECTOR_PROUD_MM);
  const keyTotalHeightMm = isTab
    ? opts?.connectorStyle === 'tab-dovetail'
      ? TAB_DOVETAIL_HEIGHT_MM
      : round4(TAB_HOOK_PRONG_HEIGHT_MM + TAB_HOOK_WEDGE_STRAP_HEIGHT_MM)
    : round4(pocketDepthMm + proudMm);
  const engagementRatio = pocketDepthMm / Math.max(1e-6, keyTotalHeightMm);

  return {
    backingLayerHeightMm,
    pocketDepthLayers,
    pocketDepthMm,
    minBlackFloorLayers,
    minBlackFloorMm,
    grayBufferLayers,
    grayBufferMm,
    baseBackingLayers,
    baseBackingMm,
    requiredBackingLayers,
    requiredBackingMm,
    bossExtraLayers,
    bossExtraHeightMm,
    detailZMm,
    artTopZMm,
    slabTopZMm,
    bossTopZMm,
    pocketFloorZMm,
    proudMm,
    keyTotalHeightMm,
    engagementRatio,
  };
}

export function estimateConnectorFilamentImpact(
  panels: Array<Pick<PanelConfig, 'heightMmOverride'>>,
  layout: Pick<
    LayoutConfig,
    | 'panelWidthMm'
    | 'panelHeightMm'
    | 'plateWidthMm'
    | 'plateHeightMm'
    | 'sectionsPerPanel'
    | 'connectorStyle'
    | 'connectorPocketDepthMm'
    | 'connectorProudMm'
  >,
  filament: FilamentConfig
): ConnectorFilamentImpact {
  const resolved = resolveConnectorGeometry(filament, {
    connectorStyle: layout.connectorStyle,
    connectorPocketDepthMm: layout.connectorPocketDepthMm,
    connectorProudMm: layout.connectorProudMm,
    isThreeColor: paletteUsesGray(filament),
  });
  const schedule = getLayerHeightSchedule(filament);
  const v2DesiredLayers = Math.max(2, Math.round(0.8 / filament.layerHeightMm));
  const v2PocketLayers = Math.max(1, Math.min(Math.max(1, filament.baseLayers - 1), v2DesiredLayers));
  const v2PocketDepthMm = Math.min(
    Math.max(0.2, schedule.backingZMm - schedule.backingLayerHeightMm),
    v2PocketLayers * schedule.backingLayerHeightMm
  );
  const v2KeyHeightMm = 3.0;

  let totalAreaMm2 = 0;
  let totalKeys = 0;
  for (const p of panels) {
    const h = p.heightMmOverride !== null ? p.heightMmOverride : layout.panelHeightMm;
    totalAreaMm2 += layout.panelWidthMm * h;
    if (filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)) {
      const plan = computePanelSections(
        h,
        layout.plateWidthMm,
        layout.plateHeightMm,
        layout.panelWidthMm,
        layout.sectionsPerPanel
      );
      totalKeys += countKeysForSectionPlan(plan, layout.panelWidthMm, h);
    }
  }

  const isTab = isTabConnectorStyle(layout.connectorStyle);
  const halfPockets = totalKeys * 2;
  const v2PocketAreaMm2 = 110;
  const deepPocketAreaMm2 = isTab ? (layout.connectorStyle === 'tab-hook' ? 140 : 155) : 98;
  const bossOuterAreaMm2 = isTab ? 14.5 * 21.0 : 13.68 * 15.08;
  const bossCollarAreaMm2 = bossOuterAreaMm2 - deepPocketAreaMm2;
  const keyAreaMm2 = isTab ? (layout.connectorStyle === 'tab-hook' ? 210 : 250) : 115;

  const baselineVolMm3 =
    totalAreaMm2 * schedule.totalZMm -
    halfPockets * v2PocketAreaMm2 * v2PocketDepthMm +
    totalKeys * keyAreaMm2 * v2KeyHeightMm;

  const pocketRecessInSlabMm = Math.max(0, resolved.slabTopZMm - resolved.pocketFloorZMm);
  const keyDeltaVolMm3 = totalKeys * keyAreaMm2 * (resolved.keyTotalHeightMm - v2KeyHeightMm);
  const localBossDeltaVolMm3 =
    halfPockets *
      (bossCollarAreaMm2 * resolved.bossExtraHeightMm +
        deepPocketAreaMm2 * (v2PocketDepthMm - pocketRecessInSlabMm)) +
    keyDeltaVolMm3;
  const wholeBackingDeltaVolMm3 =
    totalAreaMm2 * resolved.bossExtraHeightMm -
    halfPockets * (deepPocketAreaMm2 * resolved.pocketDepthMm - v2PocketAreaMm2 * v2PocketDepthMm) +
    keyDeltaVolMm3;

  const baselineV2Grams = baselineVolMm3 * PLA_DENSITY_G_PER_MM3;
  const localBossExtraGrams = localBossDeltaVolMm3 * PLA_DENSITY_G_PER_MM3;
  const wholeBackingExtraGrams = wholeBackingDeltaVolMm3 * PLA_DENSITY_G_PER_MM3;
  const localBossExtraPct = baselineV2Grams > 0 ? (localBossExtraGrams / baselineV2Grams) * 100 : 0;
  const wholeBackingExtraPct =
    baselineV2Grams > 0 ? (wholeBackingExtraGrams / baselineV2Grams) * 100 : 0;

  return {
    baseBackingMm: resolved.baseBackingMm,
    bossExtraHeightMm: resolved.bossExtraHeightMm,
    bossTopZMm: resolved.bossTopZMm,
    pocketDepthMm: resolved.pocketDepthMm,
    keyTotalHeightMm: resolved.keyTotalHeightMm,
    minBlackFloorMm: resolved.minBlackFloorMm,
    baselineV2Grams,
    localBossExtraGrams,
    localBossExtraPct,
    wholeBackingExtraGrams,
    wholeBackingExtraPct,
    filamentSavingsGrams: wholeBackingExtraGrams - localBossExtraGrams,
    totalKeys,
  };
}

export function computeContentAwareSeamCuts(
  processed: Pick<ProcessedPanel, 'cols' | 'rows' | 'widthMm' | 'heightMm' | 'layerGrid' | 'floatLayerGrid'>,
  plan: { segCols: number; segRows: number },
  options?: {
    enabled?: boolean;
    searchWindowMm?: number;
    maxStep?: number;
    orientation?: 'face-down' | 'face-up';
    plateWidthMm?: number;
    plateHeightMm?: number;
  }
): ContentAwareSeamPlan {
  const segCols = Math.max(1, plan.segCols);
  const segRows = Math.max(1, plan.segRows);
  const totalCellsX = Math.max(1, processed.cols - 1);
  const totalCellsY = Math.max(1, processed.rows - 1);
  const enabled = options?.enabled ?? true;
  const windowMm = Math.max(0, options?.searchWindowMm ?? DEFAULT_SEAM_SEARCH_WINDOW_MM);
  const isFaceDown = (options?.orientation ?? 'face-down') === 'face-down';

  const field =
    processed.floatLayerGrid && processed.floatLayerGrid.length === processed.cols * processed.rows
      ? processed.floatLayerGrid
      : Float32Array.from(processed.layerGrid);

  let maxStep = options?.maxStep ?? 0;
  if (maxStep <= 0) {
    for (let i = 0; i < field.length; i++) {
      if (field[i] > maxStep) maxStep = field[i];
    }
    maxStep = Math.max(1, maxStep);
  }
  const invMaxStep = 1 / maxStep;
  const cols = processed.cols;
  const rows = processed.rows;
  const maxC = cols - 1;
  const maxR = rows - 1;

  const lumAt = (r: number, c: number): number => {
    const cr = r < 0 ? 0 : r > maxR ? maxR : r;
    const cc = c < 0 ? 0 : c > maxC ? maxC : c;
    const v = field[cr * cols + cc] * invMaxStep;
    return v < 0 ? 0 : v > 1 ? 1 : v;
  };

  const evalRow = (r: number) => {
    let lumSum = 0;
    let detailSum = 0;
    for (let c = 0; c < cols; c++) {
      const l = lumAt(r, c);
      lumSum += l;
      const gx = Math.abs(lumAt(r, c + 1) - lumAt(r, c - 1));
      const gy = Math.abs(l - lumAt(r - 1, c)) + Math.abs(lumAt(r + 1, c) - l);
      detailSum += (gx + gy) / 3;
    }
    return {
      meanLum: lumSum / cols,
      detailEnergy: detailSum / cols,
    };
  };

  const evalCol = (localC: number) => {
    const srcC = isFaceDown ? maxC - localC : localC;
    let lumSum = 0;
    let detailSum = 0;
    for (let r = 0; r < rows; r++) {
      const l = lumAt(r, srcC);
      lumSum += l;
      const gy = Math.abs(lumAt(r + 1, srcC) - lumAt(r - 1, srcC));
      const gx = Math.abs(l - lumAt(r, srcC - 1)) + Math.abs(lumAt(r, srcC + 1) - l);
      detailSum += (gx + gy) / 3;
    }
    return {
      meanLum: lumSum / rows,
      detailEnergy: detailSum / rows,
    };
  };

  const rowCuts: number[] = [0];
  const colCuts: number[] = [0];
  const seams: SeamVisibilityMetric[] = [];
  const maxPlateSpan =
    options?.plateWidthMm && options?.plateHeightMm
      ? Math.max(options.plateWidthMm, options.plateHeightMm) - 16
      : Infinity;

  const cellMmY = processed.heightMm / totalCellsY;
  const minSegCellsY = Math.max(
    1,
    Math.ceil(Math.min(40, (processed.heightMm / segRows) * 0.6) / cellMmY)
  );
  const maxSegCellsY = Number.isFinite(maxPlateSpan)
    ? Math.max(minSegCellsY, Math.floor(maxPlateSpan / cellMmY))
    : totalCellsY;
  const winCellsY = Math.round(windowMm / cellMmY);

  for (let i = 1; i < segRows; i++) {
    const nom = Math.floor((i * totalCellsY) / segRows);
    const prev = rowCuts[rowCuts.length - 1];
    const minCut = Math.max(prev + minSegCellsY, nom - winCellsY);
    const maxCut = Math.min(
      totalCellsY - (segRows - i) * minSegCellsY,
      prev + maxSegCellsY,
      nom + winCellsY
    );
    const nomMetrics = evalRow(nom);
    const nomScore = 0.7 * nomMetrics.meanLum + 0.3 * nomMetrics.detailEnergy;

    let chosen = nom;
    let chosenMetrics = nomMetrics;
    let chosenScore = nomScore;

    if (enabled && winCellsY > 0 && maxCut >= minCut) {
      chosenScore = Infinity;
      for (let cand = minCut; cand <= maxCut; cand++) {
        const m = evalRow(cand);
        const centerPenalty = 0.002 * (Math.abs(cand - nom) / Math.max(1, winCellsY));
        const score = 0.7 * m.meanLum + 0.3 * m.detailEnergy + centerPenalty;
        if (score < chosenScore) {
          chosenScore = score;
          chosen = cand;
          chosenMetrics = m;
        }
      }
      chosenScore = 0.7 * chosenMetrics.meanLum + 0.3 * chosenMetrics.detailEnergy;
    }

    rowCuts.push(chosen);
    const improvement =
      nomMetrics.meanLum > 1e-6
        ? ((nomMetrics.meanLum - chosenMetrics.meanLum) / nomMetrics.meanLum) * 100
        : 0;
    seams.push({
      axis: 'horizontal',
      seamIndex: i,
      nominalCell: nom,
      chosenCell: chosen,
      nominalPosMm: nom * cellMmY,
      chosenPosMm: chosen * cellMmY,
      shiftMm: (chosen - nom) * cellMmY,
      nominalMeanLuminance: nomMetrics.meanLum,
      chosenMeanLuminance: chosenMetrics.meanLum,
      nominalDetailEnergy: nomMetrics.detailEnergy,
      chosenDetailEnergy: chosenMetrics.detailEnergy,
      nominalScore: nomScore,
      chosenScore,
      darknessImprovementPct: improvement,
    });
  }
  rowCuts.push(totalCellsY);

  const cellMmX = processed.widthMm / totalCellsX;
  const minSegCellsX = Math.max(
    1,
    Math.ceil(Math.min(40, (processed.widthMm / segCols) * 0.6) / cellMmX)
  );
  const maxSegCellsX = Number.isFinite(maxPlateSpan)
    ? Math.max(minSegCellsX, Math.floor(maxPlateSpan / cellMmX))
    : totalCellsX;
  const winCellsX = Math.round(windowMm / cellMmX);

  for (let j = 1; j < segCols; j++) {
    const nom = Math.floor((j * totalCellsX) / segCols);
    const prev = colCuts[colCuts.length - 1];
    const minCut = Math.max(prev + minSegCellsX, nom - winCellsX);
    const maxCut = Math.min(
      totalCellsX - (segCols - j) * minSegCellsX,
      prev + maxSegCellsX,
      nom + winCellsX
    );
    const nomMetrics = evalCol(nom);
    const nomScore = 0.7 * nomMetrics.meanLum + 0.3 * nomMetrics.detailEnergy;

    let chosen = nom;
    let chosenMetrics = nomMetrics;
    let chosenScore = nomScore;

    if (enabled && winCellsX > 0 && maxCut >= minCut) {
      chosenScore = Infinity;
      for (let cand = minCut; cand <= maxCut; cand++) {
        const m = evalCol(cand);
        const centerPenalty = 0.002 * (Math.abs(cand - nom) / Math.max(1, winCellsX));
        const score = 0.7 * m.meanLum + 0.3 * m.detailEnergy + centerPenalty;
        if (score < chosenScore) {
          chosenScore = score;
          chosen = cand;
          chosenMetrics = m;
        }
      }
      chosenScore = 0.7 * chosenMetrics.meanLum + 0.3 * chosenMetrics.detailEnergy;
    }

    colCuts.push(chosen);
    const improvement =
      nomMetrics.meanLum > 1e-6
        ? ((nomMetrics.meanLum - chosenMetrics.meanLum) / nomMetrics.meanLum) * 100
        : 0;
    seams.push({
      axis: 'vertical',
      seamIndex: j,
      nominalCell: nom,
      chosenCell: chosen,
      nominalPosMm: nom * cellMmX,
      chosenPosMm: chosen * cellMmX,
      shiftMm: (chosen - nom) * cellMmX,
      nominalMeanLuminance: nomMetrics.meanLum,
      chosenMeanLuminance: chosenMetrics.meanLum,
      nominalDetailEnergy: nomMetrics.detailEnergy,
      chosenDetailEnergy: chosenMetrics.detailEnergy,
      nominalScore: nomScore,
      chosenScore,
      darknessImprovementPct: improvement,
    });
  }
  colCuts.push(totalCellsX);

  const avgNominalLuminance =
    seams.length > 0
      ? seams.reduce((acc, s) => acc + s.nominalMeanLuminance, 0) / seams.length
      : 0;
  const avgChosenLuminance =
    seams.length > 0
      ? seams.reduce((acc, s) => acc + s.chosenMeanLuminance, 0) / seams.length
      : 0;
  const avgDarknessImprovementPct =
    avgNominalLuminance > 1e-6
      ? ((avgNominalLuminance - avgChosenLuminance) / avgNominalLuminance) * 100
      : 0;

  return {
    rowCuts,
    colCuts,
    seams,
    avgNominalLuminance,
    avgChosenLuminance,
    avgDarknessImprovementPct,
  };
}

export interface SegmentPhysicalDimensions {
  sr: number;
  sc: number;
  cStart: number;
  cEnd: number;
  rStart: number;
  rEnd: number;
  widthMm: number;
  heightMm: number;
  overflowsWidth: boolean;
  overflowsHeight: boolean;
  overflowsPlate: boolean;
}

export interface NormalizedSeamPositions {
  rowFractions: number[];
  colFractions: number[];
}

/**
 * Compute per-segment physical millimeter dimensions and build-plate overflow flags
 * from shifted seam cuts, matching the exact formulas used during .3MF mesh export.
 */
export function computeSegmentDimensions(
  processed: Pick<ProcessedPanel, 'cols' | 'rows' | 'widthMm' | 'heightMm'>,
  seamCuts: Pick<ContentAwareSeamPlan, 'colCuts' | 'rowCuts'>,
  plateWidthMm: number,
  plateHeightMm: number
): SegmentPhysicalDimensions[] {
  const totalCellsX = Math.max(1, processed.cols - 1);
  const totalCellsY = Math.max(1, processed.rows - 1);
  const segCols = Math.max(1, seamCuts.colCuts.length - 1);
  const segRows = Math.max(1, seamCuts.rowCuts.length - 1);
  const boundW = Math.max(0, Number.isFinite(plateWidthMm) ? plateWidthMm : 0);
  const boundH = Math.max(0, Number.isFinite(plateHeightMm) ? plateHeightMm : 0);
  const eps = 1e-4;

  const segments: SegmentPhysicalDimensions[] = [];
  for (let sr = 0; sr < segRows; sr++) {
    const rStart = seamCuts.rowCuts[sr] ?? 0;
    const rEnd = seamCuts.rowCuts[sr + 1] ?? totalCellsY;
    const sRows = Math.max(2, rEnd - rStart + 1);
    const heightMm = ((sRows - 1) / totalCellsY) * processed.heightMm;
    const overflowsHeight = heightMm > boundH + eps;

    for (let sc = 0; sc < segCols; sc++) {
      const cStart = seamCuts.colCuts[sc] ?? 0;
      const cEnd = seamCuts.colCuts[sc + 1] ?? totalCellsX;
      const sCols = Math.max(2, cEnd - cStart + 1);
      const widthMm = ((sCols - 1) / totalCellsX) * processed.widthMm;
      const overflowsWidth = widthMm > boundW + eps;

      segments.push({
        sr,
        sc,
        cStart,
        cEnd,
        rStart,
        rEnd,
        widthMm,
        heightMm,
        overflowsWidth,
        overflowsHeight,
        overflowsPlate: overflowsWidth || overflowsHeight,
      });
    }
  }

  return segments;
}

/**
 * Convert internal seam cell cuts into normalized (0..1) front-view positions
 * for WallCanvas and CropCanvas overlays.
 */
export function getNormalizedSeamPositions(
  processed: Pick<ProcessedPanel, 'cols' | 'rows'>,
  seamCuts: Pick<ContentAwareSeamPlan, 'colCuts' | 'rowCuts'>,
  orientation: 'face-down' | 'face-up' = 'face-down'
): NormalizedSeamPositions {
  const totalCellsX = Math.max(1, processed.cols - 1);
  const totalCellsY = Math.max(1, processed.rows - 1);

  const rowFractions = seamCuts.rowCuts
    .slice(1, -1)
    .map((cut) => Math.max(0, Math.min(1, cut / totalCellsY)));

  const isFaceDown = orientation === 'face-down';
  const colFractions = seamCuts.colCuts
    .slice(1, -1)
    .map((cut) => {
      const frontCut = isFaceDown ? totalCellsX - cut : cut;
      return Math.max(0, Math.min(1, frontCut / totalCellsX));
    })
    .sort((a, b) => a - b);

  return { rowFractions, colFractions };
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
