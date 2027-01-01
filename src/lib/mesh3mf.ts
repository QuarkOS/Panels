import JSZip from 'jszip';
import bambuProjectTemplate from './bambuProjectTemplate.json';
import type {
  ConnectorStyle,
  ExportObjectGroup,
  FilamentColorId,
  FilamentConfig,
  LayoutConfig,
  MeshData,
  MultiMaterialPart,
  PanelConfig,
  PrintMetadata,
  ProcessedPanel,
  SlideSeamOrientation,
} from '../types';
import { getLayerHeightSchedule, getTotalDetailLayers, paletteUsesGray } from './calibration';
import { computeWallBounds } from './imageProcessor';
import {
  ensureWinding,
  extractContoursAtThreshold,
  triangulatePolyWithHoles,
  type Point2D,
  type PolyWithHoles,
} from './vectorize';

export const FILAMENT_COLORS = {
  black: '#18181BFF',
  white: '#F8F8FAFF',
  gray: '#7A7E86FF',
} as const;

export interface PanelSectionPlan {
  segCols: number;
  segRows: number;
  sectionCount: number; // segCols * segRows
  sectionWidthMm: number;
  sectionHeightMm: number;
  maxPlateSpanMm: number;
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
    // Auto 2D fit: orient panel optimally (normal vs 90 deg rotated) to minimize total segments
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

/**
 * Count total bowtie connector keys required for a 2D segment grid.
 */
export const DEFAULT_CONNECTOR_DRAW_MM = 0.15;
export const DEFAULT_CONNECTOR_POCKET_DEPTH_MM = 2.2;
export const DEFAULT_CONNECTOR_PROUD_MM = 0.6;
export const DEFAULT_CONNECTOR_RIB_HEIGHT_MM = 2.8;
export const DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM = 0.15;
export const CONNECTOR_MIN_BLACK_FLOOR_MM = 0.6;
export const CONNECTOR_POCKET_LEN_MM = 12.0;
export const CONNECTOR_KEY_HALF_LEN_MM = 11.5;
export const CONNECTOR_THROAT_HALF_W_MM = 3.0;
export const CONNECTOR_NECK_U_MM = 1.0;
export const CONNECTOR_DOVETAIL_SLOPE = 0.14;
export const CONNECTOR_LOBE_HALF_W_MM = 4.54;
export const CONNECTOR_Z_TAPER_SLOPE = 0.07;
export const CONNECTOR_BASE_PRELOAD_MM = 0.2;
export const CONNECTOR_MAX_SEATED_INTERFERENCE_MM = 0.18;
export const CONNECTOR_PLA_FRICTION = 0.2;
export const CONNECTOR_ARM_THICKNESS_MM = 1.1;
export const CONNECTOR_ARM_ROOT_U_MM = 2.0;
export const CONNECTOR_ARM_PAD_START_U_MM = 7.6;
export const CONNECTOR_ARM_PAD_END_U_MM = 10.8;
export const CONNECTOR_ARM_LEFF_MM = 7.2;
export const CONNECTOR_POCKET_UNDERCUT_MM = 0.6;
export const DEFAULT_CONNECTOR_BARB_DEPTH_MM = 0.35;
export const CONNECTOR_BARB_CREST_HEIGHT_MM = 0.1;
export const CONNECTOR_SEATED_TIP_CLEARANCE_MM = 0.1;
export const CONNECTOR_TIP_LEAD_INSET_MM = 0.12;
export const CONNECTOR_LATCH_RETENTION_ANGLE_DEG = 45;
export const DEFAULT_SEAM_SEARCH_WINDOW_MM = 10;
export const DEFAULT_SEAM_SHIPLAP_DEPTH_MM = 0.6;
export const SEAM_SHIPLAP_CLEARANCE_MM = 0.2;
export const DEFAULT_SEAM_DARK_EDGE_WIDTH_MM = 0.45;
export const DEFAULT_SEAM_DARK_EDGE_THRESHOLD = 0.35;
export const PLA_DENSITY_G_PER_MM3 = 0.00124;
export const CONNECTOR_COUPON_TOLERANCE_SWEEP_MM = [0, 0.05] as const;
export const DEFAULT_CONNECTOR_STYLE: ConnectorStyle = 'tab-hook';
export const TAB_PLATE_SHRINKAGE_PER_SIDE_MM = 0.075;
export const TAB_SLOT_DEPTH_MM = 3.0;
export const TAB_HOOK_THROAT_LEN_MM = 12.5;
export const TAB_HOOK_SLOT_LEN_MM = 18.5;
export const TAB_HOOK_CAVITY_H_MM = 2.0;
export const TAB_HOOK_SHAFT_HALF_W_MM = 3.0;
export const TAB_HOOK_OUTER_HALF_W_MM = 4.2;
export const TAB_HOOK_SPLIT_HALF_W_MM = 1.65;
export const TAB_HOOK_BRIDGE_HALF_LEN_MM = 1.8;
export const TAB_HOOK_TAB_HALF_LEN_MM = 18.0;
export const TAB_HOOK_CREST_Y_MM = 14.5;
export const TAB_HOOK_TIP_HALF_W_MM = 2.55;
export const TAB_HOOK_HEIGHT_MM = 1.8;
export const TAB_HOOK_PRONG_HEIGHT_MM = 2.4;
export const TAB_HOOK_CRUSH_RIB_MM = 0.15;
export const TAB_HOOK_DRAW_STEP_MM = 0.08;
export const TAB_HOOK_WEDGE_STRAP_HEIGHT_MM = 0.6;
export const TAB_HOOK_WEDGE_HALF_W_MM = 1.6;
export const TAB_HOOK_WEDGE_HALF_LEN_MM = 15.0;
export const TAB_HOOK_WEDGE_BRIDGE_CLEAR_MM = 2.2;
export const TAB_HOOK_WEDGE_TOTAL_HEIGHT_MM = 2.8;
export const TAB_DOVETAIL_NECK_LEN_MM = 2.5;
export const TAB_DOVETAIL_TAB_HALF_LEN_MM = 16.0;
export const TAB_DOVETAIL_END_LEN_MM = 16.2;
export const TAB_DOVETAIL_LATCH_BAY_LEN_MM = 17.0;
export const TAB_DOVETAIL_LATCH_BAY_HALF_W_MM = 2.8;
export const TAB_DOVETAIL_LATCH_CAVITY_H_MM = 1.4;
export const TAB_DOVETAIL_THROAT_HALF_W_MM = 3.0;
export const TAB_DOVETAIL_HEAD_HALF_W_MM = 5.5;
export const TAB_DOVETAIL_HEIGHT_MM = 2.8;
export const TAB_DOVETAIL_LATCH_ENGAGEMENT_MM = 0.45;
export const TAB_DOVETAIL_LATCH_STEP_Z_MM = 1.2;
export const TAB_DOVETAIL_CRUSH_RIB_MM = 0.15;
export const TAB_DOVETAIL_BEAM_THICKNESS_MM = 0.85;
export const TAB_DOVETAIL_BEAM_ANCHOR_X_MM = 4.25;
export const TAB_DOVETAIL_NOSE_X0_MM = -2.6;
export const TAB_DOVETAIL_NOSE_X1_MM = -1.2;
export const TAB_COUPON_CLEARANCE_STEPS_MM = [0.1, 0.18, 0.25] as const;
export const DEFAULT_SLIDE_SEAM_ORIENTATION: SlideSeamOrientation = 'vertical';
export const SLIDE_SLOT_DEPTH_MM = 3.6;
export const SLIDE_RAIL_HEIGHT_MM = 3.4;
export const SLIDE_BASE_VERT_H_MM = 0.4;
export const SLIDE_RIB_TOP_H_MM = 1.4;
export const SLIDE_RAIL_BRIDGE_BOT_Z_MM = 1.6;
export const SLIDE_DETENT_BAY_U0_MM = 2.2;
export const SLIDE_DETENT_BAY_U1_MM = 5.4;
export const SLIDE_DETENT_UNDERCUT_MM = 0.8;
export const SLIDE_RAIL_LEG_IN_BASE_U_MM = 2.8;
export const SLIDE_RAIL_LEG_OUT_BASE_U_MM = 8.4;
export const SLIDE_RAIL_LEN_MM = 22.0;
export const SLIDE_STOP_CLEARANCE_MM = 0.15;
export const SLIDE_STOP_WALL_MM = 2.5;
export const SLIDE_ENTRY_CLEARANCE_MM = 0.6;
export const SLIDE_ENTRY_END_WALL_MM = 2.2;
export const SLIDE_BOSS_OUTER_WALL_MM = 2.2;
export const SLIDE_BAY_EXTRA_CLEAR_MM = 0.2;
export const SLIDE_RETAINER_LEN_MM = 22.2;
export const SLIDE_RETAINER_HALF_W_MM = 8.3;
export const SLIDE_RETAINER_HEIGHT_MM = 3.2;
export const SLIDE_RETAINER_NOSE_PROTRUSION_MM = 0.6;
export const SLIDE_RETAINER_BEAM_T_MM = 0.95;
export const SLIDE_RETAINER_STEP_Z_MM = 1.3;
export const SLIDE_COUPON_CLEARANCE_STEPS_MM = [0.1, 0.18, 0.25] as const;

export function isConnectorEnabled(style: ConnectorStyle): boolean {
  return style !== 'none';
}

export function isSlideMixedStyle(style: ConnectorStyle): style is 'slide-mixed' {
  return style === 'slide-mixed';
}

export function isTabConnectorStyle(style: ConnectorStyle): style is 'tab-hook' | 'tab-dovetail' {
  return style === 'tab-hook' || style === 'tab-dovetail';
}

export function resolveSeamConnectorKind(
  connectorStyle: ConnectorStyle,
  edgeOrientation: 'vertical' | 'horizontal',
  slideSeamOrientation: SlideSeamOrientation = DEFAULT_SLIDE_SEAM_ORIENTATION
): 'slide' | 'tab-hook' | 'tab-dovetail' | 'back-keys' | 'none' {
  if (connectorStyle === 'slide-mixed') {
    return edgeOrientation === slideSeamOrientation ? 'slide' : 'tab-hook';
  }
  return connectorStyle;
}

export function getSlideSiteTotalSpanMm(): number {
  return (
    SLIDE_STOP_WALL_MM +
    SLIDE_STOP_CLEARANCE_MM +
    SLIDE_RAIL_LEN_MM +
    SLIDE_RAIL_LEN_MM +
    SLIDE_ENTRY_CLEARANCE_MM +
    SLIDE_DETENT_UNDERCUT_MM +
    SLIDE_ENTRY_END_WALL_MM
  );
}

export function getSlideRailCenterOffsetMm(): number {
  const start = -(SLIDE_RAIL_LEN_MM * 0.5 + SLIDE_STOP_CLEARANCE_MM + SLIDE_STOP_WALL_MM);
  const end =
    SLIDE_RAIL_LEN_MM * 0.5 +
    SLIDE_RAIL_LEN_MM +
    SLIDE_ENTRY_CLEARANCE_MM +
    SLIDE_DETENT_UNDERCUT_MM +
    SLIDE_ENTRY_END_WALL_MM;
  return -(start + end) * 0.5;
}

export function getSlidePositionsAlongSeam(
  seamLengthMm: number,
  adjStart = false,
  adjEnd = false
): number[] {
  const halfSpan = getSlideSiteTotalSpanMm() * 0.5;
  const startMargin = adjStart ? halfSpan + 1.5 : halfSpan + 0.5;
  const endMargin = adjEnd ? halfSpan + 1.5 : halfSpan + 0.5;
  const minPos = startMargin;
  const maxPos = seamLengthMm - endMargin;
  if (maxPos < minPos - 1e-6) {
    if (seamLengthMm >= getSlideSiteTotalSpanMm() + 1.0) {
      return [seamLengthMm * 0.5];
    }
    return [];
  }
  const minSpacing = getSlideSiteTotalSpanMm() + 1.5;
  const pocketPositions = getPocketPositionsAlongSeam(seamLengthMm);
  if (
    pocketPositions.length > 0 &&
    pocketPositions[0] >= minPos - 1e-6 &&
    pocketPositions[pocketPositions.length - 1] <= maxPos + 1e-6
  ) {
    let spaced = true;
    for (let i = 1; i < pocketPositions.length; i++) {
      if (pocketPositions[i] - pocketPositions[i - 1] < minSpacing - 1e-6) {
        spaced = false;
        break;
      }
    }
    if (spaced) return pocketPositions;
  }
  const maxCount = Math.max(1, Math.floor((maxPos - minPos) / minSpacing) + 1);
  if (maxCount === 1) return [seamLengthMm * 0.5];
  const out: number[] = [];
  for (let i = 0; i < maxCount; i++) {
    out.push(minPos + (i / (maxCount - 1)) * (maxPos - minPos));
  }
  return out;
}

export function countSlideMixedConnectorsForSectionPlan(
  plan: PanelSectionPlan,
  slideSeamOrientation: SlideSeamOrientation = DEFAULT_SLIDE_SEAM_ORIENTATION
): { slideCount: number; tabHookCount: number; totalCount: number } {
  let slideCount = 0;
  let tabHookCount = 0;
  for (let r = 0; r < plan.segRows; r++) {
    for (let c = 0; c < plan.segCols - 1; c++) {
      if (slideSeamOrientation === 'vertical') {
        slideCount += getSlidePositionsAlongSeam(plan.sectionHeightMm, r > 0, r < plan.segRows - 1).length;
      } else {
        tabHookCount += getPocketPositionsAlongSeam(plan.sectionHeightMm).length;
      }
    }
  }
  for (let r = 0; r < plan.segRows - 1; r++) {
    for (let c = 0; c < plan.segCols; c++) {
      if (slideSeamOrientation === 'horizontal') {
        slideCount += getSlidePositionsAlongSeam(plan.sectionWidthMm, c > 0, c < plan.segCols - 1).length;
      } else {
        tabHookCount += getPocketPositionsAlongSeam(plan.sectionWidthMm).length;
      }
    }
  }
  return { slideCount, tabHookCount, totalCount: slideCount + tabHookCount };
}

export interface SlideCouponVariantSpec {
  id: string;
  label: string;
  slotWallClearanceMm: number;
  notchCount: number;
}

export const SLIDE_COUPON_VARIANTS: readonly SlideCouponVariantSpec[] = [
  { id: 'slide_c10', label: '.10', slotWallClearanceMm: 0.1, notchCount: 1 },
  { id: 'slide_c18', label: '.18', slotWallClearanceMm: 0.18, notchCount: 2 },
  { id: 'slide_c25', label: '.25', slotWallClearanceMm: 0.25, notchCount: 3 },
] as const;

export interface SlideConnectorMetrics {
  slotWallClearanceMm: number;
  assumedShrinkagePerSideMm: number;
  effectiveClearancePerSideMm: number;
  dovetailAngleDeg: number;
  railBridgeThicknessMm: number;
  railBridgeWidthMm: number;
  railBridgeInertiaMm4: number;
  railLegNeckThicknessMm: number;
  slideLengthMm: number;
  retainerBeamThicknessMm: number;
  retainerEffectiveLengthMm: number;
  retainerDeflectionMm: number;
  retainerPeakStrain: number;
  retainerSeatedStrain: number;
  estimatedRetainerNormalForceN: number;
  estimatedRetainerInsertionForceN: number;
  withinStrainLimit: boolean;
}

export function computeSlideConnectorMetrics(
  slotWallClearanceMm = 0.1 + TAB_PLATE_SHRINKAGE_PER_SIDE_MM
): SlideConnectorMetrics {
  const effectiveClearancePerSideMm = slotWallClearanceMm - TAB_PLATE_SHRINKAGE_PER_SIDE_MM;
  const railBridgeThicknessMm = SLIDE_RAIL_HEIGHT_MM - SLIDE_RAIL_BRIDGE_BOT_Z_MM;
  const railBridgeWidthMm = 2 * (SLIDE_RAIL_LEG_OUT_BASE_U_MM - (SLIDE_RAIL_HEIGHT_MM - SLIDE_BASE_VERT_H_MM));
  const railBridgeInertiaMm4 =
    (SLIDE_RAIL_LEN_MM * Math.pow(railBridgeThicknessMm, 3)) / 12;
  const railLegNeckThicknessMm =
    (SLIDE_RAIL_LEG_OUT_BASE_U_MM - (SLIDE_RIB_TOP_H_MM - SLIDE_BASE_VERT_H_MM)) -
    (SLIDE_RAIL_LEG_IN_BASE_U_MM + (SLIDE_RIB_TOP_H_MM - SLIDE_BASE_VERT_H_MM));
  const retainerBeamThicknessMm = SLIDE_RETAINER_BEAM_T_MM;
  const anchorX = 7.3;
  const noseCenterX = -3.6;
  const retainerEffectiveLengthMm = anchorX - noseCenterX;
  const retainerDeflectionMm = 0.4;
  const retainerPeakStrain =
    (3 * retainerBeamThicknessMm * retainerDeflectionMm) /
    (2 * retainerEffectiveLengthMm * retainerEffectiveLengthMm);
  const ePlaMpa = 3200;
  const iBeam = (SLIDE_RETAINER_HEIGHT_MM * Math.pow(retainerBeamThicknessMm, 3)) / 12;
  const kBeam = (3 * ePlaMpa * iBeam) / Math.pow(retainerEffectiveLengthMm, 3);
  const estimatedRetainerNormalForceN = kBeam * retainerDeflectionMm;
  const mu = CONNECTOR_PLA_FRICTION;
  const estimatedRetainerInsertionForceN = estimatedRetainerNormalForceN * ((1 + mu) / (1 - mu));
  return {
    slotWallClearanceMm,
    assumedShrinkagePerSideMm: TAB_PLATE_SHRINKAGE_PER_SIDE_MM,
    effectiveClearancePerSideMm,
    dovetailAngleDeg: 45,
    railBridgeThicknessMm,
    railBridgeWidthMm,
    railBridgeInertiaMm4,
    railLegNeckThicknessMm,
    slideLengthMm: SLIDE_RAIL_LEN_MM,
    retainerBeamThicknessMm,
    retainerEffectiveLengthMm,
    retainerDeflectionMm,
    retainerPeakStrain,
    retainerSeatedStrain: 0,
    estimatedRetainerNormalForceN,
    estimatedRetainerInsertionForceN,
    withinStrainLimit: retainerPeakStrain < 0.02,
  };
}

export interface TabCouponVariantSpec {
  id: string;
  label: string;
  style: 'tab-hook' | 'tab-dovetail';
  slotWallClearanceMm: number;
  notchCount: number;
}

export const TAB_COUPON_VARIANTS: readonly TabCouponVariantSpec[] = [
  { id: 'hook_c10', label: 'H .10', style: 'tab-hook', slotWallClearanceMm: 0.1, notchCount: 1 },
  { id: 'hook_c18', label: 'H .18', style: 'tab-hook', slotWallClearanceMm: 0.18, notchCount: 2 },
  { id: 'hook_c25', label: 'H .25', style: 'tab-hook', slotWallClearanceMm: 0.25, notchCount: 3 },
  { id: 'dove_c10', label: 'D .10', style: 'tab-dovetail', slotWallClearanceMm: 0.1, notchCount: 4 },
  { id: 'dove_c18', label: 'D .18', style: 'tab-dovetail', slotWallClearanceMm: 0.18, notchCount: 5 },
  { id: 'dove_c25', label: 'D .25', style: 'tab-dovetail', slotWallClearanceMm: 0.25, notchCount: 6 },
] as const;

export interface TabConnectorMetrics {
  style: 'tab-hook' | 'tab-dovetail';
  slotWallClearanceMm: number;
  assumedShrinkagePerSideMm: number;
  effectiveClearancePerSideMm: number;
  crushRibSeatedInterferenceMm: number;
  engagementPerSideMm: number;
  retentionFaceAngleDeg: number;
  dovetailAngleDeg: number;
  peakDeflectionMm: number;
  effectiveBeamLengthMm: number;
  beamThicknessMm: number;
  peakInsertionStrain: number;
  seatedBendingStrain: number;
  estimatedNormalForceN: number;
  estimatedInsertionForceN: number;
  withinStrainLimit: boolean;
}

export function computeTabHookMetrics(
  slotWallClearanceMm = 0.1 + TAB_PLATE_SHRINKAGE_PER_SIDE_MM
): TabConnectorMetrics {
  const effectiveClearancePerSideMm = slotWallClearanceMm - TAB_PLATE_SHRINKAGE_PER_SIDE_MM;
  const throatHalfW = TAB_HOOK_SHAFT_HALF_W_MM + slotWallClearanceMm;
  const engagementPerSideMm = TAB_HOOK_OUTER_HALF_W_MM - throatHalfW;
  const crushRibSeatedInterferenceMm = Math.max(
    0,
    TAB_HOOK_CRUSH_RIB_MM - effectiveClearancePerSideMm
  );
  const beamThicknessMm = TAB_HOOK_SHAFT_HALF_W_MM - TAB_HOOK_SPLIT_HALF_W_MM;
  const effectiveBeamLengthMm = TAB_HOOK_CREST_Y_MM - TAB_HOOK_BRIDGE_HALF_LEN_MM;
  const peakDeflectionMm = Math.max(0, engagementPerSideMm);
  const peakInsertionStrain =
    (3 * beamThicknessMm * peakDeflectionMm) / (2 * effectiveBeamLengthMm * effectiveBeamLengthMm);
  const ePlaMpa = 3200;
  const iBeam = (TAB_HOOK_PRONG_HEIGHT_MM * beamThicknessMm * beamThicknessMm * beamThicknessMm) / 12;
  const kBeam = (3 * ePlaMpa * iBeam) / Math.pow(effectiveBeamLengthMm, 3);
  const estimatedNormalForceN = kBeam * peakDeflectionMm;
  const tanLead =
    (TAB_HOOK_OUTER_HALF_W_MM - TAB_HOOK_TIP_HALF_W_MM) /
    (TAB_HOOK_TAB_HALF_LEN_MM - TAB_HOOK_CREST_Y_MM);
  const mu = CONNECTOR_PLA_FRICTION;
  const leadFactor = (tanLead + mu) / Math.max(0.1, 1 - mu * tanLead);
  const estimatedInsertionForceN = 4 * estimatedNormalForceN * leadFactor;
  return {
    style: 'tab-hook',
    slotWallClearanceMm,
    assumedShrinkagePerSideMm: TAB_PLATE_SHRINKAGE_PER_SIDE_MM,
    effectiveClearancePerSideMm,
    crushRibSeatedInterferenceMm,
    engagementPerSideMm,
    retentionFaceAngleDeg: 90,
    dovetailAngleDeg: 0,
    peakDeflectionMm,
    effectiveBeamLengthMm,
    beamThicknessMm,
    peakInsertionStrain,
    seatedBendingStrain: 0,
    estimatedNormalForceN,
    estimatedInsertionForceN,
    withinStrainLimit: peakInsertionStrain < 0.02,
  };
}

export function computeTabDovetailMetrics(
  slotWallClearanceMm = 0.1 + TAB_PLATE_SHRINKAGE_PER_SIDE_MM
): TabConnectorMetrics {
  const effectiveClearancePerSideMm = slotWallClearanceMm - TAB_PLATE_SHRINKAGE_PER_SIDE_MM;
  const crushRibSeatedInterferenceMm = Math.max(
    0,
    TAB_DOVETAIL_CRUSH_RIB_MM - effectiveClearancePerSideMm
  );
  const slope =
    (TAB_DOVETAIL_HEAD_HALF_W_MM - TAB_DOVETAIL_THROAT_HALF_W_MM) /
    (TAB_DOVETAIL_TAB_HALF_LEN_MM - TAB_DOVETAIL_NECK_LEN_MM);
  const dovetailAngleDeg = (Math.atan(slope) * 180) / Math.PI;
  const beamThicknessMm = TAB_DOVETAIL_BEAM_THICKNESS_MM;
  const noseCenterX = (TAB_DOVETAIL_NOSE_X0_MM + TAB_DOVETAIL_NOSE_X1_MM) * 0.5;
  const effectiveBeamLengthMm = TAB_DOVETAIL_BEAM_ANCHOR_X_MM - noseCenterX;
  const peakDeflectionMm = TAB_DOVETAIL_LATCH_ENGAGEMENT_MM;
  const peakInsertionStrain =
    (3 * beamThicknessMm * peakDeflectionMm) / (2 * effectiveBeamLengthMm * effectiveBeamLengthMm);
  const ePlaMpa = 3200;
  const beamHeightMm = TAB_DOVETAIL_HEIGHT_MM;
  const iBeam = (beamHeightMm * beamThicknessMm * beamThicknessMm * beamThicknessMm) / 12;
  const kBeam = (3 * ePlaMpa * iBeam) / Math.pow(effectiveBeamLengthMm, 3);
  const estimatedNormalForceN = kBeam * peakDeflectionMm;
  const mu = CONNECTOR_PLA_FRICTION;
  const insertFactor = (1 + mu) / Math.max(0.1, 1 - mu);
  const estimatedInsertionForceN = 2 * estimatedNormalForceN * insertFactor;
  return {
    style: 'tab-dovetail',
    slotWallClearanceMm,
    assumedShrinkagePerSideMm: TAB_PLATE_SHRINKAGE_PER_SIDE_MM,
    effectiveClearancePerSideMm,
    crushRibSeatedInterferenceMm,
    engagementPerSideMm: TAB_DOVETAIL_LATCH_ENGAGEMENT_MM,
    retentionFaceAngleDeg: 90,
    dovetailAngleDeg,
    peakDeflectionMm,
    effectiveBeamLengthMm,
    beamThicknessMm,
    peakInsertionStrain,
    seatedBendingStrain: 0,
    estimatedNormalForceN,
    estimatedInsertionForceN,
    withinStrainLimit: peakInsertionStrain < 0.02,
  };
}

export interface ConnectorKeyOptions {
  pocketDepthMm?: number;
  drawMm?: number;
  toleranceOffsetMm?: number;
  barbDepthMm?: number;
  armThicknessMm?: number;
}

export interface PocketUndercutProfile {
  undercutDepthMm: number;
  undercutBottomDzMm: number;
  undercutTopDzMm: number;
  overhangAngleDeg: number;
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

export interface ConnectorComplianceResult {
  toleranceErrorMm: number;
  axialDrawMm: number;
  nominalPreloadMm: number;
  barbDepthMm: number;
  armThicknessMm: number;
  seatingDepthMm: number;
  radialInterferenceAtSeatMm: number;
  peakSnapInterferenceMm: number;
  cantileverDeflectionMm: number;
  peakSnapDeflectionMm: number;
  maxBendingStrain: number;
  peakSnapBendingStrain: number;
  normalForcePerArmN: number;
  peakNormalForcePerArmN: number;
  clampingForcePerKeyN: number;
  latchSeatingPreloadN: number;
  insertionForceN: number;
  pullOutForceN: number;
  geometricSeamGapMm: number;
  dovetailAngleDeg: number;
  zTaperAngleDeg: number;
  compoundEngagementAngleDeg: number;
  frictionAngleDeg: number;
  barbLeadInAngleDeg: number;
  barbRetentionAngleDeg: number;
  isSelfLocking: boolean;
  withinInterferenceCap: boolean;
  bottomsOutBeforeContact: boolean;
}

export interface SeamGapAndClampingResult {
  variantId?: string;
  label?: string;
  latchStrength?: 'L' | 'M' | 'H';
  toleranceErrorMm: number;
  barbDepthMm: number;
  armThicknessMm: number;
  seatingDepthMm: number;
  bottomsOutBeforeContact: boolean;
  radialInterferenceAtSeatMm: number;
  peakSnapInterferenceMm: number;
  maxBendingStrain: number;
  peakSnapBendingStrain: number;
  clampingForcePerKeyN: number;
  totalSeamClampingForceN: number;
  latchSeatingPreloadN: number;
  insertionForceN: number;
  pullOutForceN: number;
  geometricSeamGapMm: number;
  dovetailAngleDeg: number;
  zTaperAngleDeg: number;
  compoundEngagementAngleDeg: number;
  frictionAngleDeg: number;
  barbLeadInAngleDeg: number;
  barbRetentionAngleDeg: number;
  isSelfLocking: boolean;
  withinInterferenceCap: boolean;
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

export interface CouponVariantSpec {
  id: string;
  label: string;
  toleranceErrorMm: number;
  latchStrength: 'L' | 'M' | 'H';
  barbDepthMm: number;
  armThicknessMm: number;
  notchCount: number;
}

export const COUPON_VARIANTS: readonly CouponVariantSpec[] = [
  { id: 'p00_L', label: '0.0 L', toleranceErrorMm: 0, latchStrength: 'L', barbDepthMm: 0.25, armThicknessMm: 1.0, notchCount: 1 },
  { id: 'p00_M', label: '0.0 M', toleranceErrorMm: 0, latchStrength: 'M', barbDepthMm: 0.35, armThicknessMm: 1.1, notchCount: 2 },
  { id: 'p00_H', label: '0.0 H', toleranceErrorMm: 0, latchStrength: 'H', barbDepthMm: 0.42, armThicknessMm: 1.2, notchCount: 3 },
  { id: 'p05_L', label: '+0.05 L', toleranceErrorMm: 0.05, latchStrength: 'L', barbDepthMm: 0.25, armThicknessMm: 1.0, notchCount: 4 },
  { id: 'p05_M', label: '+0.05 M', toleranceErrorMm: 0.05, latchStrength: 'M', barbDepthMm: 0.35, armThicknessMm: 1.1, notchCount: 5 },
  { id: 'p05_H', label: '+0.05 H', toleranceErrorMm: 0.05, latchStrength: 'H', barbDepthMm: 0.42, armThicknessMm: 1.2, notchCount: 6 },
] as const;

export function resolvePocketUndercutProfile(pocketDepthMm: number): PocketUndercutProfile {
  const d = Math.max(0.1, pocketDepthMm);
  const targetUc = Math.min(CONNECTOR_POCKET_UNDERCUT_MM, d * 0.3);
  const ucTopDz = round4(Math.min(d - 0.2, d * (1.4 / 2.2)));
  const ucBotDz = round4(Math.max(0.1, ucTopDz - targetUc));
  const ucDepth = Math.max(0, round4(ucTopDz - ucBotDz));
  const overhangAngleDeg =
    ucDepth > 1e-6 ? (Math.atan(ucDepth / (ucTopDz - ucBotDz)) * 180) / Math.PI : 0;
  return {
    undercutDepthMm: ucDepth,
    undercutBottomDzMm: ucBotDz,
    undercutTopDzMm: ucTopDz,
    overhangAngleDeg,
  };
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
  const style = opts?.connectorStyle ?? 'back-keys';
  const isSlide = isSlideMixedStyle(style);
  const isTab = isTabConnectorStyle(style);
  const usesDeepSlot = isTab || isSlide;
  const targetPocket = isSlide
    ? SLIDE_SLOT_DEPTH_MM
    : isTab
      ? TAB_SLOT_DEPTH_MM
      : Math.max(0.4, opts?.connectorPocketDepthMm ?? DEFAULT_CONNECTOR_POCKET_DEPTH_MM);
  const pocketDepthLayers = Math.max(
    usesDeepSlot ? 4 : 2,
    usesDeepSlot ? Math.ceil(targetPocket / backingLayerHeightMm) : Math.round(targetPocket / backingLayerHeightMm)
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
  const proudMm = usesDeepSlot ? 0 : Math.max(0, opts?.connectorProudMm ?? DEFAULT_CONNECTOR_PROUD_MM);
  const keyTotalHeightMm = isSlide
    ? SLIDE_RAIL_HEIGHT_MM
    : isTab
      ? style === 'tab-dovetail'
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

export function computeConnectorCompliance(params: {
  clearanceMm?: number;
  drawMm?: number;
  pocketDepthMm?: number;
  keyTotalHeightMm?: number;
  toleranceErrorMm?: number;
  barbDepthMm?: number;
  armThicknessMm?: number;
}): ConnectorComplianceResult {
  const clearanceMm = Math.max(0, Math.min(0.6, params.clearanceMm ?? 0.1));
  const axialDrawMm = Math.max(0, params.drawMm ?? DEFAULT_CONNECTOR_DRAW_MM);
  const pocketDepthMm = Math.max(0.1, params.pocketDepthMm ?? DEFAULT_CONNECTOR_POCKET_DEPTH_MM);
  const keyTotalHeightMm = Math.max(0.4, params.keyTotalHeightMm ?? pocketDepthMm + DEFAULT_CONNECTOR_PROUD_MM);
  const toleranceErrorMm = params.toleranceErrorMm ?? 0;

  const undercut = resolvePocketUndercutProfile(pocketDepthMm);
  const tipClearanceMm = Math.min(CONNECTOR_SEATED_TIP_CLEARANCE_MM, pocketDepthMm * 0.08);
  const barbDepthMm = Math.max(
    0,
    Math.min(params.barbDepthMm ?? DEFAULT_CONNECTOR_BARB_DEPTH_MM, Math.max(0, undercut.undercutDepthMm - 0.05))
  );
  const armThicknessMm = Math.max(0.6, params.armThicknessMm ?? CONNECTOR_ARM_THICKNESS_MM);

  const nominalPreloadMm = Math.max(
    0.04,
    Math.min(CONNECTOR_MAX_SEATED_INTERFERENCE_MM - 0.03, CONNECTOR_BASE_PRELOAD_MM - clearanceMm)
  );
  const drawRadial = (axialDrawMm / 2) * CONNECTOR_DOVETAIL_SLOPE;
  const radialInterferenceAtSeatMm = nominalPreloadMm + drawRadial + toleranceErrorMm;
  const seatingDepthMm = Math.max(0.05, pocketDepthMm - tipClearanceMm);
  const bottomsOutBeforeContact = radialInterferenceAtSeatMm <= 0;

  const cosTheta = 1 / Math.hypot(1, CONNECTOR_DOVETAIL_SLOPE);
  const sinTheta = CONNECTOR_DOVETAIL_SLOPE * cosTheta;
  const cantileverDeflectionMm = Math.max(0, radialInterferenceAtSeatMm * cosTheta);
  const peakSnapInterferenceMm = Math.max(0, radialInterferenceAtSeatMm + barbDepthMm);
  const peakSnapDeflectionMm = peakSnapInterferenceMm * cosTheta;

  const lEff = CONNECTOR_ARM_LEFF_MM;
  const maxBendingStrain = (3 * armThicknessMm * cantileverDeflectionMm) / (2 * lEff * lEff);
  const peakSnapBendingStrain = (3 * armThicknessMm * peakSnapDeflectionMm) / (2 * lEff * lEff);

  const ePlaMpa = 3200;
  const iArm = (keyTotalHeightMm * armThicknessMm * armThicknessMm * armThicknessMm) / 12;
  const kArm = (3 * ePlaMpa * iArm) / (lEff * lEff * lEff);
  const normalForcePerArmN = kArm * cantileverDeflectionMm;
  const peakNormalForcePerArmN = kArm * peakSnapDeflectionMm;
  const clampingForcePerKeyN = 2 * normalForcePerArmN * sinTheta;

  const sBarbTop = Math.max(0.2, undercut.undercutTopDzMm - tipClearanceMm);
  const sBarbPeak = Math.max(0.15, sBarbTop - barbDepthMm);
  const sBarbLand = Math.max(0.1, sBarbPeak - CONNECTOR_BARB_CREST_HEIGHT_MM);
  const tanLead = (barbDepthMm + CONNECTOR_TIP_LEAD_INSET_MM) / Math.max(0.1, sBarbLand);
  const barbLeadInAngleDeg = (Math.atan(tanLead) * 180) / Math.PI;
  const tanRet = Math.tan((CONNECTOR_LATCH_RETENTION_ANGLE_DEG * Math.PI) / 180);
  const mu = CONNECTOR_PLA_FRICTION;

  const insertFactor = (tanLead + mu) / Math.max(0.1, 1 - mu * tanLead);
  const pullFactor = (tanRet + mu) / Math.max(0.1, 1 - mu * tanRet);
  const seatPreloadFactor = (tanRet - mu) / (1 + mu * tanRet);

  const insertionForceN = peakSnapInterferenceMm > 0 ? 4 * peakNormalForcePerArmN * insertFactor : 0;
  const pullOutForceN =
    peakSnapInterferenceMm > 0 && barbDepthMm > 0 ? 4 * peakNormalForcePerArmN * pullFactor : 0;
  const latchSeatingPreloadN =
    radialInterferenceAtSeatMm > 0 && barbDepthMm > 0 ? 4 * normalForcePerArmN * seatPreloadFactor : 0;

  const geometricSeamGapMm =
    radialInterferenceAtSeatMm >= 0 ? 0 : (-2 * radialInterferenceAtSeatMm) / CONNECTOR_DOVETAIL_SLOPE;

  const dovetailAngleDeg = (Math.atan(CONNECTOR_DOVETAIL_SLOPE) * 180) / Math.PI;
  const zTaperAngleDeg = (Math.atan(CONNECTOR_Z_TAPER_SLOPE) * 180) / Math.PI;
  const compoundEngagementAngleDeg =
    (Math.atan(Math.hypot(CONNECTOR_DOVETAIL_SLOPE, CONNECTOR_Z_TAPER_SLOPE)) * 180) / Math.PI;
  const frictionAngleDeg = (Math.atan(CONNECTOR_PLA_FRICTION) * 180) / Math.PI;
  const isSelfLocking =
    dovetailAngleDeg < frictionAngleDeg &&
    zTaperAngleDeg < frictionAngleDeg &&
    compoundEngagementAngleDeg < frictionAngleDeg;
  const withinInterferenceCap =
    radialInterferenceAtSeatMm <= CONNECTOR_MAX_SEATED_INTERFERENCE_MM + 1e-6;

  return {
    toleranceErrorMm,
    axialDrawMm,
    nominalPreloadMm,
    barbDepthMm,
    armThicknessMm,
    seatingDepthMm,
    radialInterferenceAtSeatMm,
    peakSnapInterferenceMm,
    cantileverDeflectionMm,
    peakSnapDeflectionMm,
    maxBendingStrain,
    peakSnapBendingStrain,
    normalForcePerArmN,
    peakNormalForcePerArmN,
    clampingForcePerKeyN,
    latchSeatingPreloadN,
    insertionForceN,
    pullOutForceN,
    geometricSeamGapMm,
    dovetailAngleDeg,
    zTaperAngleDeg,
    compoundEngagementAngleDeg,
    frictionAngleDeg,
    barbLeadInAngleDeg,
    barbRetentionAngleDeg: CONNECTOR_LATCH_RETENTION_ANGLE_DEG,
    isSelfLocking,
    withinInterferenceCap,
    bottomsOutBeforeContact,
  };
}

export function estimateSeamGapAndClamping(params: {
  clearanceMm?: number;
  drawMm?: number;
  pocketDepthMm?: number;
  keyTotalHeightMm?: number;
  toleranceErrorMm?: number;
  barbDepthMm?: number;
  armThicknessMm?: number;
  keysOnSeam?: number;
}): SeamGapAndClampingResult {
  const keysOnSeam = Math.max(1, params.keysOnSeam ?? 1);
  const c = computeConnectorCompliance(params);
  return {
    toleranceErrorMm: c.toleranceErrorMm,
    barbDepthMm: c.barbDepthMm,
    armThicknessMm: c.armThicknessMm,
    seatingDepthMm: c.seatingDepthMm,
    bottomsOutBeforeContact: c.bottomsOutBeforeContact,
    radialInterferenceAtSeatMm: c.radialInterferenceAtSeatMm,
    peakSnapInterferenceMm: c.peakSnapInterferenceMm,
    maxBendingStrain: c.maxBendingStrain,
    peakSnapBendingStrain: c.peakSnapBendingStrain,
    clampingForcePerKeyN: c.clampingForcePerKeyN,
    totalSeamClampingForceN: c.clampingForcePerKeyN * keysOnSeam,
    latchSeatingPreloadN: c.latchSeatingPreloadN,
    insertionForceN: c.insertionForceN,
    pullOutForceN: c.pullOutForceN,
    geometricSeamGapMm: c.geometricSeamGapMm,
    dovetailAngleDeg: c.dovetailAngleDeg,
    zTaperAngleDeg: c.zTaperAngleDeg,
    compoundEngagementAngleDeg: c.compoundEngagementAngleDeg,
    frictionAngleDeg: c.frictionAngleDeg,
    barbLeadInAngleDeg: c.barbLeadInAngleDeg,
    barbRetentionAngleDeg: c.barbRetentionAngleDeg,
    isSelfLocking: c.isSelfLocking,
    withinInterferenceCap: c.withinInterferenceCap,
  };
}

export function sweepConnectorSeamPerformance(params: {
  clearanceMm?: number;
  drawMm?: number;
  pocketDepthMm?: number;
  keyTotalHeightMm?: number;
  keysOnSeam?: number;
}): SeamGapAndClampingResult[] {
  return COUPON_VARIANTS.map((variant) => ({
    ...estimateSeamGapAndClamping({
      ...params,
      toleranceErrorMm: variant.toleranceErrorMm,
      barbDepthMm: variant.barbDepthMm,
      armThicknessMm: variant.armThicknessMm,
    }),
    variantId: variant.id,
    label: variant.label,
    latchStrength: variant.latchStrength,
  }));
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
    | 'slideSeamOrientation'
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
  let slideCount = 0;
  let tabHookCount = 0;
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
      if (isSlideMixedStyle(layout.connectorStyle)) {
        const counts = countSlideMixedConnectorsForSectionPlan(plan, layout.slideSeamOrientation);
        slideCount += counts.slideCount;
        tabHookCount += counts.tabHookCount;
        totalKeys += counts.totalCount;
      } else {
        totalKeys += countKeysForSectionPlan(plan, layout.panelWidthMm, h);
      }
    }
  }

  const isSlide = isSlideMixedStyle(layout.connectorStyle);
  const isTab = isTabConnectorStyle(layout.connectorStyle);
  const halfPockets = totalKeys * 2;
  const v2PocketAreaMm2 = 110;
  const deepPocketAreaMm2 = isSlide
    ? 290
    : isTab
      ? layout.connectorStyle === 'tab-hook'
        ? 140
        : 155
      : 98;
  const bossOuterAreaMm2 = isSlide ? 50.25 * 10.75 : isTab ? 14.5 * 21.0 : 13.68 * 15.08;
  const bossCollarAreaMm2 = bossOuterAreaMm2 - deepPocketAreaMm2;
  const keyAreaMm2 = isSlide ? 360 : isTab ? (layout.connectorStyle === 'tab-hook' ? 210 : 250) : 115;

  const baselineVolMm3 =
    totalAreaMm2 * schedule.totalZMm -
    halfPockets * v2PocketAreaMm2 * v2PocketDepthMm +
    totalKeys * keyAreaMm2 * v2KeyHeightMm;

  const pocketRecessInSlabMm = Math.max(0, resolved.slabTopZMm - resolved.pocketFloorZMm);
  const keyDeltaVolMm3 = isSlide
    ? slideCount * (930 + 1020 - 360 * v2KeyHeightMm) + tabHookCount * (522 - 210 * v2KeyHeightMm)
    : totalKeys * keyAreaMm2 * (resolved.keyTotalHeightMm - v2KeyHeightMm);
  const localBossDeltaVolMm3 = isSlide
    ? slideCount *
        2 *
        (bossCollarAreaMm2 * resolved.bossExtraHeightMm +
          deepPocketAreaMm2 * (v2PocketDepthMm - pocketRecessInSlabMm)) +
      tabHookCount *
        2 *
        ((14.5 * 21.0 - 140) * resolved.bossExtraHeightMm +
          140 * (v2PocketDepthMm - Math.max(0, resolved.slabTopZMm - (resolved.bossTopZMm - TAB_SLOT_DEPTH_MM)))) +
      keyDeltaVolMm3
    : halfPockets *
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

  const lumAt = (r: number, c: number): number => {
    const cr = Math.max(0, Math.min(processed.rows - 1, r));
    const cc = Math.max(0, Math.min(processed.cols - 1, c));
    return Math.max(0, Math.min(1, field[cr * processed.cols + cc] / maxStep));
  };

  const evalRow = (r: number) => {
    let lumSum = 0;
    let detailSum = 0;
    for (let c = 0; c < processed.cols; c++) {
      const l = lumAt(r, c);
      lumSum += l;
      const gx = Math.abs(lumAt(r, c + 1) - lumAt(r, c - 1));
      const gy = Math.abs(l - lumAt(r - 1, c)) + Math.abs(lumAt(r + 1, c) - l);
      detailSum += (gx + gy) / 3;
    }
    return {
      meanLum: lumSum / processed.cols,
      detailEnergy: detailSum / processed.cols,
    };
  };

  const evalCol = (localC: number) => {
    const srcC = isFaceDown ? processed.cols - 1 - localC : localC;
    let lumSum = 0;
    let detailSum = 0;
    for (let r = 0; r < processed.rows; r++) {
      const l = lumAt(r, srcC);
      lumSum += l;
      const gy = Math.abs(lumAt(r + 1, srcC) - lumAt(r - 1, srcC));
      const gx = Math.abs(l - lumAt(r, srcC - 1)) + Math.abs(lumAt(r, srcC + 1) - l);
      detailSum += (gx + gy) / 3;
    }
    return {
      meanLum: lumSum / processed.rows,
      detailEnergy: detailSum / processed.rows,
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

export function applySeamDarkEdgeToField(
  field: Float32Array,
  sCols: number,
  sRows: number,
  widthMm: number,
  heightMm: number,
  maxStep: number,
  seams: { top: boolean; bot: boolean; left: boolean; right: boolean },
  bandWidthMm: number,
  darknessThreshold: number
): number {
  if (bandWidthMm <= 0 || darknessThreshold <= 0 || maxStep <= 0) return 0;
  if (!seams.top && !seams.bot && !seams.left && !seams.right) return 0;

  const cellW = widthMm / Math.max(1, sCols - 1);
  const cellH = heightMm / Math.max(1, sRows - 1);
  let darkened = 0;

  for (let sr = 0; sr < sRows; sr++) {
    const yTopDist = seams.top ? sr * cellH : Infinity;
    const yBotDist = seams.bot ? (sRows - 1 - sr) * cellH : Infinity;
    const yDist = Math.min(yTopDist, yBotDist);
    for (let sc = 0; sc < sCols; sc++) {
      const xLeftDist = seams.left ? sc * cellW : Infinity;
      const xRightDist = seams.right ? (sCols - 1 - sc) * cellW : Infinity;
      const dist = Math.min(yDist, xLeftDist, xRightDist);
      if (dist <= bandWidthMm + 1e-6) {
        const idx = sr * sCols + sc;
        const norm = field[idx] / maxStep;
        if (norm <= darknessThreshold + 1e-6 && field[idx] > 0) {
          field[idx] = 0;
          darkened++;
        }
      }
    }
  }

  return darkened;
}

export function getRegistrationPositionsAlongSeam(seamLengthMm: number): number[] {
  const pocketPositions = getPocketPositionsAlongSeam(seamLengthMm);
  const pocketHalfSpan = CONNECTOR_LOBE_HALF_W_MM + 0.45;
  const positions: number[] = [];
  const count = pocketPositions.length;
  for (let i = 0; i < count - 1; i++) {
    const mid = ((i + 1) / count) * seamLengthMm;
    const clear = pocketPositions.every((p) => Math.abs(mid - p) >= pocketHalfSpan + 3.5);
    if (clear) positions.push(mid);
  }
  if (count > 0 && pocketPositions[0] >= 13.5) {
    const endPos = pocketPositions[0] * 0.4;
    if (
      endPos >= 2.5 &&
      Math.abs(pocketPositions[0] - endPos) >= 7.5 &&
      pocketPositions.every((p) => Math.abs(endPos - p) >= pocketHalfSpan + 3.0)
    ) {
      positions.unshift(endPos);
      positions.push(seamLengthMm - endPos);
    }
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

/**
 * Build a strictly watertight, vertex-deduplicated voxel-column solid mesh.
 * Kept for fast unit checks and multi-material calibration swatches.
 */
export function buildVoxelColumnMesh(
  widthMm: number,
  heightMm: number,
  cols: number,
  rows: number,
  layerHeightMm: number,
  loLayers: Uint8Array,
  hiLayers: Uint8Array,
  zLevels?: number[]
): MeshData {
  const cellCount = cols * rows;
  if (cols < 1 || rows < 1 || loLayers.length !== cellCount || hiLayers.length !== cellCount) {
    return { vertices: new Float32Array(0), triangles: new Uint32Array(0) };
  }

  const cellW = widthMm / cols;
  const cellH = heightMm / rows;
  const visited = new Uint8Array(cols * rows);
  const vertCoords: number[] = [];
  const triIndices: number[] = [];

  const zAt = (layerIdx: number): number =>
    zLevels && layerIdx < zLevels.length ? zLevels[layerIdx] : layerIdx * layerHeightMm;

  const pushTri = (a: number, b: number, c: number) => {
    triIndices.push(a, b, c);
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (visited[idx]) continue;

      const lo = loLayers[idx];
      const hi = hiLayers[idx];
      if (hi <= lo) continue;

      // Grow maximal rectangle width along row r
      let w = 1;
      while (c + w < cols) {
        const nIdx = idx + w;
        if (visited[nIdx] || loLayers[nIdx] !== lo || hiLayers[nIdx] !== hi) break;
        w++;
      }

      // Grow maximal rectangle height across rows r + h
      let h = 1;
      while (r + h < rows) {
        const rowBase = (r + h) * cols + c;
        let match = true;
        for (let dc = 0; dc < w; dc++) {
          const nIdx = rowBase + dc;
          if (visited[nIdx] || loLayers[nIdx] !== lo || hiLayers[nIdx] !== hi) {
            match = false;
            break;
          }
        }
        if (!match) break;
        h++;
      }

      for (let dr = 0; dr < h; dr++) {
        const rowBase = (r + dr) * cols + c;
        for (let dc = 0; dc < w; dc++) {
          visited[rowBase + dc] = 1;
        }
      }

      const x0 = c * cellW;
      const x1 = (c + w) * cellW;
      const y0 = (rows - (r + h)) * cellH;
      const y1 = (rows - r) * cellH;
      const z0 = zAt(lo);
      const z1 = zAt(hi);

      const base = vertCoords.length / 3;
      const v000 = base;
      const v100 = base + 1;
      const v110 = base + 2;
      const v010 = base + 3;
      const v001 = base + 4;
      const v101 = base + 5;
      const v111 = base + 6;
      const v011 = base + 7;

      vertCoords.push(
        x0, y0, z0,
        x1, y0, z0,
        x1, y1, z0,
        x0, y1, z0,
        x0, y0, z1,
        x1, y0, z1,
        x1, y1, z1,
        x0, y1, z1
      );

      // Top (+Z)
      pushTri(v001, v101, v111);
      pushTri(v001, v111, v011);
      // Bottom (-Z)
      pushTri(v000, v010, v110);
      pushTri(v000, v110, v100);
      // Left (-X)
      pushTri(v010, v000, v001);
      pushTri(v010, v001, v011);
      // Right (+X)
      pushTri(v100, v110, v111);
      pushTri(v100, v111, v101);
      // North (+Y)
      pushTri(v110, v010, v011);
      pushTri(v110, v011, v111);
      // South (-Y)
      pushTri(v000, v100, v101);
      pushTri(v000, v101, v001);
    }
  }

  return {
    vertices: new Float32Array(vertCoords),
    triangles: new Uint32Array(triIndices),
  };
}

/**
 * Legacy heightmap mesh helper kept for compatibility and tests.
 */
export function buildHeightmapMesh(
  widthMm: number,
  heightMm: number,
  cols: number,
  rows: number,
  zValues: Float32Array
): MeshData {
  if (cols < 2 || rows < 2) {
    throw new Error('Heightmap mesh requires at least 2x2 grid');
  }
  const topCount = cols * rows;
  const perimeterIndices: number[] = [];
  for (let c = 0; c < cols; c++) perimeterIndices.push(c);
  for (let r = 1; r < rows; r++) perimeterIndices.push(r * cols + (cols - 1));
  for (let c = cols - 2; c >= 0; c--) perimeterIndices.push((rows - 1) * cols + c);
  for (let r = rows - 2; r >= 1; r--) perimeterIndices.push(r * cols);

  const P = perimeterIndices.length;
  const centerIdx = topCount + P;
  const vertices = new Float32Array((topCount + P + 1) * 3);

  for (let r = 0; r < rows; r++) {
    const y = ((rows - 1 - r) / (rows - 1)) * heightMm;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      vertices[idx * 3] = (c / (cols - 1)) * widthMm;
      vertices[idx * 3 + 1] = y;
      vertices[idx * 3 + 2] = Math.max(0.05, zValues[idx]);
    }
  }
  for (let i = 0; i < P; i++) {
    const vTopOff = perimeterIndices[i] * 3;
    const vBotOff = (topCount + i) * 3;
    vertices[vBotOff] = vertices[vTopOff];
    vertices[vBotOff + 1] = vertices[vTopOff + 1];
    vertices[vBotOff + 2] = 0;
  }
  vertices[centerIdx * 3] = widthMm / 2;
  vertices[centerIdx * 3 + 1] = heightMm / 2;
  vertices[centerIdx * 3 + 2] = 0;

  const triangles = new Uint32Array((2 * (cols - 1) * (rows - 1) + 2 * P + P) * 3);
  let tOff = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const v00 = r * cols + c;
      const v01 = v00 + 1;
      const v10 = v00 + cols;
      const v11 = v10 + 1;
      triangles[tOff++] = v00; triangles[tOff++] = v10; triangles[tOff++] = v01;
      triangles[tOff++] = v10; triangles[tOff++] = v11; triangles[tOff++] = v01;
    }
  }
  for (let i = 0; i < P; i++) {
    const next = (i + 1) % P;
    const t0 = perimeterIndices[i];
    const t1 = perimeterIndices[next];
    const b0 = topCount + i;
    const b1 = topCount + next;
    triangles[tOff++] = t0; triangles[tOff++] = t1; triangles[tOff++] = b0;
    triangles[tOff++] = t1; triangles[tOff++] = b1; triangles[tOff++] = b0;
  }
  for (let i = 0; i < P; i++) {
    const next = (i + 1) % P;
    triangles[tOff++] = centerIdx; triangles[tOff++] = topCount + i; triangles[tOff++] = topCount + next;
  }
  return { vertices, triangles };
}

export function layerGridToZValues(
  layerGrid: Uint8Array,
  filament: Pick<FilamentConfig, 'layerHeightMm' | 'baseLayers'>
): Float32Array {
  const baseZ = filament.baseLayers * filament.layerHeightMm;
  const lh = filament.layerHeightMm;
  const zValues = new Float32Array(layerGrid.length);
  for (let i = 0; i < layerGrid.length; i++) {
    zValues[i] = baseZ + layerGrid[i] * lh;
  }
  return zValues;
}

export function getConnectorPocketDepthLayers(
  filament: Pick<FilamentConfig, 'layerHeightMm' | 'baseLayers'> &
    Partial<Pick<FilamentConfig, 'variableLayerHeights' | 'backingLayerHeightMm' | 'initialLayerHeightMm' | 'earlyLayerHeightMm' | 'whiteLayers' | 'useGrayFilament' | 'grayLayers'>>,
  targetPocketDepthMm?: number
): number {
  const backingLh = filament.variableLayerHeights
    ? Math.max(0.08, filament.backingLayerHeightMm ?? 0.2)
    : Math.max(0.04, filament.layerHeightMm);
  const target = Math.max(0.4, targetPocketDepthMm ?? DEFAULT_CONNECTOR_POCKET_DEPTH_MM);
  return Math.max(2, Math.round(target / backingLh));
}

function triangulateLoopWithExactBoundary(
  outer: Point2D[],
  holes: Point2D[][] = []
): { coords: number[]; indices: number[] } {
  const result = triangulatePolyWithHoles(outer, holes);
  if (holes.length > 0) return result;
  const n = outer.length;
  if (n < 4 || result.indices.length < 3) return result;
  let tris = result.indices.slice();

  const area2 = (a: number, b: number, c: number): number => {
    const pa = outer[a];
    const pb = outer[b];
    const pc = outer[c];
    return (pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x);
  };

  const getCollinearMids = (u: number, v: number): number[] | null => {
    const dist = (v - u + n) % n;
    if (dist <= 1 || dist > 64) return null;
    const pu = outer[u];
    const pv = outer[v];
    const dx = pv.x - pu.x;
    const dy = pv.y - pu.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-10) return null;
    const len = Math.sqrt(lenSq);
    const mids: number[] = [];
    for (let step = 1; step < dist; step++) {
      const idx = (u + step) % n;
      const pm = outer[idx];
      const rx = pm.x - pu.x;
      const ry = pm.y - pu.y;
      const cross = Math.abs(rx * dy - ry * dx) / len;
      const dot = rx * dx + ry * dy;
      if (cross > 1e-4 || dot <= -1e-6 || dot >= lenSq + 1e-6) return null;
      mids.push(idx);
    }
    return mids;
  };

  let changed = true;
  let guard = 0;
  while (changed && guard++ < 32) {
    changed = false;
    const nextTris: number[] = [];
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t];
      const b = tris[t + 1];
      const c = tris[t + 2];
      if (Math.abs(area2(a, b, c)) <= 1e-5) {
        continue;
      }
      const edges: Array<[number, number, number]> = [
        [a, b, c],
        [b, c, a],
        [c, a, b],
      ];
      let split = false;
      for (const [u, v, opp] of edges) {
        const mids = getCollinearMids(u, v);
        if (mids && mids.length > 0) {
          const chain = [u, ...mids, v];
          for (let i = 0; i < chain.length - 1; i++) {
            nextTris.push(chain[i], chain[i + 1], opp);
          }
          split = true;
          changed = true;
          break;
        }
      }
      if (!split) {
        nextTris.push(a, b, c);
      }
    }
    tris = nextTris;
  }
  return { coords: result.coords, indices: tris };
}

interface SeamFeatureEdgeOptions {
  hasTop: boolean;
  hasBot: boolean;
  hasLeft: boolean;
  hasRight: boolean;
  drawMm: number;
  pocketToleranceOffsetMm?: number;
  enableShiplap?: boolean;
  shiplapDepthMm?: number;
  overrideTabSlotPositions?: number[];
  edgeNotches?: {
    side: 'top' | 'bot';
    count: number;
  };
}

class MeshAccumulator {
  private verts: number[] = [];
  private tris: number[] = [];
  private map = new Map<string, number>();

  private beginShell() {
    this.map = new Map<string, number>();
  }

  private addVertex(x: number, y: number, z: number): number {
    const rx = Math.round(x * 10000);
    const ry = Math.round(y * 10000);
    const rz = Math.round(z * 10000);
    const key = `${rx},${ry},${rz}`;
    const existing = this.map.get(key);
    if (existing !== undefined) return existing;
    const id = this.verts.length / 3;
    this.map.set(key, id);
    this.verts.push(rx / 10000, ry / 10000, rz / 10000);
    return id;
  }

  public emitBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    if (x1 <= x0 + 1e-6 || y1 <= y0 + 1e-6 || z1 <= z0 + 1e-6) return;
    this.beginShell();
    const v000 = this.addVertex(x0, y0, z0);
    const v100 = this.addVertex(x1, y0, z0);
    const v110 = this.addVertex(x1, y1, z0);
    const v010 = this.addVertex(x0, y1, z0);
    const v001 = this.addVertex(x0, y0, z1);
    const v101 = this.addVertex(x1, y0, z1);
    const v111 = this.addVertex(x1, y1, z1);
    const v011 = this.addVertex(x0, y1, z1);
    this.tris.push(
      v001, v101, v111, v001, v111, v011,
      v000, v010, v110, v000, v110, v100,
      v010, v000, v001, v010, v001, v011,
      v100, v110, v111, v100, v111, v101,
      v110, v010, v011, v110, v011, v111,
      v000, v100, v101, v000, v101, v001
    );
  }

  private emitBoundaryWallsFromIndices(
    indices: number[],
    botIds: number[],
    topIds: number[]
  ) {
    const validTris: Array<[number, number, number]> = [];
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t];
      const b = indices[t + 1];
      const c = indices[t + 2];
      if (botIds[a] === botIds[b] || botIds[b] === botIds[c] || botIds[c] === botIds[a]) continue;
      validTris.push([a, b, c]);
    }
    const wallCountMap = new Map<string, { u: number; v: number; count: number }>();
    for (const [a, b, c] of validTris) {
      this.tris.push(botIds[a], botIds[c], botIds[b]);
      this.tris.push(topIds[a], topIds[b], topIds[c]);
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const key = `${botIds[u]}->${botIds[v]}`;
        const existing = wallCountMap.get(key);
        if (existing) existing.count++;
        else wallCountMap.set(key, { u, v, count: 1 });
      }
    }
    for (const entry of wallCountMap.values()) {
      const rev = wallCountMap.get(`${botIds[entry.v]}->${botIds[entry.u]}`)?.count ?? 0;
      const diff = entry.count - rev;
      for (let k = 0; k < diff; k++) {
        const b0 = botIds[entry.u];
        const b1 = botIds[entry.v];
        const t0 = topIds[entry.u];
        const t1 = topIds[entry.v];
        this.tris.push(b0, b1, t1);
        this.tris.push(b0, t1, t0);
      }
    }
  }

  public emitPolyWithHoles(poly: PolyWithHoles, z0: number, z1: number) {
    if (z1 <= z0 + 1e-6) return;
    this.beginShell();
    const { coords, indices } = triangulatePolyWithHoles(poly.outer, poly.holes);
    if (indices.length < 3) return;

    const ptCount = coords.length / 2;
    const botIds = new Array<number>(ptCount);
    const topIds = new Array<number>(ptCount);
    for (let i = 0; i < ptCount; i++) {
      const x = coords[i * 2];
      const y = coords[i * 2 + 1];
      botIds[i] = this.addVertex(x, y, z0);
      topIds[i] = this.addVertex(x, y, z1);
    }

    this.emitBoundaryWallsFromIndices(indices, botIds, topIds);
  }

  public emitLoftedPolyWithHoles(
    polyBot: PolyWithHoles,
    z0: number,
    polyTop: PolyWithHoles,
    z1: number
  ) {
    if (z1 <= z0 + 1e-6) return;
    this.beginShell();
    const botTri = triangulatePolyWithHoles(polyBot.outer, polyBot.holes);
    if (botTri.indices.length < 3) return;

    const topCoords: number[] = [];
    for (const p of polyTop.outer) topCoords.push(p.x, p.y);
    for (const hole of polyTop.holes) {
      if (hole.length < 3) continue;
      for (const p of hole) topCoords.push(p.x, p.y);
    }
    if (topCoords.length !== botTri.coords.length) {
      this.emitPolyWithHoles(polyBot, z0, z1);
      return;
    }

    const ptCount = botTri.coords.length / 2;
    const botIds = new Array<number>(ptCount);
    const topIds = new Array<number>(ptCount);
    for (let i = 0; i < ptCount; i++) {
      botIds[i] = this.addVertex(botTri.coords[i * 2], botTri.coords[i * 2 + 1], z0);
      topIds[i] = this.addVertex(topCoords[i * 2], topCoords[i * 2 + 1], z1);
    }

    this.emitBoundaryWallsFromIndices(botTri.indices, botIds, topIds);
  }

  public emitBackedSlabWithSeams(
    widthMm: number,
    heightMm: number,
    slabBottomZ: number,
    pocketFloorZ: number,
    slabTopZ: number,
    bossTopZ: number,
    opts: SeamFeatureEdgeOptions
  ): number {
    if (slabTopZ <= slabBottomZ + 1e-6) return 0;
    this.beginShell();

    const effectiveBossTopZ = Math.max(slabTopZ, bossTopZ);
    const hasBoss = effectiveBossTopZ > slabTopZ + 1e-5;
    const pocketDepthMm = Math.max(0.05, effectiveBossTopZ - pocketFloorZ);
    const slabThickness = Math.max(0.05, slabTopZ - slabBottomZ);
    const vRegSpan = Math.min(1.0, slabThickness * 0.85);
    const vRegBotZ = Math.max(slabBottomZ + 0.15, slabTopZ - vRegSpan);
    const vRegMidZ = (vRegBotZ + slabTopZ) * 0.5;
    const vRegHalf = Math.max(0.05, (slabTopZ - vRegBotZ) * 0.5);
    const pLug = Math.min(0.45, vRegHalf * 0.7);
    const pSocket = Math.min(0.6, vRegHalf * 1.0);
    const vRegUAtZ = (z: number, isLug: boolean): number => {
      if (z <= vRegBotZ + 1e-6 || z >= slabTopZ - 1e-6) return 0;
      const t = 1 - Math.abs(z - vRegMidZ) / vRegHalf;
      return Math.max(0, t) * (isLug ? -pLug : pSocket);
    };

    const enableShiplap = Boolean(opts.enableShiplap) && slabThickness >= 0.45;
    const lapClearance = SEAM_SHIPLAP_CLEARANCE_MM;
    const minSeamScale = Math.min(
      1,
      ((opts.hasBot || opts.hasTop) ? widthMm : 28) / 28,
      ((opts.hasLeft || opts.hasRight) ? heightMm : 28) / 28
    );
    const maxLapDepth = Math.max(0.2, CONNECTOR_NECK_U_MM * minSeamScale - lapClearance - 0.15);
    const lapDepth = enableShiplap
      ? Math.min(
          opts.shiplapDepthMm ?? DEFAULT_SEAM_SHIPLAP_DEPTH_MM,
          maxLapDepth,
          Math.max(0.25, (slabThickness - lapClearance) * 0.6)
        )
      : 0;
    const zMaleStart = slabBottomZ + lapClearance;
    const zMaleEnd = Math.min(slabTopZ, zMaleStart + lapDepth);
    const zFemaleStart = slabBottomZ;
    const zFemaleEnd = Math.min(slabTopZ, slabBottomZ + lapDepth + lapClearance);
    const vLugExtra = enableShiplap ? Math.min(0.32, Math.max(0, slabTopZ - zMaleEnd)) : 0;
    const zLugEnd = Math.min(slabTopZ, zMaleEnd + vLugExtra);
    const lapUAtZ = (z: number, isMale: boolean): number => {
      if (!enableShiplap || lapDepth <= 1e-5) return 0;
      if (isMale) {
        if (z <= zMaleStart + 1e-6) return 0;
        if (z >= zMaleEnd - 1e-6) return -lapDepth;
        return -lapDepth * ((z - zMaleStart) / Math.max(1e-6, zMaleEnd - zMaleStart));
      }
      if (z <= zFemaleStart + 1e-6) return 0;
      if (z >= zFemaleEnd - 1e-6) return lapDepth + lapClearance;
      return (lapDepth + lapClearance) * ((z - zFemaleStart) / Math.max(1e-6, zFemaleEnd - zFemaleStart));
    };
    const lapLugUAtZ = (z: number, isLug: boolean): number => {
      if (!enableShiplap || lapDepth <= 1e-5) return vRegUAtZ(z, isLug);
      if (isLug) {
        const maxMale = lapDepth + vLugExtra;
        if (z <= zMaleStart + 1e-6) return 0;
        if (z >= zLugEnd - 1e-6) return -maxMale;
        return -maxMale * ((z - zMaleStart) / Math.max(1e-6, zLugEnd - zMaleStart));
      }
      const maxFemale = lapDepth + lapClearance + vLugExtra;
      if (z <= zFemaleStart + 1e-6) return 0;
      if (z >= zLugEnd - 1e-6) return maxFemale;
      return maxFemale * ((z - zFemaleStart) / Math.max(1e-6, zLugEnd - zFemaleStart));
    };
    const hasSeamOnSide = (side: 'bot' | 'right' | 'top' | 'left'): boolean =>
      (side === 'bot' && opts.hasBot) ||
      (side === 'top' && opts.hasTop) ||
      (side === 'left' && opts.hasLeft) ||
      (side === 'right' && opts.hasRight);
    const edgeLapU = (side: 'bot' | 'right' | 'top' | 'left', z: number): number => {
      if (!enableShiplap || !hasSeamOnSide(side)) return 0;
      return lapUAtZ(z, side === 'bot' || side === 'right');
    };
    const cornerAtZ = (ei: number, z: number): Point2D => {
      if (ei === 0) return { x: edgeLapU('left', z), y: edgeLapU('bot', z) };
      if (ei === 1) return { x: widthMm - edgeLapU('right', z), y: edgeLapU('bot', z) };
      if (ei === 2) return { x: widthMm - edgeLapU('right', z), y: heightMm - edgeLapU('top', z) };
      return { x: edgeLapU('left', z), y: heightMm - edgeLapU('top', z) };
    };

    const tol = opts.pocketToleranceOffsetMm ?? 0;
    const drawHalf = Math.max(0, opts.drawMm) * 0.5;

    const toXY = (side: 'bot' | 'right' | 'top' | 'left', s: number, u: number): Point2D => {
      if (side === 'bot') return { x: s, y: u };
      if (side === 'top') return { x: s, y: heightMm - u };
      if (side === 'left') return { x: u, y: s };
      return { x: widthMm - u, y: s };
    };

    type EdgeFeature = {
      kind: 'pocket' | 'lug' | 'socket' | 'notch';
      pos: number;
      spanPerp: number;
      seamLen: number;
      hasOppSeam: boolean;
    };

    const minSpan = Math.min(widthMm, heightMm);
    const hasPerpSeamPair = (opts.hasTop || opts.hasBot) && (opts.hasLeft || opts.hasRight);
    const basePocketLen =
      hasPerpSeamPair && minSpan < 64
        ? Math.min(CONNECTOR_POCKET_LEN_MM, Math.max(5.0, minSpan * 0.2))
        : CONNECTOR_POCKET_LEN_MM;

    const pocketDimsFor = (feat: EdgeFeature) => {
      const pocketLen =
        feat.spanPerp < 42
          ? Math.min(basePocketLen, Math.max(4.0, feat.spanPerp * 0.36))
          : basePocketLen;
      const scale = feat.seamLen < 28 ? feat.seamLen / 28 : 1;
      const lobeHalfW =
        CONNECTOR_THROAT_HALF_W_MM +
        CONNECTOR_DOVETAIL_SLOPE * Math.max(1.0, pocketLen - CONNECTOR_NECK_U_MM);
      const bossHalfW = lobeHalfW * scale + 2.3;
      const bossDepthU = Math.min(
        feat.spanPerp * (feat.hasOppSeam ? 0.42 : 0.75),
        pocketLen + drawHalf + 3.0
      );
      return { pocketLen, scale, lobeHalfW, bossHalfW, bossDepthU };
    };

    const buildEdgeFeatures = (side: 'bot' | 'right' | 'top' | 'left'): EdgeFeature[] => {
      const seamLen = side === 'bot' || side === 'top' ? widthMm : heightMm;
      const spanPerp = side === 'bot' || side === 'top' ? heightMm : widthMm;
      const hasSeam = hasSeamOnSide(side);
      const hasOppSeam =
        (side === 'bot' && opts.hasTop) ||
        (side === 'top' && opts.hasBot) ||
        (side === 'left' && opts.hasRight) ||
        (side === 'right' && opts.hasLeft);

      const feats: EdgeFeature[] = [];
      if (hasSeam) {
        const isMale = side === 'bot' || side === 'right';
        const adjStart = side === 'bot' || side === 'top' ? opts.hasLeft : opts.hasBot;
        const adjEnd = side === 'bot' || side === 'top' ? opts.hasRight : opts.hasTop;
        const probeDims = pocketDimsFor({
          kind: 'pocket',
          pos: seamLen * 0.5,
          spanPerp,
          seamLen,
          hasOppSeam,
        });
        const halfKeep = hasBoss ? probeDims.bossHalfW : probeDims.lobeHalfW;
        const cornerMargin =
          (hasBoss
            ? probeDims.bossDepthU + probeDims.bossHalfW
            : probeDims.pocketLen + probeDims.lobeHalfW + drawHalf) + 1.2;
        const minPos = adjStart ? cornerMargin : halfKeep + 0.5;
        const maxPos = adjEnd ? seamLen - cornerMargin : seamLen - halfKeep - 0.5;
        const pocketPos = getPocketPositionsAlongSeam(seamLen);
        const placedPockets: number[] = [];
        for (const rawPos of pocketPos) {
          if (maxPos < minPos) break;
          const pos = Math.max(minPos, Math.min(maxPos, rawPos));
          if (placedPockets.every((p) => Math.abs(pos - p) >= halfKeep * 2 + 1.5)) {
            placedPockets.push(pos);
            feats.push({ kind: 'pocket', pos, spanPerp, seamLen, hasOppSeam });
          }
        }
        const regPos = getRegistrationPositionsAlongSeam(seamLen);
        for (const pos of regPos) {
          if (pos < (adjStart ? 4.0 : 2.5) || pos > seamLen - (adjEnd ? 4.0 : 2.5)) continue;
          const clear = placedPockets.every((p) => Math.abs(pos - p) >= halfKeep + 3.5);
          if (clear) {
            feats.push({ kind: isMale ? 'lug' : 'socket', pos, spanPerp, seamLen, hasOppSeam });
          }
        }
      } else if (opts.edgeNotches && opts.edgeNotches.side === side && opts.edgeNotches.count > 0) {
        const count = opts.edgeNotches.count;
        const pitch = Math.min(5.0, (seamLen - 16) / Math.max(1, count));
        for (let i = 0; i < count; i++) {
          const pos = seamLen * 0.5 + (i - (count - 1) * 0.5) * pitch;
          feats.push({ kind: 'notch', pos, spanPerp, seamLen, hasOppSeam: false });
        }
      }

      const ascending = side === 'bot' || side === 'right';
      feats.sort((a, b) => (ascending ? a.pos - b.pos : b.pos - a.pos));
      return feats;
    };

    const ucProfile = resolvePocketUndercutProfile(pocketDepthMm);
    const zUcBot = pocketFloorZ + ucProfile.undercutBottomDzMm;
    const zUcTop = pocketFloorZ + ucProfile.undercutTopDzMm;
    const undercutAtDz = (dz: number): number => {
      if (dz <= ucProfile.undercutBottomDzMm + 1e-6) return ucProfile.undercutDepthMm;
      if (dz >= ucProfile.undercutTopDzMm - 1e-6) return 0;
      return (
        ucProfile.undercutDepthMm *
        ((ucProfile.undercutTopDzMm - dz) /
          Math.max(1e-6, ucProfile.undercutTopDzMm - ucProfile.undercutBottomDzMm))
      );
    };

    const pocketHalfProfile = (feat: EdgeFeature, dz: number) => {
      const dims = pocketDimsFor(feat);
      const taper = CONNECTOR_Z_TAPER_SLOPE * (dz - pocketDepthMm);
      const taperPad =
        CONNECTOR_Z_TAPER_SLOPE * (Math.max(dz, ucProfile.undercutTopDzMm) - pocketDepthMm);
      const uc = undercutAtDz(dz) * dims.scale;
      const wMouth = Math.max(1.2, (CONNECTOR_THROAT_HALF_W_MM + tol) * dims.scale + taper);
      const uNeck = CONNECTOR_NECK_U_MM * dims.scale + drawHalf;
      const uEnd = dims.pocketLen + drawHalf;
      const flankSpan = Math.max(0.5, uEnd - uNeck);
      const uPadStep = uNeck + Math.min(5.2, flankSpan * 0.47);
      const uPadStart = uNeck + Math.min(5.9, flankSpan * 0.54);
      const wBaseAt = (u: number) =>
        CONNECTOR_THROAT_HALF_W_MM + CONNECTOR_DOVETAIL_SLOPE * (u - uNeck);
      const wPadStep = Math.max(wMouth + 0.1, (wBaseAt(uPadStep) + tol) * dims.scale + taper);
      const wPadStart = Math.max(
        wMouth + 0.15,
        (wBaseAt(uPadStart) + tol) * dims.scale + taperPad + uc
      );
      const wEnd = Math.max(wMouth + 0.25, (dims.lobeHalfW + tol) * dims.scale + taperPad + uc);
      return {
        wMouth,
        wPadStep,
        wPadStart,
        wEnd,
        uNeck,
        uPadStep,
        uPadStart,
        uEnd,
        bossHalfW: dims.bossHalfW,
        bossDepthU: dims.bossDepthU,
      };
    };

    const edges: Array<'bot' | 'right' | 'top' | 'left'> = ['bot', 'right', 'top', 'left'];
    const edgeFeats = edges.map((e) => buildEdgeFeatures(e));
    const pocketRefs: Array<{ side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature }> = [];
    for (let ei = 0; ei < 4; ei++) {
      const side = edges[ei];
      const dir = side === 'bot' || side === 'right' ? 1 : -1;
      for (const f of edgeFeats[ei]) {
        if (f.kind === 'pocket') {
          pocketRefs.push({ side, dir, feat: f });
        }
      }
    }

    const buildLoop = (includePockets: boolean, z: number): Point2D[] => {
      const pts: Point2D[] = [];
      const dz = Math.max(0, Math.min(pocketDepthMm, z - pocketFloorZ));

      for (let ei = 0; ei < 4; ei++) {
        const side = edges[ei];
        const dir = side === 'bot' || side === 'right' ? 1 : -1;
        const uEdge = edgeLapU(side, z);
        pts.push(cornerAtZ(ei, z));

        for (const feat of edgeFeats[ei]) {
          if (feat.kind === 'pocket') {
            const { wMouth, wPadStep, wPadStart, wEnd, uNeck, uPadStep, uPadStart, uEnd, bossHalfW } =
              pocketHalfProfile(feat, dz);
            const m0 = toXY(side, feat.pos - dir * wMouth, uEdge);
            const m1 = toXY(side, feat.pos + dir * wMouth, uEdge);
            if (hasBoss) {
              pts.push(toXY(side, feat.pos - dir * bossHalfW, uEdge));
            }
            if (!includePockets) {
              pts.push(m0, m1);
            } else {
              const n0 = toXY(side, feat.pos - dir * wMouth, uNeck);
              const p0 = toXY(side, feat.pos - dir * wPadStep, uPadStep);
              const q0 = toXY(side, feat.pos - dir * wPadStart, uPadStart);
              const b0 = toXY(side, feat.pos - dir * wEnd, uEnd);
              const b1 = toXY(side, feat.pos + dir * wEnd, uEnd);
              const q1 = toXY(side, feat.pos + dir * wPadStart, uPadStart);
              const p1 = toXY(side, feat.pos + dir * wPadStep, uPadStep);
              const n1 = toXY(side, feat.pos + dir * wMouth, uNeck);
              pts.push(m0, n0, p0, q0, b0, b1, q1, p1, n1, m1);
            }
            if (hasBoss) {
              pts.push(toXY(side, feat.pos + dir * bossHalfW, uEdge));
            }
          } else if (feat.kind === 'lug' || feat.kind === 'socket') {
            const isLug = feat.kind === 'lug';
            const wBase = isLug ? 2.6 : 2.75;
            const wTip = enableShiplap
              ? isLug
                ? 2.15
                : 2.25
              : Math.max(0.8, wBase - (isLug ? pLug : pSocket));
            const uTip = lapLugUAtZ(z, isLug);
            pts.push(
              toXY(side, feat.pos - dir * wBase, uEdge),
              toXY(side, feat.pos - dir * wTip, uTip),
              toXY(side, feat.pos + dir * wTip, uTip),
              toXY(side, feat.pos + dir * wBase, uEdge)
            );
          } else {
            const halfW = 0.9;
            pts.push(
              toXY(side, feat.pos - dir * halfW, 0),
              toXY(side, feat.pos, 1.0),
              toXY(side, feat.pos + dir * halfW, 0)
            );
          }
        }
      }
      return pts;
    };

    const buildSlabTopCapLoop = (z: number): Point2D[] => {
      const pts: Point2D[] = [];
      for (let ei = 0; ei < 4; ei++) {
        const side = edges[ei];
        const dir = side === 'bot' || side === 'right' ? 1 : -1;
        const uEdge = edgeLapU(side, z);
        pts.push(cornerAtZ(ei, z));
        for (const feat of edgeFeats[ei]) {
          if (feat.kind === 'pocket') {
            const { bossHalfW, bossDepthU } = pocketHalfProfile(feat, Math.max(0, z - pocketFloorZ));
            pts.push(
              toXY(side, feat.pos - dir * bossHalfW, uEdge),
              toXY(side, feat.pos - dir * bossHalfW, bossDepthU),
              toXY(side, feat.pos + dir * bossHalfW, bossDepthU),
              toXY(side, feat.pos + dir * bossHalfW, uEdge)
            );
          } else if (feat.kind === 'lug' || feat.kind === 'socket') {
            const isLug = feat.kind === 'lug';
            const wBase = isLug ? 2.6 : 2.75;
            const wTip = enableShiplap
              ? isLug
                ? 2.15
                : 2.25
              : Math.max(0.8, wBase - (isLug ? pLug : pSocket));
            const uTip = lapLugUAtZ(z, isLug);
            pts.push(
              toXY(side, feat.pos - dir * wBase, uEdge),
              toXY(side, feat.pos - dir * wTip, uTip),
              toXY(side, feat.pos + dir * wTip, uTip),
              toXY(side, feat.pos + dir * wBase, uEdge)
            );
          } else {
            const halfW = 0.9;
            pts.push(
              toXY(side, feat.pos - dir * halfW, 0),
              toXY(side, feat.pos, 1.0),
              toXY(side, feat.pos + dir * halfW, 0)
            );
          }
        }
      }
      return pts;
    };

    const buildPocketFloorLoop = (ref: { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature }): Point2D[] => {
      const { wMouth, wPadStep, wPadStart, wEnd, uNeck, uPadStep, uPadStart, uEnd } =
        pocketHalfProfile(ref.feat, 0);
      const uFront = edgeLapU(ref.side, Math.min(slabTopZ, pocketFloorZ));
      const m0 = toXY(ref.side, ref.feat.pos - ref.dir * wMouth, uFront);
      const n0 = toXY(ref.side, ref.feat.pos - ref.dir * wMouth, uNeck);
      const p0 = toXY(ref.side, ref.feat.pos - ref.dir * wPadStep, uPadStep);
      const q0 = toXY(ref.side, ref.feat.pos - ref.dir * wPadStart, uPadStart);
      const b0 = toXY(ref.side, ref.feat.pos - ref.dir * wEnd, uEnd);
      const b1 = toXY(ref.side, ref.feat.pos + ref.dir * wEnd, uEnd);
      const q1 = toXY(ref.side, ref.feat.pos + ref.dir * wPadStart, uPadStart);
      const p1 = toXY(ref.side, ref.feat.pos + ref.dir * wPadStep, uPadStep);
      const n1 = toXY(ref.side, ref.feat.pos + ref.dir * wMouth, uNeck);
      const m1 = toXY(ref.side, ref.feat.pos + ref.dir * wMouth, uFront);
      return ensureWinding([m0, m1, n1, p1, q1, b1, b0, q0, p0, n0], true);
    };

    const buildBossPedestalLoop = (
      ref: { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature }
    ): Point2D[] => {
      const { wMouth, bossHalfW, bossDepthU } = pocketHalfProfile(ref.feat, 0);
      const uFront = edgeLapU(ref.side, slabTopZ);
      return [
        toXY(ref.side, ref.feat.pos - ref.dir * bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos - ref.dir * wMouth, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * wMouth, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * bossHalfW, bossDepthU),
        toXY(ref.side, ref.feat.pos - ref.dir * bossHalfW, bossDepthU),
      ];
    };

    const buildBossULoop = (
      ref: { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature },
      dz: number
    ): Point2D[] => {
      const { wMouth, wPadStep, wPadStart, wEnd, uNeck, uPadStep, uPadStart, uEnd, bossHalfW, bossDepthU } =
        pocketHalfProfile(ref.feat, dz);
      const uFront = edgeLapU(ref.side, slabTopZ);
      return [
        toXY(ref.side, ref.feat.pos - ref.dir * bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos - ref.dir * wMouth, uFront),
        toXY(ref.side, ref.feat.pos - ref.dir * wMouth, uNeck),
        toXY(ref.side, ref.feat.pos - ref.dir * wPadStep, uPadStep),
        toXY(ref.side, ref.feat.pos - ref.dir * wPadStart, uPadStart),
        toXY(ref.side, ref.feat.pos - ref.dir * wEnd, uEnd),
        toXY(ref.side, ref.feat.pos + ref.dir * wEnd, uEnd),
        toXY(ref.side, ref.feat.pos + ref.dir * wPadStart, uPadStart),
        toXY(ref.side, ref.feat.pos + ref.dir * wPadStep, uPadStep),
        toXY(ref.side, ref.feat.pos + ref.dir * wMouth, uNeck),
        toXY(ref.side, ref.feat.pos + ref.dir * wMouth, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * bossHalfW, bossDepthU),
        toXY(ref.side, ref.feat.pos - ref.dir * bossHalfW, bossDepthU),
      ];
    };

    const emitCap = (loop: Point2D[], z: number, faceUp: boolean) => {
      const { coords, indices } = triangulateLoopWithExactBoundary(loop);
      const count = coords.length / 2;
      const ids = new Array<number>(count);
      for (let i = 0; i < count; i++) {
        ids[i] = this.addVertex(coords[i * 2], coords[i * 2 + 1], z);
      }
      for (let t = 0; t < indices.length; t += 3) {
        const a = indices[t];
        const b = indices[t + 1];
        const c = indices[t + 2];
        if (faceUp) {
          this.tris.push(ids[a], ids[b], ids[c]);
        } else {
          this.tris.push(ids[a], ids[c], ids[b]);
        }
      }
    };

    const emitBand = (loop0: Point2D[], z0: number, loop1: Point2D[], z1: number) => {
      const n = loop0.length;
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        const b0 = this.addVertex(loop0[i].x, loop0[i].y, z0);
        const b1 = this.addVertex(loop0[next].x, loop0[next].y, z0);
        const t0 = this.addVertex(loop1[i].x, loop1[i].y, z1);
        const t1 = this.addVertex(loop1[next].x, loop1[next].y, z1);
        this.tris.push(b0, b1, t1);
        this.tris.push(b0, t1, t0);
      }
    };

    const rawSlabZs = [slabBottomZ, slabTopZ, vRegBotZ, vRegMidZ];
    if (enableShiplap) {
      rawSlabZs.push(zMaleStart, zMaleEnd, zFemaleStart, zFemaleEnd, zLugEnd);
    }
    if (pocketFloorZ > slabBottomZ + 1e-5 && pocketFloorZ < slabTopZ - 1e-5) {
      rawSlabZs.push(pocketFloorZ);
    }
    if (zUcBot > pocketFloorZ + 1e-5 && zUcBot < slabTopZ - 1e-5) {
      rawSlabZs.push(zUcBot);
    }
    if (zUcTop > pocketFloorZ + 1e-5 && zUcTop < slabTopZ - 1e-5) {
      rawSlabZs.push(zUcTop);
    }
    rawSlabZs.sort((a, b) => a - b);
    const slabZs: number[] = [];
    for (const z of rawSlabZs) {
      if (z < slabBottomZ - 1e-5 || z > slabTopZ + 1e-5) continue;
      const cz = Math.max(slabBottomZ, Math.min(slabTopZ, z));
      if (slabZs.length === 0 || cz - slabZs[slabZs.length - 1] > 1e-4) {
        slabZs.push(cz);
      }
    }

    const emitBossBands = (
      ref: { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature },
      zMin: number,
      zMax: number
    ) => {
      const candidates = [zMin, zUcBot, zUcTop, zMax]
        .filter((z) => z >= zMin - 1e-5 && z <= zMax + 1e-5)
        .map((z) => Math.max(zMin, Math.min(zMax, z)))
        .sort((a, b) => a - b);
      const stops: number[] = [];
      for (const z of candidates) {
        if (stops.length === 0 || z - stops[stops.length - 1] > 1e-4) {
          stops.push(z);
        }
      }
      for (let i = 0; i < stops.length - 1; i++) {
        const za = stops[i];
        const zb = stops[i + 1];
        if (zb - za <= 1e-5) continue;
        emitBand(buildBossULoop(ref, za - pocketFloorZ), za, buildBossULoop(ref, zb - pocketFloorZ), zb);
      }
    };

    const emitSlabBands = (zMin: number, zMax: number, includePockets: boolean) => {
      const segZs = slabZs.filter((z) => z >= zMin - 1e-5 && z <= zMax + 1e-5);
      for (let i = 0; i < segZs.length - 1; i++) {
        const za = segZs[i];
        const zb = segZs[i + 1];
        if (zb - za <= 1e-5) continue;
        emitBand(buildLoop(includePockets, za), za, buildLoop(includePockets, zb), zb);
      }
    };

    const floorInSlab = pocketFloorZ > slabBottomZ + 1e-5 && pocketFloorZ < slabTopZ - 1e-5;

    if (!hasBoss) {
      if (pocketFloorZ > slabBottomZ + 1e-5) {
        emitCap(buildLoop(false, slabBottomZ), slabBottomZ, false);
        emitSlabBands(slabBottomZ, pocketFloorZ, false);
        for (const ref of pocketRefs) {
          emitCap(buildPocketFloorLoop(ref), pocketFloorZ, true);
        }
        emitSlabBands(pocketFloorZ, slabTopZ, true);
        emitCap(buildLoop(true, slabTopZ), slabTopZ, true);
      } else {
        emitCap(buildLoop(true, pocketFloorZ), pocketFloorZ, false);
        emitSlabBands(pocketFloorZ, slabTopZ, true);
        emitCap(buildLoop(true, slabTopZ), slabTopZ, true);
      }
    } else if (floorInSlab) {
      emitCap(buildLoop(false, slabBottomZ), slabBottomZ, false);
      emitSlabBands(slabBottomZ, pocketFloorZ, false);
      for (const ref of pocketRefs) {
        emitCap(buildPocketFloorLoop(ref), pocketFloorZ, true);
      }
      emitSlabBands(pocketFloorZ, slabTopZ, true);
      emitCap(buildSlabTopCapLoop(slabTopZ), slabTopZ, true);
      for (const ref of pocketRefs) {
        emitBossBands(ref, slabTopZ, effectiveBossTopZ);
        emitCap(buildBossULoop(ref, pocketDepthMm), effectiveBossTopZ, true);
      }
    } else {
      emitCap(buildLoop(false, slabBottomZ), slabBottomZ, false);
      emitSlabBands(slabBottomZ, slabTopZ, false);
      emitCap(buildSlabTopCapLoop(slabTopZ), slabTopZ, true);
      for (const ref of pocketRefs) {
        if (pocketFloorZ > slabTopZ + 1e-5) {
          const pedLoop = buildBossPedestalLoop(ref);
          emitBand(pedLoop, slabTopZ, pedLoop, pocketFloorZ);
        }
        emitCap(buildPocketFloorLoop(ref), pocketFloorZ, true);
        emitBossBands(ref, pocketFloorZ, effectiveBossTopZ);
        emitCap(buildBossULoop(ref, pocketDepthMm), effectiveBossTopZ, true);
      }
    }

    return pocketRefs.length;
  }

  public emitBackedSlabWithTabSlots(
    widthMm: number,
    heightMm: number,
    slabBottomZ: number,
    pocketFloorZ: number,
    slabTopZ: number,
    bossTopZ: number,
    tabStyle: 'tab-hook' | 'tab-dovetail',
    slotWallClearanceMm: number,
    opts: SeamFeatureEdgeOptions
  ): number {
    if (slabTopZ <= slabBottomZ + 1e-6) return 0;
    this.beginShell();

    const effectiveBossTopZ = Math.max(slabTopZ, bossTopZ);
    const hasBoss = effectiveBossTopZ > slabTopZ + 1e-5;
    const pocketDepthMm = Math.max(0.4, effectiveBossTopZ - pocketFloorZ);
    const slabThickness = Math.max(0.05, slabTopZ - slabBottomZ);
    const vRegSpan = Math.min(1.0, slabThickness * 0.85);
    const vRegBotZ = Math.max(slabBottomZ + 0.15, slabTopZ - vRegSpan);
    const vRegMidZ = (vRegBotZ + slabTopZ) * 0.5;
    const vRegHalf = Math.max(0.05, (slabTopZ - vRegBotZ) * 0.5);
    const pLug = Math.min(0.45, vRegHalf * 0.7);
    const pSocket = Math.min(0.6, vRegHalf * 1.0);
    const vRegUAtZ = (z: number, isLug: boolean): number => {
      if (z <= vRegBotZ + 1e-6 || z >= slabTopZ - 1e-6) return 0;
      const t = 1 - Math.abs(z - vRegMidZ) / vRegHalf;
      return Math.max(0, t) * (isLug ? -pLug : pSocket);
    };

    const enableShiplap = Boolean(opts.enableShiplap) && slabThickness >= 0.45;
    const lapClearance = SEAM_SHIPLAP_CLEARANCE_MM;
    const minSeamScale = Math.min(
      1,
      ((opts.hasBot || opts.hasTop) ? widthMm : 28) / 28,
      ((opts.hasLeft || opts.hasRight) ? heightMm : 28) / 28
    );
    const maxLapDepth = Math.max(0.2, CONNECTOR_NECK_U_MM * minSeamScale - lapClearance - 0.15);
    const lapDepth = enableShiplap
      ? Math.min(
          opts.shiplapDepthMm ?? DEFAULT_SEAM_SHIPLAP_DEPTH_MM,
          maxLapDepth,
          Math.max(0.25, (slabThickness - lapClearance) * 0.6)
        )
      : 0;
    const zMaleStart = slabBottomZ + lapClearance;
    const zMaleEnd = Math.min(slabTopZ, zMaleStart + lapDepth);
    const zFemaleStart = slabBottomZ;
    const zFemaleEnd = Math.min(slabTopZ, slabBottomZ + lapDepth + lapClearance);
    const vLugExtra = enableShiplap ? Math.min(0.32, Math.max(0, slabTopZ - zMaleEnd)) : 0;
    const zLugEnd = Math.min(slabTopZ, zMaleEnd + vLugExtra);
    const lapUAtZ = (z: number, isMale: boolean): number => {
      if (!enableShiplap || lapDepth <= 1e-5) return 0;
      if (isMale) {
        if (z <= zMaleStart + 1e-6) return 0;
        if (z >= zMaleEnd - 1e-6) return -lapDepth;
        return -lapDepth * ((z - zMaleStart) / Math.max(1e-6, zMaleEnd - zMaleStart));
      }
      if (z <= zFemaleStart + 1e-6) return 0;
      if (z >= zFemaleEnd - 1e-6) return lapDepth + lapClearance;
      return (lapDepth + lapClearance) * ((z - zFemaleStart) / Math.max(1e-6, zFemaleEnd - zFemaleStart));
    };
    const lapLugUAtZ = (z: number, isLug: boolean): number => {
      if (!enableShiplap || lapDepth <= 1e-5) return vRegUAtZ(z, isLug);
      if (isLug) {
        const maxMale = lapDepth + vLugExtra;
        if (z <= zMaleStart + 1e-6) return 0;
        if (z >= zLugEnd - 1e-6) return -maxMale;
        return -maxMale * ((z - zMaleStart) / Math.max(1e-6, zLugEnd - zMaleStart));
      }
      const maxFemale = lapDepth + lapClearance + vLugExtra;
      if (z <= zFemaleStart + 1e-6) return 0;
      if (z >= zLugEnd - 1e-6) return maxFemale;
      return maxFemale * ((z - zFemaleStart) / Math.max(1e-6, zLugEnd - zFemaleStart));
    };
    const hasSeamOnSide = (side: 'bot' | 'right' | 'top' | 'left'): boolean =>
      (side === 'bot' && opts.hasBot) ||
      (side === 'top' && opts.hasTop) ||
      (side === 'left' && opts.hasLeft) ||
      (side === 'right' && opts.hasRight);
    const edgeLapU = (side: 'bot' | 'right' | 'top' | 'left', z: number): number => {
      if (!enableShiplap || !hasSeamOnSide(side)) return 0;
      return lapUAtZ(z, side === 'bot' || side === 'right');
    };
    const cornerAtZ = (ei: number, z: number): Point2D => {
      if (ei === 0) return { x: edgeLapU('left', z), y: edgeLapU('bot', z) };
      if (ei === 1) return { x: widthMm - edgeLapU('right', z), y: edgeLapU('bot', z) };
      if (ei === 2) return { x: widthMm - edgeLapU('right', z), y: heightMm - edgeLapU('top', z) };
      return { x: edgeLapU('left', z), y: heightMm - edgeLapU('top', z) };
    };
    const toXY = (side: 'bot' | 'right' | 'top' | 'left', s: number, u: number): Point2D => {
      if (side === 'bot') return { x: s, y: u };
      if (side === 'top') return { x: s, y: heightMm - u };
      if (side === 'left') return { x: u, y: s };
      return { x: widthMm - u, y: s };
    };

    const rawCavityH =
      tabStyle === 'tab-hook' ? TAB_HOOK_CAVITY_H_MM : TAB_DOVETAIL_LATCH_CAVITY_H_MM;
    const zLipBot = round4(
      pocketFloorZ + Math.min(rawCavityH, Math.max(0.2, pocketDepthMm - 0.4))
    );
    const clr = Math.max(0.05, Math.min(0.45, slotWallClearanceMm));

    type EdgeFeature = {
      kind: 'slot' | 'lug' | 'socket' | 'notch';
      pos: number;
      spanPerp: number;
      seamLen: number;
      hasOppSeam: boolean;
    };

    const minSpan = Math.min(widthMm, heightMm);
    const hasPerpSeamPair = (opts.hasTop || opts.hasBot) && (opts.hasLeft || opts.hasRight);

    const slotDimsFor = (feat: EdgeFeature) => {
      const baseLen = tabStyle === 'tab-hook' ? TAB_HOOK_SLOT_LEN_MM : TAB_DOVETAIL_LATCH_BAY_LEN_MM;
      const limitLen = feat.hasOppSeam
        ? feat.spanPerp < 46
          ? feat.spanPerp * 0.38
          : baseLen
        : feat.spanPerp < 32
          ? feat.spanPerp * 0.65
          : baseLen;
      const perpCap = hasPerpSeamPair && minSpan < 70 ? Math.max(6.0, minSpan * 0.25) : baseLen;
      const lenScale = Math.min(1, Math.max(0.25, Math.min(limitLen, perpCap) / baseLen));
      const wScale = feat.seamLen < 28 ? feat.seamLen / 28 : 1;
      if (tabStyle === 'tab-hook') {
        const wThroat = (TAB_HOOK_SHAFT_HALF_W_MM + clr) * wScale;
        const wRecess = (TAB_HOOK_OUTER_HALF_W_MM + clr + 0.1) * wScale;
        const uThroat = TAB_HOOK_THROAT_LEN_MM * lenScale;
        const uEnd = TAB_HOOK_SLOT_LEN_MM * lenScale;
        const bossHalfW = wRecess + 2.0;
        const bossDepthU = Math.min(
          feat.spanPerp * (feat.hasOppSeam ? 0.44 : 0.72),
          uEnd + 2.0
        );
        return {
          wThroat,
          wRecess,
          wHead: wRecess,
          wBay: wThroat,
          uNeck: uThroat,
          uThroat,
          uEnd,
          uBay: uEnd,
          bossHalfW,
          bossDepthU,
        };
      }
      const wThroat = (TAB_DOVETAIL_THROAT_HALF_W_MM + clr) * wScale;
      const wHead = (TAB_DOVETAIL_HEAD_HALF_W_MM + clr) * wScale;
      const wBay = TAB_DOVETAIL_LATCH_BAY_HALF_W_MM * wScale;
      const uNeck = TAB_DOVETAIL_NECK_LEN_MM * lenScale;
      const uEnd = TAB_DOVETAIL_END_LEN_MM * lenScale;
      const uBay = TAB_DOVETAIL_LATCH_BAY_LEN_MM * lenScale;
      const bossHalfW = wHead + 1.8;
      const bossDepthU = Math.min(
        feat.spanPerp * (feat.hasOppSeam ? 0.44 : 0.72),
        uBay + 2.0
      );
      return {
        wThroat,
        wRecess: wHead,
        wHead,
        wBay,
        uNeck,
        uThroat: uNeck,
        uEnd,
        uBay,
        bossHalfW,
        bossDepthU,
      };
    };

    const buildEdgeFeatures = (side: 'bot' | 'right' | 'top' | 'left'): EdgeFeature[] => {
      const seamLen = side === 'bot' || side === 'top' ? widthMm : heightMm;
      const spanPerp = side === 'bot' || side === 'top' ? heightMm : widthMm;
      const hasSeam = hasSeamOnSide(side);
      const hasOppSeam =
        (side === 'bot' && opts.hasTop) ||
        (side === 'top' && opts.hasBot) ||
        (side === 'left' && opts.hasRight) ||
        (side === 'right' && opts.hasLeft);

      const feats: EdgeFeature[] = [];
      if (hasSeam) {
        const isMale = side === 'bot' || side === 'right';
        const adjStart = side === 'bot' || side === 'top' ? opts.hasLeft : opts.hasBot;
        const adjEnd = side === 'bot' || side === 'top' ? opts.hasRight : opts.hasTop;
        const probeDims = slotDimsFor({
          kind: 'slot',
          pos: seamLen * 0.5,
          spanPerp,
          seamLen,
          hasOppSeam,
        });
        const halfKeep = hasBoss ? probeDims.bossHalfW : probeDims.wRecess;
        const cornerMargin =
          (hasBoss
            ? probeDims.bossDepthU + probeDims.bossHalfW
            : probeDims.uBay + probeDims.wRecess) + 1.2;
        const minPos = adjStart ? cornerMargin : halfKeep + 0.5;
        const maxPos = adjEnd ? seamLen - cornerMargin : seamLen - halfKeep - 0.5;
        const slotPos = getPocketPositionsAlongSeam(seamLen);
        const placedSlots: number[] = [];
        for (const rawPos of slotPos) {
          if (maxPos < minPos) break;
          const pos = Math.max(minPos, Math.min(maxPos, rawPos));
          if (placedSlots.every((p) => Math.abs(pos - p) >= halfKeep * 2 + 1.5)) {
            placedSlots.push(pos);
            feats.push({ kind: 'slot', pos, spanPerp, seamLen, hasOppSeam });
          }
        }
        const regPos = getRegistrationPositionsAlongSeam(seamLen);
        for (const pos of regPos) {
          if (pos < (adjStart ? 4.0 : 2.5) || pos > seamLen - (adjEnd ? 4.0 : 2.5)) continue;
          const clear = placedSlots.every((p) => Math.abs(pos - p) >= halfKeep + 3.5);
          if (clear) {
            feats.push({ kind: isMale ? 'lug' : 'socket', pos, spanPerp, seamLen, hasOppSeam });
          }
        }
      } else if (opts.edgeNotches && opts.edgeNotches.side === side && opts.edgeNotches.count > 0) {
        const count = opts.edgeNotches.count;
        const pitch = Math.min(5.0, (seamLen - 16) / Math.max(1, count));
        for (let i = 0; i < count; i++) {
          const pos = seamLen * 0.5 + (i - (count - 1) * 0.5) * pitch;
          feats.push({ kind: 'notch', pos, spanPerp, seamLen, hasOppSeam: false });
        }
      }

      const ascending = side === 'bot' || side === 'right';
      feats.sort((a, b) => (ascending ? a.pos - b.pos : b.pos - a.pos));
      return feats;
    };

    const edges: Array<'bot' | 'right' | 'top' | 'left'> = ['bot', 'right', 'top', 'left'];
    const edgeFeats = edges.map((e) => buildEdgeFeatures(e));
    const slotRefs: Array<{ side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature }> = [];
    for (let ei = 0; ei < 4; ei++) {
      const side = edges[ei];
      const dir = side === 'bot' || side === 'right' ? 1 : -1;
      for (const f of edgeFeats[ei]) {
        if (f.kind === 'slot') slotRefs.push({ side, dir, feat: f });
      }
    }

    const slotInnerPts = (
      side: 'bot' | 'right' | 'top' | 'left',
      dir: number,
      feat: EdgeFeature,
      zone: 'lower' | 'upper',
      uEdge: number
    ): Point2D[] => {
      const d = slotDimsFor(feat);
      const m0 = toXY(side, feat.pos - dir * d.wThroat, uEdge);
      const m1 = toXY(side, feat.pos + dir * d.wThroat, uEdge);
      if (tabStyle === 'tab-hook') {
        const t0 = toXY(side, feat.pos - dir * d.wThroat, d.uThroat);
        const t1 = toXY(side, feat.pos + dir * d.wThroat, d.uThroat);
        const c0 = toXY(side, feat.pos - dir * d.wThroat, d.uEnd);
        const c1 = toXY(side, feat.pos + dir * d.wThroat, d.uEnd);
        if (zone === 'upper') {
          return [m0, t0, c0, c1, t1, m1];
        }
        const r0 = toXY(side, feat.pos - dir * d.wRecess, d.uThroat);
        const e0 = toXY(side, feat.pos - dir * d.wRecess, d.uEnd);
        const e1 = toXY(side, feat.pos + dir * d.wRecess, d.uEnd);
        const r1 = toXY(side, feat.pos + dir * d.wRecess, d.uThroat);
        return [m0, t0, r0, e0, c0, c1, e1, r1, t1, m1];
      }
      const n0 = toXY(side, feat.pos - dir * d.wThroat, d.uNeck);
      const n1 = toXY(side, feat.pos + dir * d.wThroat, d.uNeck);
      const h0 = toXY(side, feat.pos - dir * d.wHead, d.uEnd);
      const h1 = toXY(side, feat.pos + dir * d.wHead, d.uEnd);
      const b0 = toXY(side, feat.pos - dir * d.wBay, d.uEnd);
      const b1 = toXY(side, feat.pos + dir * d.wBay, d.uEnd);
      if (zone === 'upper') {
        return [m0, n0, h0, b0, b1, h1, n1, m1];
      }
      const k0 = toXY(side, feat.pos - dir * d.wBay, d.uBay);
      const k1 = toXY(side, feat.pos + dir * d.wBay, d.uBay);
      return [m0, n0, h0, b0, k0, k1, b1, h1, n1, m1];
    };

    const buildLoop = (zone: 'none' | 'lower' | 'upper', z: number): Point2D[] => {
      const pts: Point2D[] = [];
      for (let ei = 0; ei < 4; ei++) {
        const side = edges[ei];
        const dir = side === 'bot' || side === 'right' ? 1 : -1;
        const uEdge = edgeLapU(side, z);
        pts.push(cornerAtZ(ei, z));
        for (const feat of edgeFeats[ei]) {
          if (feat.kind === 'slot') {
            const d = slotDimsFor(feat);
            if (hasBoss) pts.push(toXY(side, feat.pos - dir * d.bossHalfW, uEdge));
            if (zone === 'none') {
              pts.push(
                toXY(side, feat.pos - dir * d.wThroat, uEdge),
                toXY(side, feat.pos + dir * d.wThroat, uEdge)
              );
            } else {
              pts.push(...slotInnerPts(side, dir, feat, zone, uEdge));
            }
            if (hasBoss) pts.push(toXY(side, feat.pos + dir * d.bossHalfW, uEdge));
          } else if (feat.kind === 'lug' || feat.kind === 'socket') {
            const isLug = feat.kind === 'lug';
            const wBase = isLug ? 2.6 : 2.75;
            const wTip = enableShiplap
              ? isLug
                ? 2.15
                : 2.25
              : Math.max(0.8, wBase - (isLug ? pLug : pSocket));
            const uTip = lapLugUAtZ(z, isLug);
            pts.push(
              toXY(side, feat.pos - dir * wBase, uEdge),
              toXY(side, feat.pos - dir * wTip, uTip),
              toXY(side, feat.pos + dir * wTip, uTip),
              toXY(side, feat.pos + dir * wBase, uEdge)
            );
          } else {
            const halfW = 0.9;
            pts.push(
              toXY(side, feat.pos - dir * halfW, 0),
              toXY(side, feat.pos, 1.0),
              toXY(side, feat.pos + dir * halfW, 0)
            );
          }
        }
      }
      return pts;
    };

    const buildSlabTopCapLoop = (z: number): Point2D[] => {
      const pts: Point2D[] = [];
      for (let ei = 0; ei < 4; ei++) {
        const side = edges[ei];
        const dir = side === 'bot' || side === 'right' ? 1 : -1;
        const uEdge = edgeLapU(side, z);
        pts.push(cornerAtZ(ei, z));
        for (const feat of edgeFeats[ei]) {
          if (feat.kind === 'slot') {
            const d = slotDimsFor(feat);
            pts.push(
              toXY(side, feat.pos - dir * d.bossHalfW, uEdge),
              toXY(side, feat.pos - dir * d.bossHalfW, d.bossDepthU),
              toXY(side, feat.pos + dir * d.bossHalfW, d.bossDepthU),
              toXY(side, feat.pos + dir * d.bossHalfW, uEdge)
            );
          } else if (feat.kind === 'lug' || feat.kind === 'socket') {
            const isLug = feat.kind === 'lug';
            const wBase = isLug ? 2.6 : 2.75;
            const wTip = enableShiplap
              ? isLug
                ? 2.15
                : 2.25
              : Math.max(0.8, wBase - (isLug ? pLug : pSocket));
            const uTip = lapLugUAtZ(z, isLug);
            pts.push(
              toXY(side, feat.pos - dir * wBase, uEdge),
              toXY(side, feat.pos - dir * wTip, uTip),
              toXY(side, feat.pos + dir * wTip, uTip),
              toXY(side, feat.pos + dir * wBase, uEdge)
            );
          } else {
            const halfW = 0.9;
            pts.push(
              toXY(side, feat.pos - dir * halfW, 0),
              toXY(side, feat.pos, 1.0),
              toXY(side, feat.pos + dir * halfW, 0)
            );
          }
        }
      }
      return pts;
    };

    const buildSlotFloorLoop = (
      ref: { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature }
    ): Point2D[] => {
      const uFront = edgeLapU(ref.side, Math.min(slabTopZ, pocketFloorZ));
      return ensureWinding(slotInnerPts(ref.side, ref.dir, ref.feat, 'lower', uFront), true);
    };

    const buildBossPedestalLoop = (
      ref: { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature }
    ): Point2D[] => {
      const d = slotDimsFor(ref.feat);
      const uFront = edgeLapU(ref.side, slabTopZ);
      return [
        toXY(ref.side, ref.feat.pos - ref.dir * d.bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos - ref.dir * d.wThroat, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * d.wThroat, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * d.bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * d.bossHalfW, d.bossDepthU),
        toXY(ref.side, ref.feat.pos - ref.dir * d.bossHalfW, d.bossDepthU),
      ];
    };

    const buildBossULoop = (
      ref: { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature },
      zone: 'lower' | 'upper'
    ): Point2D[] => {
      const d = slotDimsFor(ref.feat);
      const uFront = edgeLapU(ref.side, slabTopZ);
      const inner = slotInnerPts(ref.side, ref.dir, ref.feat, zone, uFront);
      return [
        toXY(ref.side, ref.feat.pos - ref.dir * d.bossHalfW, uFront),
        ...inner,
        toXY(ref.side, ref.feat.pos + ref.dir * d.bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * d.bossHalfW, d.bossDepthU),
        toXY(ref.side, ref.feat.pos - ref.dir * d.bossHalfW, d.bossDepthU),
      ];
    };

    const emitCap = (loop: Point2D[], z: number, faceUp: boolean) => {
      const { coords, indices } = triangulateLoopWithExactBoundary(loop);
      const count = coords.length / 2;
      const ids = new Array<number>(count);
      for (let i = 0; i < count; i++) {
        ids[i] = this.addVertex(coords[i * 2], coords[i * 2 + 1], z);
      }
      for (let t = 0; t < indices.length; t += 3) {
        const a = indices[t];
        const b = indices[t + 1];
        const c = indices[t + 2];
        if (faceUp) {
          this.tris.push(ids[a], ids[b], ids[c]);
        } else {
          this.tris.push(ids[a], ids[c], ids[b]);
        }
      }
    };

    const emitBand = (loop0: Point2D[], z0: number, loop1: Point2D[], z1: number) => {
      const n = loop0.length;
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        const b0 = this.addVertex(loop0[i].x, loop0[i].y, z0);
        const b1 = this.addVertex(loop0[next].x, loop0[next].y, z0);
        const t0 = this.addVertex(loop1[i].x, loop1[i].y, z1);
        const t1 = this.addVertex(loop1[next].x, loop1[next].y, z1);
        this.tris.push(b0, b1, t1);
        this.tris.push(b0, t1, t0);
      }
    };

    const emitCeilingCaps = (
      ref: { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature }
    ) => {
      const d = slotDimsFor(ref.feat);
      if (tabStyle === 'tab-hook') {
        const t0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wThroat, d.uThroat);
        const r0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wRecess, d.uThroat);
        const e0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wRecess, d.uEnd);
        const c0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wThroat, d.uEnd);
        const c1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wThroat, d.uEnd);
        const e1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wRecess, d.uEnd);
        const r1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wRecess, d.uThroat);
        const t1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wThroat, d.uThroat);
        emitCap(ensureWinding([t0, r0, e0, c0], true), zLipBot, false);
        emitCap(ensureWinding([c1, e1, r1, t1], true), zLipBot, false);
      } else {
        const b0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wBay, d.uEnd);
        const k0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wBay, d.uBay);
        const k1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wBay, d.uBay);
        const b1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wBay, d.uEnd);
        emitCap(ensureWinding([b0, k0, k1, b1], true), zLipBot, false);
      }
    };

    const rawSlabZs = [slabBottomZ, slabTopZ, vRegBotZ, vRegMidZ];
    if (enableShiplap) {
      rawSlabZs.push(zMaleStart, zMaleEnd, zFemaleStart, zFemaleEnd, zLugEnd);
    }
    if (pocketFloorZ > slabBottomZ + 1e-5 && pocketFloorZ < slabTopZ - 1e-5) {
      rawSlabZs.push(pocketFloorZ);
    }
    if (zLipBot > slabBottomZ + 1e-5 && zLipBot < slabTopZ - 1e-5) {
      rawSlabZs.push(zLipBot);
    }
    rawSlabZs.sort((a, b) => a - b);
    const slabZs: number[] = [];
    for (const z of rawSlabZs) {
      if (z < slabBottomZ - 1e-5 || z > slabTopZ + 1e-5) continue;
      const cz = Math.max(slabBottomZ, Math.min(slabTopZ, z));
      if (slabZs.length === 0 || cz - slabZs[slabZs.length - 1] > 1e-4) {
        slabZs.push(cz);
      }
    }

    const emitSlabBands = (zMin: number, zMax: number, zone: 'none' | 'lower' | 'upper') => {
      const segZs = slabZs.filter((z) => z >= zMin - 1e-5 && z <= zMax + 1e-5);
      for (let i = 0; i < segZs.length - 1; i++) {
        const za = segZs[i];
        const zb = segZs[i + 1];
        if (zb - za <= 1e-5) continue;
        emitBand(buildLoop(zone, za), za, buildLoop(zone, zb), zb);
      }
    };

    const emitBossBands = (
      ref: { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature },
      zMin: number,
      zMax: number
    ) => {
      if (zLipBot > zMin + 1e-5 && zLipBot < zMax - 1e-5) {
        emitBand(buildBossULoop(ref, 'lower'), zMin, buildBossULoop(ref, 'lower'), zLipBot);
        emitCeilingCaps(ref);
        emitBand(buildBossULoop(ref, 'upper'), zLipBot, buildBossULoop(ref, 'upper'), zMax);
      } else if (zLipBot <= zMin + 1e-5) {
        emitBand(buildBossULoop(ref, 'upper'), zMin, buildBossULoop(ref, 'upper'), zMax);
      } else {
        emitBand(buildBossULoop(ref, 'lower'), zMin, buildBossULoop(ref, 'lower'), zMax);
      }
    };

    const floorInSlab = pocketFloorZ > slabBottomZ + 1e-5 && pocketFloorZ < slabTopZ - 1e-5;

    if (!hasBoss) {
      if (pocketFloorZ > slabBottomZ + 1e-5) {
        emitCap(buildLoop('none', slabBottomZ), slabBottomZ, false);
        emitSlabBands(slabBottomZ, pocketFloorZ, 'none');
        for (const ref of slotRefs) emitCap(buildSlotFloorLoop(ref), pocketFloorZ, true);
      } else {
        emitCap(buildLoop('lower', pocketFloorZ), pocketFloorZ, false);
      }
      emitSlabBands(pocketFloorZ, zLipBot, 'lower');
      for (const ref of slotRefs) emitCeilingCaps(ref);
      emitSlabBands(zLipBot, slabTopZ, 'upper');
      emitCap(buildLoop('upper', slabTopZ), slabTopZ, true);
    } else if (floorInSlab) {
      emitCap(buildLoop('none', slabBottomZ), slabBottomZ, false);
      emitSlabBands(slabBottomZ, pocketFloorZ, 'none');
      for (const ref of slotRefs) emitCap(buildSlotFloorLoop(ref), pocketFloorZ, true);
      if (zLipBot < slabTopZ - 1e-5) {
        emitSlabBands(pocketFloorZ, zLipBot, 'lower');
        for (const ref of slotRefs) emitCeilingCaps(ref);
        emitSlabBands(zLipBot, slabTopZ, 'upper');
      } else {
        emitSlabBands(pocketFloorZ, slabTopZ, 'lower');
        if (Math.abs(zLipBot - slabTopZ) <= 1e-5) {
          for (const ref of slotRefs) emitCeilingCaps(ref);
        }
      }
      emitCap(buildSlabTopCapLoop(slabTopZ), slabTopZ, true);
      for (const ref of slotRefs) {
        emitBossBands(ref, slabTopZ, effectiveBossTopZ);
        emitCap(buildBossULoop(ref, 'upper'), effectiveBossTopZ, true);
      }
    } else {
      emitCap(buildLoop('none', slabBottomZ), slabBottomZ, false);
      emitSlabBands(slabBottomZ, slabTopZ, 'none');
      emitCap(buildSlabTopCapLoop(slabTopZ), slabTopZ, true);
      for (const ref of slotRefs) {
        if (pocketFloorZ > slabTopZ + 1e-5) {
          const pedLoop = buildBossPedestalLoop(ref);
          emitBand(pedLoop, slabTopZ, pedLoop, pocketFloorZ);
        }
        emitCap(buildSlotFloorLoop(ref), pocketFloorZ, true);
        emitBossBands(ref, pocketFloorZ, effectiveBossTopZ);
        emitCap(buildBossULoop(ref, 'upper'), effectiveBossTopZ, true);
      }
    }

    return slotRefs.length;
  }

  public emitBackedSlabWithSlideMixed(
    widthMm: number,
    heightMm: number,
    slabBottomZ: number,
    slideFloorZ: number,
    tabFloorZ: number,
    slabTopZ: number,
    bossTopZ: number,
    slotWallClearanceMm: number,
    slideSeamOrientation: SlideSeamOrientation,
    opts: SeamFeatureEdgeOptions
  ): number {
    if (slabTopZ <= slabBottomZ + 1e-6) return 0;
    this.beginShell();

    const effectiveBossTopZ = Math.max(slabTopZ, bossTopZ);
    const hasBoss = effectiveBossTopZ > slabTopZ + 1e-5;
    const slabThickness = Math.max(0.05, slabTopZ - slabBottomZ);
    const vRegSpan = Math.min(1.0, slabThickness * 0.85);
    const vRegBotZ = Math.max(slabBottomZ + 0.15, slabTopZ - vRegSpan);
    const vRegMidZ = (vRegBotZ + slabTopZ) * 0.5;
    const vRegHalf = Math.max(0.05, (slabTopZ - vRegBotZ) * 0.5);
    const pLug = Math.min(0.45, vRegHalf * 0.7);
    const pSocket = Math.min(0.6, vRegHalf * 1.0);
    const vRegUAtZ = (z: number, isLug: boolean): number => {
      if (z <= vRegBotZ + 1e-6 || z >= slabTopZ - 1e-6) return 0;
      const t = 1 - Math.abs(z - vRegMidZ) / vRegHalf;
      return Math.max(0, t) * (isLug ? -pLug : pSocket);
    };

    const enableShiplap = Boolean(opts.enableShiplap) && slabThickness >= 0.45;
    const lapClearance = SEAM_SHIPLAP_CLEARANCE_MM;
    const minSeamScale = Math.min(
      1,
      ((opts.hasBot || opts.hasTop) ? widthMm : 28) / 28,
      ((opts.hasLeft || opts.hasRight) ? heightMm : 28) / 28
    );
    const maxLapDepth = Math.max(0.2, CONNECTOR_NECK_U_MM * minSeamScale - lapClearance - 0.15);
    const lapDepth = enableShiplap
      ? Math.min(
          opts.shiplapDepthMm ?? DEFAULT_SEAM_SHIPLAP_DEPTH_MM,
          maxLapDepth,
          Math.max(0.25, (slabThickness - lapClearance) * 0.6)
        )
      : 0;
    const zMaleStart = slabBottomZ + lapClearance;
    const zMaleEnd = Math.min(slabTopZ, zMaleStart + lapDepth);
    const zFemaleStart = slabBottomZ;
    const zFemaleEnd = Math.min(slabTopZ, slabBottomZ + lapDepth + lapClearance);
    const vLugExtra = enableShiplap ? Math.min(0.32, Math.max(0, slabTopZ - zMaleEnd)) : 0;
    const zLugEnd = Math.min(slabTopZ, zMaleEnd + vLugExtra);
    const lapUAtZ = (z: number, isMale: boolean): number => {
      if (!enableShiplap || lapDepth <= 1e-5) return 0;
      if (isMale) {
        if (z <= zMaleStart + 1e-6) return 0;
        if (z >= zMaleEnd - 1e-6) return -lapDepth;
        return -lapDepth * ((z - zMaleStart) / Math.max(1e-6, zMaleEnd - zMaleStart));
      }
      if (z <= zFemaleStart + 1e-6) return 0;
      if (z >= zFemaleEnd - 1e-6) return lapDepth + lapClearance;
      return (lapDepth + lapClearance) * ((z - zFemaleStart) / Math.max(1e-6, zFemaleEnd - zFemaleStart));
    };
    const lapLugUAtZ = (z: number, isLug: boolean): number => {
      if (!enableShiplap || lapDepth <= 1e-5) return vRegUAtZ(z, isLug);
      if (isLug) {
        const maxMale = lapDepth + vLugExtra;
        if (z <= zMaleStart + 1e-6) return 0;
        if (z >= zLugEnd - 1e-6) return -maxMale;
        return -maxMale * ((z - zMaleStart) / Math.max(1e-6, zLugEnd - zMaleStart));
      }
      const maxFemale = lapDepth + lapClearance + vLugExtra;
      if (z <= zFemaleStart + 1e-6) return 0;
      if (z >= zLugEnd - 1e-6) return maxFemale;
      return maxFemale * ((z - zFemaleStart) / Math.max(1e-6, zLugEnd - zFemaleStart));
    };

    const hasSeamOnSide = (side: 'bot' | 'right' | 'top' | 'left'): boolean =>
      (side === 'bot' && opts.hasBot) ||
      (side === 'top' && opts.hasTop) ||
      (side === 'left' && opts.hasLeft) ||
      (side === 'right' && opts.hasRight);
    const edgeLapU = (side: 'bot' | 'right' | 'top' | 'left', z: number): number => {
      if (!enableShiplap || !hasSeamOnSide(side)) return 0;
      return lapUAtZ(z, side === 'bot' || side === 'right');
    };
    const cornerAtZ = (ei: number, z: number): Point2D => {
      if (ei === 0) return { x: edgeLapU('left', z), y: edgeLapU('bot', z) };
      if (ei === 1) return { x: widthMm - edgeLapU('right', z), y: edgeLapU('bot', z) };
      if (ei === 2) return { x: widthMm - edgeLapU('right', z), y: heightMm - edgeLapU('top', z) };
      return { x: edgeLapU('left', z), y: heightMm - edgeLapU('top', z) };
    };
    const toXY = (side: 'bot' | 'right' | 'top' | 'left', s: number, u: number): Point2D => {
      if (side === 'bot') return { x: s, y: u };
      if (side === 'top') return { x: s, y: heightMm - u };
      if (side === 'left') return { x: u, y: s };
      return { x: widthMm - u, y: s };
    };

    const clr = Math.max(0.05, Math.min(0.45, slotWallClearanceMm));
    const slideDepth = Math.max(0.8, effectiveBossTopZ - slideFloorZ);
    const zSlideVertTop = round4(slideFloorZ + Math.min(SLIDE_BASE_VERT_H_MM, slideDepth * 0.2));
    const zSlideRibTop = round4(slideFloorZ + Math.min(SLIDE_RIB_TOP_H_MM, slideDepth * 0.55));
    const tabDepth = Math.max(0.4, effectiveBossTopZ - tabFloorZ);
    const zTabLipBot = round4(tabFloorZ + Math.min(TAB_HOOK_CAVITY_H_MM, Math.max(0.2, tabDepth - 0.4)));

    const slideURib = (z: number): number => {
      const dz = Math.max(0, z - slideFloorZ);
      const base = SLIDE_RAIL_LEG_IN_BASE_U_MM - clr;
      if (dz <= SLIDE_BASE_VERT_H_MM) return base;
      const effDz = Math.min(dz, zSlideRibTop - slideFloorZ);
      return base + (effDz - SLIDE_BASE_VERT_H_MM);
    };
    const slideUOuter = (z: number): number => {
      const dz = Math.max(0, z - slideFloorZ);
      const base = SLIDE_RAIL_LEG_OUT_BASE_U_MM + clr;
      if (dz <= SLIDE_BASE_VERT_H_MM) return base;
      return Math.max(slideURib(zSlideRibTop) + 0.8, base - (dz - SLIDE_BASE_VERT_H_MM));
    };
    const slideUBayOuter = SLIDE_RAIL_LEG_OUT_BASE_U_MM + clr + SLIDE_BAY_EXTRA_CLEAR_MM;
    const slideUBoss = SLIDE_RAIL_LEG_OUT_BASE_U_MM + clr + SLIDE_BOSS_OUTER_WALL_MM;
    const uD0 = SLIDE_DETENT_BAY_U0_MM;
    const uD1 = SLIDE_DETENT_BAY_U1_MM;

    const tabWThroat = TAB_HOOK_SHAFT_HALF_W_MM + clr;
    const tabWRecess = TAB_HOOK_OUTER_HALF_W_MM + clr + 0.1;
    const tabUThroat = TAB_HOOK_THROAT_LEN_MM;
    const tabUEnd = TAB_HOOK_SLOT_LEN_MM;

    const railOffset = getSlideRailCenterOffsetMm();
    const slideHalfSpan = getSlideSiteTotalSpanMm() * 0.5;

    type EdgeFeature = {
      kind: 'slide' | 'slot' | 'lug' | 'socket' | 'notch';
      pos: number;
      spanPerp: number;
      seamLen: number;
      hasOppSeam: boolean;
    };

    const sideOrientation = (side: 'bot' | 'right' | 'top' | 'left'): 'vertical' | 'horizontal' =>
      side === 'left' || side === 'right' ? 'vertical' : 'horizontal';

    const tabDimsFor = (feat: EdgeFeature) => {
      const limitLen = feat.hasOppSeam
        ? feat.spanPerp < 46
          ? feat.spanPerp * 0.38
          : tabUEnd
        : feat.spanPerp < 32
          ? feat.spanPerp * 0.65
          : tabUEnd;
      const lenScale = Math.min(1, Math.max(0.25, limitLen / tabUEnd));
      const wScale = feat.seamLen < 28 ? feat.seamLen / 28 : 1;
      const wThroat = tabWThroat * wScale;
      const wRecess = tabWRecess * wScale;
      const uThroat = tabUThroat * lenScale;
      const uEnd = tabUEnd * lenScale;
      const bossHalfW = wRecess + 2.0;
      const bossDepthU = Math.min(
        feat.spanPerp * (feat.hasOppSeam ? 0.44 : 0.72),
        uEnd + 2.0
      );
      return { wThroat, wRecess, uThroat, uEnd, bossHalfW, bossDepthU };
    };

    const buildEdgeFeatures = (side: 'bot' | 'right' | 'top' | 'left'): EdgeFeature[] => {
      const seamLen = side === 'bot' || side === 'top' ? widthMm : heightMm;
      const spanPerp = side === 'bot' || side === 'top' ? heightMm : widthMm;
      const hasSeam = hasSeamOnSide(side);
      const hasOppSeam =
        (side === 'bot' && opts.hasTop) ||
        (side === 'top' && opts.hasBot) ||
        (side === 'left' && opts.hasRight) ||
        (side === 'right' && opts.hasLeft);

      const feats: EdgeFeature[] = [];
      if (hasSeam) {
        const isMale = side === 'bot' || side === 'right';
        const adjStart = side === 'bot' || side === 'top' ? opts.hasLeft : opts.hasBot;
        const adjEnd = side === 'bot' || side === 'top' ? opts.hasRight : opts.hasTop;
        const kind = resolveSeamConnectorKind('slide-mixed', sideOrientation(side), slideSeamOrientation);
        if (kind === 'slide') {
          const slidePositions = getSlidePositionsAlongSeam(seamLen, adjStart, adjEnd);
          const placed: number[] = [];
          for (const pos of slidePositions) {
            placed.push(pos);
            feats.push({ kind: 'slide', pos, spanPerp, seamLen, hasOppSeam });
          }
          const regPos = getRegistrationPositionsAlongSeam(seamLen);
          for (const pos of regPos) {
            if (pos < (adjStart ? 4.0 : 2.5) || pos > seamLen - (adjEnd ? 4.0 : 2.5)) continue;
            const clear = placed.every((p) => Math.abs(pos - p) >= slideHalfSpan + 4.0);
            if (clear) {
              feats.push({ kind: isMale ? 'lug' : 'socket', pos, spanPerp, seamLen, hasOppSeam });
            }
          }
        } else {
          const probeDims = tabDimsFor({
            kind: 'slot',
            pos: seamLen * 0.5,
            spanPerp,
            seamLen,
            hasOppSeam,
          });
          const halfKeep = hasBoss ? probeDims.bossHalfW : probeDims.wRecess;
          const cornerMargin = (hasBoss ? slideUBoss : slideUBayOuter) + halfKeep + 1.5;
          const minPos = adjStart ? cornerMargin : halfKeep + 0.5;
          const maxPos = adjEnd ? seamLen - cornerMargin : seamLen - halfKeep - 0.5;
          const slotPos =
            opts.overrideTabSlotPositions && opts.overrideTabSlotPositions.length > 0
              ? opts.overrideTabSlotPositions
              : getPocketPositionsAlongSeam(seamLen);
          const placedSlots: number[] = [];
          for (const rawPos of slotPos) {
            if (maxPos < minPos) break;
            const pos = Math.max(minPos, Math.min(maxPos, rawPos));
            if (placedSlots.every((p) => Math.abs(pos - p) >= halfKeep * 2 + 1.5)) {
              placedSlots.push(pos);
              feats.push({ kind: 'slot', pos, spanPerp, seamLen, hasOppSeam });
            }
          }
          const regPos = getRegistrationPositionsAlongSeam(seamLen);
          for (const pos of regPos) {
            if (pos < (adjStart ? 4.0 : 2.5) || pos > seamLen - (adjEnd ? 4.0 : 2.5)) continue;
            const clear = placedSlots.every((p) => Math.abs(pos - p) >= halfKeep + 3.5);
            if (clear) {
              feats.push({ kind: isMale ? 'lug' : 'socket', pos, spanPerp, seamLen, hasOppSeam });
            }
          }
        }
      } else if (opts.edgeNotches && opts.edgeNotches.side === side && opts.edgeNotches.count > 0) {
        const count = opts.edgeNotches.count;
        const pitch = Math.min(5.0, (seamLen - 16) / Math.max(1, count));
        for (let i = 0; i < count; i++) {
          const pos = seamLen * 0.5 + (i - (count - 1) * 0.5) * pitch;
          feats.push({ kind: 'notch', pos, spanPerp, seamLen, hasOppSeam: false });
        }
      }

      const ascending = side === 'bot' || side === 'right';
      feats.sort((a, b) => (ascending ? a.pos - b.pos : b.pos - a.pos));
      return feats;
    };

    const edges: Array<'bot' | 'right' | 'top' | 'left'> = ['bot', 'right', 'top', 'left'];
    const edgeFeats = edges.map((e) => buildEdgeFeatures(e));
    type FeatureRef = { side: 'bot' | 'right' | 'top' | 'left'; dir: number; feat: EdgeFeature };
    const slideRefs: FeatureRef[] = [];
    const tabRefs: FeatureRef[] = [];
    for (let ei = 0; ei < 4; ei++) {
      const side = edges[ei];
      const dir = side === 'bot' || side === 'right' ? 1 : -1;
      for (const f of edgeFeats[ei]) {
        if (f.kind === 'slide') slideRefs.push({ side, dir, feat: f });
        if (f.kind === 'slot') tabRefs.push({ side, dir, feat: f });
      }
    }

    const slideCoords = (pos: number) => {
      const sRail = pos + railOffset;
      const sStop = sRail - SLIDE_RAIL_LEN_MM * 0.5 - SLIDE_STOP_CLEARANCE_MM;
      const sBossStart = sStop - SLIDE_STOP_WALL_MM;
      const sChanEnd = sRail + SLIDE_RAIL_LEN_MM * 0.5;
      const sBayEndTop = sChanEnd + SLIDE_RAIL_LEN_MM + SLIDE_ENTRY_CLEARANCE_MM;
      const sBayEndBot = sBayEndTop + SLIDE_DETENT_UNDERCUT_MM;
      const sBossEnd = sBayEndBot + SLIDE_ENTRY_END_WALL_MM;
      return { sRail, sBossStart, sStop, sChanEnd, sBayEndTop, sBayEndBot, sBossEnd };
    };

    const slideZoneAt = (zm: number): 'none' | 'lower' | 'upper' => {
      if (zm < slideFloorZ) return 'none';
      if (zm < zSlideRibTop) return 'lower';
      return 'upper';
    };
    const tabZoneAt = (zm: number): 'none' | 'lower' | 'upper' => {
      if (zm < tabFloorZ) return 'none';
      if (zm < zTabLipBot) return 'lower';
      return 'upper';
    };

    const slideInnerPts = (
      side: 'bot' | 'right' | 'top' | 'left',
      feat: EdgeFeature,
      zone: 'none' | 'lower' | 'upper',
      z: number,
      uEdge: number
    ): Point2D[] => {
      const c = slideCoords(feat.pos);
      if (zone === 'none') {
        return [
          toXY(side, c.sStop, uEdge),
          toXY(side, c.sChanEnd, uEdge),
          toXY(side, c.sBayEndTop, uEdge),
        ];
      }
      if (zone === 'lower') {
        const uR = slideURib(z);
        const uO = slideUOuter(z);
        return [
          toXY(side, c.sStop, uEdge),
          toXY(side, c.sChanEnd, uEdge),
          toXY(side, c.sChanEnd, uR),
          toXY(side, c.sStop, uR),
          toXY(side, c.sStop, uO),
          toXY(side, c.sChanEnd, uO),
          toXY(side, c.sChanEnd, slideUBayOuter),
          toXY(side, c.sBayEndTop, slideUBayOuter),
          toXY(side, c.sBayEndTop, uD1),
          toXY(side, c.sBayEndBot, uD1),
          toXY(side, c.sBayEndBot, uD0),
          toXY(side, c.sBayEndTop, uD0),
          toXY(side, c.sBayEndTop, uEdge),
        ];
      }
      const uRT = slideURib(zSlideRibTop);
      const uO = slideUOuter(z);
      return [
        toXY(side, c.sStop, uEdge),
        toXY(side, c.sStop, uRT),
        toXY(side, c.sStop, uO),
        toXY(side, c.sChanEnd, uO),
        toXY(side, c.sChanEnd, slideUBayOuter),
        toXY(side, c.sBayEndTop, slideUBayOuter),
        toXY(side, c.sBayEndTop, uD1),
        toXY(side, c.sBayEndTop, uD0),
        toXY(side, c.sBayEndTop, uEdge),
      ];
    };

    const tabInnerPts = (
      side: 'bot' | 'right' | 'top' | 'left',
      dir: number,
      feat: EdgeFeature,
      zone: 'none' | 'lower' | 'upper',
      uEdge: number
    ): Point2D[] => {
      const d = tabDimsFor(feat);
      const m0 = toXY(side, feat.pos - dir * d.wThroat, uEdge);
      const m1 = toXY(side, feat.pos + dir * d.wThroat, uEdge);
      if (zone === 'none') return [m0, m1];
      const t0 = toXY(side, feat.pos - dir * d.wThroat, d.uThroat);
      const t1 = toXY(side, feat.pos + dir * d.wThroat, d.uThroat);
      const c0 = toXY(side, feat.pos - dir * d.wThroat, d.uEnd);
      const c1 = toXY(side, feat.pos + dir * d.wThroat, d.uEnd);
      if (zone === 'upper') return [m0, t0, c0, c1, t1, m1];
      const r0 = toXY(side, feat.pos - dir * d.wRecess, d.uThroat);
      const e0 = toXY(side, feat.pos - dir * d.wRecess, d.uEnd);
      const e1 = toXY(side, feat.pos + dir * d.wRecess, d.uEnd);
      const r1 = toXY(side, feat.pos + dir * d.wRecess, d.uThroat);
      return [m0, t0, r0, e0, c0, c1, e1, r1, t1, m1];
    };

    const buildLoop = (zm: number, z: number): Point2D[] => {
      const sZone = slideZoneAt(zm);
      const tZone = tabZoneAt(zm);
      const pts: Point2D[] = [];
      for (let ei = 0; ei < 4; ei++) {
        const side = edges[ei];
        const dir = side === 'bot' || side === 'right' ? 1 : -1;
        const uEdge = edgeLapU(side, z);
        pts.push(cornerAtZ(ei, z));
        for (const feat of edgeFeats[ei]) {
          if (feat.kind === 'slide') {
            const c = slideCoords(feat.pos);
            const inner = slideInnerPts(side, feat, sZone, z, uEdge);
            const canonical = hasBoss
              ? [toXY(side, c.sBossStart, uEdge), ...inner, toXY(side, c.sBossEnd, uEdge)]
              : inner;
            pts.push(...(dir === 1 ? canonical : [...canonical].reverse()));
          } else if (feat.kind === 'slot') {
            const d = tabDimsFor(feat);
            if (hasBoss) pts.push(toXY(side, feat.pos - dir * d.bossHalfW, uEdge));
            pts.push(...tabInnerPts(side, dir, feat, tZone, uEdge));
            if (hasBoss) pts.push(toXY(side, feat.pos + dir * d.bossHalfW, uEdge));
          } else if (feat.kind === 'lug' || feat.kind === 'socket') {
            const isLug = feat.kind === 'lug';
            const wBase = isLug ? 2.6 : 2.75;
            const wTip = enableShiplap
              ? isLug
                ? 2.15
                : 2.25
              : Math.max(0.8, wBase - (isLug ? pLug : pSocket));
            const uTip = lapLugUAtZ(z, isLug);
            pts.push(
              toXY(side, feat.pos - dir * wBase, uEdge),
              toXY(side, feat.pos - dir * wTip, uTip),
              toXY(side, feat.pos + dir * wTip, uTip),
              toXY(side, feat.pos + dir * wBase, uEdge)
            );
          } else {
            const halfW = 0.9;
            pts.push(
              toXY(side, feat.pos - dir * halfW, 0),
              toXY(side, feat.pos, 1.0),
              toXY(side, feat.pos + dir * halfW, 0)
            );
          }
        }
      }
      return pts;
    };

    const buildSlabTopCapLoop = (z: number): Point2D[] => {
      const pts: Point2D[] = [];
      for (let ei = 0; ei < 4; ei++) {
        const side = edges[ei];
        const dir = side === 'bot' || side === 'right' ? 1 : -1;
        const uEdge = edgeLapU(side, z);
        pts.push(cornerAtZ(ei, z));
        for (const feat of edgeFeats[ei]) {
          if (feat.kind === 'slide') {
            const c = slideCoords(feat.pos);
            const canonical = [
              toXY(side, c.sBossStart, uEdge),
              toXY(side, c.sBossStart, slideUBoss),
              toXY(side, c.sBossEnd, slideUBoss),
              toXY(side, c.sBossEnd, uEdge),
            ];
            pts.push(...(dir === 1 ? canonical : [...canonical].reverse()));
          } else if (feat.kind === 'slot') {
            const d = tabDimsFor(feat);
            pts.push(
              toXY(side, feat.pos - dir * d.bossHalfW, uEdge),
              toXY(side, feat.pos - dir * d.bossHalfW, d.bossDepthU),
              toXY(side, feat.pos + dir * d.bossHalfW, d.bossDepthU),
              toXY(side, feat.pos + dir * d.bossHalfW, uEdge)
            );
          } else if (feat.kind === 'lug' || feat.kind === 'socket') {
            const isLug = feat.kind === 'lug';
            const wBase = isLug ? 2.6 : 2.75;
            const wTip = enableShiplap
              ? isLug
                ? 2.15
                : 2.25
              : Math.max(0.8, wBase - (isLug ? pLug : pSocket));
            const uTip = lapLugUAtZ(z, isLug);
            pts.push(
              toXY(side, feat.pos - dir * wBase, uEdge),
              toXY(side, feat.pos - dir * wTip, uTip),
              toXY(side, feat.pos + dir * wTip, uTip),
              toXY(side, feat.pos + dir * wBase, uEdge)
            );
          } else {
            const halfW = 0.9;
            pts.push(
              toXY(side, feat.pos - dir * halfW, 0),
              toXY(side, feat.pos, 1.0),
              toXY(side, feat.pos + dir * halfW, 0)
            );
          }
        }
      }
      return pts;
    };

    const emitCap = (loop: Point2D[], z: number, faceUp: boolean) => {
      const { coords, indices } = triangulateLoopWithExactBoundary(loop);
      const count = coords.length / 2;
      const ids = new Array<number>(count);
      for (let i = 0; i < count; i++) {
        ids[i] = this.addVertex(coords[i * 2], coords[i * 2 + 1], z);
      }
      for (let t = 0; t < indices.length; t += 3) {
        const a = indices[t];
        const b = indices[t + 1];
        const c = indices[t + 2];
        if (faceUp) {
          this.tris.push(ids[a], ids[b], ids[c]);
        } else {
          this.tris.push(ids[a], ids[c], ids[b]);
        }
      }
    };

    const emitBand = (loop0: Point2D[], z0: number, loop1: Point2D[], z1: number) => {
      const n = loop0.length;
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        const b0 = this.addVertex(loop0[i].x, loop0[i].y, z0);
        const b1 = this.addVertex(loop0[next].x, loop0[next].y, z0);
        const t0 = this.addVertex(loop1[i].x, loop1[i].y, z1);
        const t1 = this.addVertex(loop1[next].x, loop1[next].y, z1);
        this.tris.push(b0, b1, t1);
        this.tris.push(b0, t1, t0);
      }
    };

    const emitSlideFloorCap = (ref: FeatureRef) => {
      const c = slideCoords(ref.feat.pos);
      const uFront = edgeLapU(ref.side, Math.min(slabTopZ, slideFloorZ));
      const uR0 = slideURib(slideFloorZ);
      const uO0 = slideUOuter(slideFloorZ);
      const loop: Point2D[] = [
        toXY(ref.side, c.sChanEnd, uFront),
        toXY(ref.side, c.sBayEndTop, uFront),
        toXY(ref.side, c.sBayEndTop, uD0),
        toXY(ref.side, c.sBayEndBot, uD0),
        toXY(ref.side, c.sBayEndBot, uD1),
        toXY(ref.side, c.sBayEndTop, uD1),
        toXY(ref.side, c.sBayEndTop, slideUBayOuter),
        toXY(ref.side, c.sChanEnd, slideUBayOuter),
        toXY(ref.side, c.sChanEnd, uO0),
        toXY(ref.side, c.sStop, uO0),
        toXY(ref.side, c.sStop, uR0),
        toXY(ref.side, c.sChanEnd, uR0),
      ];
      emitCap(ensureWinding(loop, true), slideFloorZ, true);
    };

    const emitSlideDetentCeilingCap = (ref: FeatureRef) => {
      const c = slideCoords(ref.feat.pos);
      const loop: Point2D[] = [
        toXY(ref.side, c.sBayEndTop, uD0),
        toXY(ref.side, c.sBayEndBot, uD0),
        toXY(ref.side, c.sBayEndBot, uD1),
        toXY(ref.side, c.sBayEndTop, uD1),
      ];
      emitCap(ensureWinding(loop, true), zSlideRibTop, false);
    };

    const emitSlideRibTopCap = (ref: FeatureRef) => {
      const c = slideCoords(ref.feat.pos);
      const uFront = edgeLapU(ref.side, Math.min(slabTopZ, zSlideRibTop));
      const uRT = slideURib(zSlideRibTop);
      const loop: Point2D[] = [
        toXY(ref.side, c.sStop, uFront),
        toXY(ref.side, c.sChanEnd, uFront),
        toXY(ref.side, c.sChanEnd, uRT),
        toXY(ref.side, c.sStop, uRT),
      ];
      emitCap(ensureWinding(loop, true), zSlideRibTop, true);
      emitSlideDetentCeilingCap(ref);
    };

    const emitTabFloorCap = (ref: FeatureRef) => {
      const uFront = edgeLapU(ref.side, Math.min(slabTopZ, tabFloorZ));
      emitCap(ensureWinding(tabInnerPts(ref.side, ref.dir, ref.feat, 'lower', uFront), true), tabFloorZ, true);
    };

    const emitTabCeilingCaps = (ref: FeatureRef) => {
      const d = tabDimsFor(ref.feat);
      const t0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wThroat, d.uThroat);
      const r0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wRecess, d.uThroat);
      const e0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wRecess, d.uEnd);
      const c0 = toXY(ref.side, ref.feat.pos - ref.dir * d.wThroat, d.uEnd);
      const c1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wThroat, d.uEnd);
      const e1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wRecess, d.uEnd);
      const r1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wRecess, d.uThroat);
      const t1 = toXY(ref.side, ref.feat.pos + ref.dir * d.wThroat, d.uThroat);
      emitCap(ensureWinding([t0, r0, e0, c0], true), zTabLipBot, false);
      emitCap(ensureWinding([c1, e1, r1, t1], true), zTabLipBot, false);
    };

    const slideBossPedestalLoop = (ref: FeatureRef): Point2D[] => {
      const c = slideCoords(ref.feat.pos);
      const uFront = edgeLapU(ref.side, slabTopZ);
      const canonical = [
        toXY(ref.side, c.sBossStart, uFront),
        toXY(ref.side, c.sStop, uFront),
        toXY(ref.side, c.sChanEnd, uFront),
        toXY(ref.side, c.sBayEndTop, uFront),
        toXY(ref.side, c.sBossEnd, uFront),
        toXY(ref.side, c.sBossEnd, slideUBoss),
        toXY(ref.side, c.sBossStart, slideUBoss),
      ];
      return ref.dir === 1 ? canonical : [...canonical].reverse();
    };

    const slideBossULoop = (ref: FeatureRef, zone: 'lower' | 'upper', z: number): Point2D[] => {
      const c = slideCoords(ref.feat.pos);
      const uFront = edgeLapU(ref.side, slabTopZ);
      const inner = slideInnerPts(ref.side, ref.feat, zone, z, uFront);
      const canonical = [
        toXY(ref.side, c.sBossStart, uFront),
        ...inner,
        toXY(ref.side, c.sBossEnd, uFront),
        toXY(ref.side, c.sBossEnd, slideUBoss),
        toXY(ref.side, c.sBossStart, slideUBoss),
      ];
      return ref.dir === 1 ? canonical : [...canonical].reverse();
    };

    const tabBossPedestalLoop = (ref: FeatureRef): Point2D[] => {
      const d = tabDimsFor(ref.feat);
      const uFront = edgeLapU(ref.side, slabTopZ);
      return [
        toXY(ref.side, ref.feat.pos - ref.dir * d.bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos - ref.dir * d.wThroat, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * d.wThroat, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * d.bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * d.bossHalfW, d.bossDepthU),
        toXY(ref.side, ref.feat.pos - ref.dir * d.bossHalfW, d.bossDepthU),
      ];
    };

    const tabBossULoop = (ref: FeatureRef, zone: 'lower' | 'upper'): Point2D[] => {
      const d = tabDimsFor(ref.feat);
      const uFront = edgeLapU(ref.side, slabTopZ);
      const inner = tabInnerPts(ref.side, ref.dir, ref.feat, zone, uFront);
      return [
        toXY(ref.side, ref.feat.pos - ref.dir * d.bossHalfW, uFront),
        ...inner,
        toXY(ref.side, ref.feat.pos + ref.dir * d.bossHalfW, uFront),
        toXY(ref.side, ref.feat.pos + ref.dir * d.bossHalfW, d.bossDepthU),
        toXY(ref.side, ref.feat.pos - ref.dir * d.bossHalfW, d.bossDepthU),
      ];
    };

    const rawSlabZs = [slabBottomZ, slabTopZ, vRegBotZ, vRegMidZ];
    if (enableShiplap) {
      rawSlabZs.push(zMaleStart, zMaleEnd, zFemaleStart, zFemaleEnd, zLugEnd);
    }
    for (const tz of [slideFloorZ, zSlideVertTop, zSlideRibTop, tabFloorZ, zTabLipBot]) {
      if (tz > slabBottomZ + 1e-5 && tz < slabTopZ - 1e-5) rawSlabZs.push(tz);
    }
    rawSlabZs.sort((a, b) => a - b);
    const slabZs: number[] = [];
    for (const z of rawSlabZs) {
      if (z < slabBottomZ - 1e-5 || z > slabTopZ + 1e-5) continue;
      const cz = Math.max(slabBottomZ, Math.min(slabTopZ, z));
      if (slabZs.length === 0 || cz - slabZs[slabZs.length - 1] > 1e-4) {
        slabZs.push(cz);
      }
    }

    emitCap(buildLoop(slabBottomZ + 1e-5, slabBottomZ), slabBottomZ, false);
    for (let i = 0; i < slabZs.length - 1; i++) {
      const za = slabZs[i];
      const zb = slabZs[i + 1];
      if (zb - za <= 1e-5) continue;
      const zm = (za + zb) * 0.5;
      emitBand(buildLoop(zm, za), za, buildLoop(zm, zb), zb);
      if (Math.abs(zb - slideFloorZ) <= 1e-4 && zb < slabTopZ - 1e-4) {
        for (const ref of slideRefs) emitSlideFloorCap(ref);
      }
      if (Math.abs(zb - zSlideRibTop) <= 1e-4 && zb < slabTopZ - 1e-4) {
        for (const ref of slideRefs) emitSlideRibTopCap(ref);
      }
      if (Math.abs(zb - tabFloorZ) <= 1e-4 && zb < slabTopZ - 1e-4) {
        for (const ref of tabRefs) emitTabFloorCap(ref);
      }
      if (Math.abs(zb - zTabLipBot) <= 1e-4 && zb < slabTopZ - 1e-4) {
        for (const ref of tabRefs) emitTabCeilingCaps(ref);
      }
    }

    if (!hasBoss) {
      if (Math.abs(slabTopZ - zSlideRibTop) <= 1e-4) {
        for (const ref of slideRefs) emitSlideRibTopCap(ref);
      }
      if (Math.abs(slabTopZ - zTabLipBot) <= 1e-4) {
        for (const ref of tabRefs) emitTabCeilingCaps(ref);
      }
      emitCap(buildLoop(slabTopZ + 1e-5, slabTopZ), slabTopZ, true);
      return slideRefs.length + tabRefs.length;
    }

    emitCap(buildSlabTopCapLoop(slabTopZ), slabTopZ, true);

    const buildSortedStops = (zMin: number, zMax: number, extras: number[]): number[] => {
      const raw = [zMin, zMax, ...extras.filter((z) => z > zMin + 1e-5 && z < zMax - 1e-5)];
      raw.sort((a, b) => a - b);
      const out: number[] = [];
      for (const z of raw) {
        if (out.length === 0 || z - out[out.length - 1] > 1e-4) out.push(z);
      }
      return out;
    };

    for (const ref of slideRefs) {
      let zStart = slabTopZ;
      if (slideFloorZ > slabTopZ + 1e-5) {
        const ped = slideBossPedestalLoop(ref);
        emitBand(ped, slabTopZ, ped, slideFloorZ);
        emitSlideFloorCap(ref);
        zStart = slideFloorZ;
      } else if (Math.abs(slideFloorZ - slabTopZ) <= 1e-4) {
        emitSlideFloorCap(ref);
        zStart = slabTopZ;
      }
      const bossStops = buildSortedStops(zStart, effectiveBossTopZ, [
        zSlideVertTop,
        zSlideRibTop,
      ]);
      for (let i = 0; i < bossStops.length - 1; i++) {
        const za = bossStops[i];
        const zb = bossStops[i + 1];
        const zm = (za + zb) * 0.5;
        const zone = zm < zSlideRibTop ? 'lower' : 'upper';
        emitBand(slideBossULoop(ref, zone, za), za, slideBossULoop(ref, zone, zb), zb);
        if (Math.abs(zb - zSlideRibTop) <= 1e-4 && zb < effectiveBossTopZ - 1e-4) {
          emitSlideRibTopCap(ref);
        }
      }
      if (Math.abs(slabTopZ - zSlideRibTop) <= 1e-4) {
        emitSlideRibTopCap(ref);
      }
      emitCap(slideBossULoop(ref, 'upper', effectiveBossTopZ), effectiveBossTopZ, true);
    }

    for (const ref of tabRefs) {
      let zStart = slabTopZ;
      if (tabFloorZ > slabTopZ + 1e-5) {
        const ped = tabBossPedestalLoop(ref);
        emitBand(ped, slabTopZ, ped, tabFloorZ);
        emitTabFloorCap(ref);
        zStart = tabFloorZ;
      } else if (Math.abs(tabFloorZ - slabTopZ) <= 1e-4) {
        emitTabFloorCap(ref);
        zStart = slabTopZ;
      }
      const bossStops = buildSortedStops(zStart, effectiveBossTopZ, [zTabLipBot]);
      for (let i = 0; i < bossStops.length - 1; i++) {
        const za = bossStops[i];
        const zb = bossStops[i + 1];
        const zm = (za + zb) * 0.5;
        const zone = zm < zTabLipBot ? 'lower' : 'upper';
        emitBand(tabBossULoop(ref, zone), za, tabBossULoop(ref, zone), zb);
        if (Math.abs(zb - zTabLipBot) <= 1e-4 && zb < effectiveBossTopZ - 1e-4) {
          emitTabCeilingCaps(ref);
        }
      }
      if (Math.abs(slabTopZ - zTabLipBot) <= 1e-4) {
        emitTabCeilingCaps(ref);
      }
      emitCap(tabBossULoop(ref, 'upper'), effectiveBossTopZ, true);
    }

    return slideRefs.length + tabRefs.length;
  }

  public toMeshData(): MeshData {
    return {
      vertices: new Float32Array(this.verts),
      triangles: new Uint32Array(this.tris),
    };
  }
}

function applySeamInsetToPoint(
  p: Point2D,
  w: number,
  h: number,
  inset: number,
  seams: { top: boolean; bot: boolean; left: boolean; right: boolean }
): Point2D {
  if (inset <= 1e-6) return p;
  const band = Math.min(Math.min(w, h) * 0.25, Math.max(0.8, inset * 3));
  let x = p.x;
  let y = p.y;
  if (seams.left && x < band) {
    x = inset + (x / band) * (band - inset);
  }
  if (seams.right && x > w - band) {
    x = w - band + ((x - (w - band)) / band) * (band - inset);
  }
  if (seams.bot && y < band) {
    y = inset + (y / band) * (band - inset);
  }
  if (seams.top && y > h - band) {
    y = h - band + ((y - (h - band)) / band) * (band - inset);
  }
  return { x, y };
}

function mapPolySeamInset(
  poly: PolyWithHoles,
  w: number,
  h: number,
  inset: number,
  seams: { top: boolean; bot: boolean; left: boolean; right: boolean }
): PolyWithHoles {
  if (inset <= 1e-6) return poly;
  return {
    outer: poly.outer.map((p) => applySeamInsetToPoint(p, w, h, inset, seams)),
    holes: poly.holes.map((hole) => hole.map((p) => applySeamInsetToPoint(p, w, h, inset, seams))),
  };
}

function buildDarkEdgeResampledField(
  srcField: Float32Array,
  sCols: number,
  sRows: number,
  widthMm: number,
  heightMm: number,
  maxStep: number,
  seams: { top: boolean; bot: boolean; left: boolean; right: boolean },
  bandWidthMm: number,
  darknessThreshold: number
): { field: Float32Array; cols: number; rows: number; xCoords: number[]; yCoords: number[] } {
  const dedupSorted = (arr: number[], maxVal: number): number[] => {
    const filtered = arr
      .filter((v) => v >= -1e-6 && v <= maxVal + 1e-6)
      .map((v) => Math.max(0, Math.min(maxVal, v)))
      .sort((a, b) => a - b);
    const out: number[] = [];
    for (const v of filtered) {
      if (out.length === 0 || v - out[out.length - 1] > 1e-4) {
        out.push(v);
      }
    }
    if (out.length === 0 || out[0] > 1e-4) out.unshift(0);
    if (out[out.length - 1] < maxVal - 1e-4) out.push(maxVal);
    else out[out.length - 1] = maxVal;
    return out;
  };

  const xRaw: number[] = [];
  for (let c = 0; c < sCols; c++) {
    xRaw.push((c / Math.max(1, sCols - 1)) * widthMm);
  }
  const yRaw: number[] = [];
  for (let r = 0; r < sRows; r++) {
    yRaw.push((r / Math.max(1, sRows - 1)) * heightMm);
  }

  const eps = Math.min(0.02, bandWidthMm * 0.1);
  const effBandX = Math.min(bandWidthMm, widthMm * 0.25);
  const effBandY = Math.min(bandWidthMm, heightMm * 0.25);

  if (seams.left) {
    xRaw.push(effBandX, effBandX + eps);
  }
  if (seams.right) {
    xRaw.push(widthMm - effBandX, widthMm - effBandX - eps);
  }
  if (seams.bot) {
    yRaw.push(effBandY, effBandY + eps);
  }
  if (seams.top) {
    yRaw.push(heightMm - effBandY, heightMm - effBandY - eps);
  }

  const xCoords = dedupSorted(xRaw, widthMm);
  const yAsc = dedupSorted(yRaw, heightMm);
  const yCoords = [...yAsc].reverse();

  const sampleSrc = (x: number, y: number): number => {
    const fx = Math.max(0, Math.min(sCols - 1, (x / Math.max(1e-6, widthMm)) * (sCols - 1)));
    const fy = Math.max(0, Math.min(sRows - 1, ((heightMm - y) / Math.max(1e-6, heightMm)) * (sRows - 1)));
    const c0 = Math.floor(fx);
    const c1 = Math.min(sCols - 1, c0 + 1);
    const r0 = Math.floor(fy);
    const r1 = Math.min(sRows - 1, r0 + 1);
    const tx = fx - c0;
    const ty = fy - r0;
    const v00 = srcField[r0 * sCols + c0] ?? 0;
    const v10 = srcField[r0 * sCols + c1] ?? 0;
    const v01 = srcField[r1 * sCols + c0] ?? 0;
    const v11 = srcField[r1 * sCols + c1] ?? 0;
    return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
  };

  const cols = xCoords.length;
  const rows = yCoords.length;
  const field = new Float32Array(cols * rows);
  for (let nr = 0; nr < rows; nr++) {
    const y = yCoords[nr];
    const nearBot = seams.bot && y <= effBandY + 1e-5;
    const nearTop = seams.top && heightMm - y <= effBandY + 1e-5;
    for (let nc = 0; nc < cols; nc++) {
      const x = xCoords[nc];
      let val = sampleSrc(x, y);
      if (nearBot && sampleSrc(x, 0) / maxStep <= darknessThreshold + 1e-6) {
        val = 0;
      } else if (nearTop && sampleSrc(x, heightMm) / maxStep <= darknessThreshold + 1e-6) {
        val = 0;
      } else if (seams.left && x <= effBandX + 1e-5 && sampleSrc(0, y) / maxStep <= darknessThreshold + 1e-6) {
        val = 0;
      } else if (
        seams.right &&
        widthMm - x <= effBandX + 1e-5 &&
        sampleSrc(widthMm, y) / maxStep <= darknessThreshold + 1e-6
      ) {
        val = 0;
      }
      field[nr * cols + nc] = val;
    }
  }

  return { field, cols, rows, xCoords, yCoords };
}

function buildSeamChamferedVoxelColumnMesh(
  widthMm: number,
  heightMm: number,
  cols: number,
  rows: number,
  layerHeightMm: number,
  loLayers: Uint8Array,
  hiLayers: Uint8Array,
  zLevels: number[],
  efMm: number,
  efZ: number,
  seams: { top: boolean; bot: boolean; left: boolean; right: boolean },
  xEdges?: number[],
  yEdges?: number[]
): MeshData {
  if (efMm <= 1e-6 && !xEdges && !yEdges) {
    return buildVoxelColumnMesh(widthMm, heightMm, cols, rows, layerHeightMm, loLayers, hiLayers, zLevels);
  }
  const cellCount = cols * rows;
  if (cols < 1 || rows < 1 || loLayers.length !== cellCount || hiLayers.length !== cellCount) {
    return { vertices: new Float32Array(0), triangles: new Uint32Array(0) };
  }
  const cellW = widthMm / cols;
  const cellH = heightMm / rows;
  const zAt = (layerIdx: number): number =>
    layerIdx < zLevels.length ? zLevels[layerIdx] : layerIdx * layerHeightMm;
  const insetAt = (z: number): number => (efMm > 1e-6 && efZ > 1e-6 && z < efZ - 1e-6 ? efMm * (1 - z / efZ) : 0);

  let efLayer = 0;
  if (efMm > 1e-6 && efZ > 1e-6) {
    for (let i = 0; i < zLevels.length; i++) {
      if (zLevels[i] >= efZ - 1e-5) {
        efLayer = i;
        break;
      }
    }
  }

  const vertCoords: number[] = [];
  const triIndices: number[] = [];

  const emitPrism = (x0: number, y0: number, x1: number, y1: number, z0: number, z1: number) => {
    const i0 = insetAt(z0);
    const i1 = insetAt(z1);
    const b00 = applySeamInsetToPoint({ x: x0, y: y0 }, widthMm, heightMm, i0, seams);
    const b10 = applySeamInsetToPoint({ x: x1, y: y0 }, widthMm, heightMm, i0, seams);
    const b11 = applySeamInsetToPoint({ x: x1, y: y1 }, widthMm, heightMm, i0, seams);
    const b01 = applySeamInsetToPoint({ x: x0, y: y1 }, widthMm, heightMm, i0, seams);
    const t00 = applySeamInsetToPoint({ x: x0, y: y0 }, widthMm, heightMm, i1, seams);
    const t10 = applySeamInsetToPoint({ x: x1, y: y0 }, widthMm, heightMm, i1, seams);
    const t11 = applySeamInsetToPoint({ x: x1, y: y1 }, widthMm, heightMm, i1, seams);
    const t01 = applySeamInsetToPoint({ x: x0, y: y1 }, widthMm, heightMm, i1, seams);

    const base = vertCoords.length / 3;
    vertCoords.push(
      b00.x, b00.y, z0,
      b10.x, b10.y, z0,
      b11.x, b11.y, z0,
      b01.x, b01.y, z0,
      t00.x, t00.y, z1,
      t10.x, t10.y, z1,
      t11.x, t11.y, z1,
      t01.x, t01.y, z1
    );
    const v000 = base, v100 = base + 1, v110 = base + 2, v010 = base + 3;
    const v001 = base + 4, v101 = base + 5, v111 = base + 6, v011 = base + 7;
    triIndices.push(
      v001, v101, v111, v001, v111, v011,
      v000, v010, v110, v000, v110, v100,
      v010, v000, v001, v010, v001, v011,
      v100, v110, v111, v100, v111, v101,
      v110, v010, v011, v110, v011, v111,
      v000, v100, v101, v000, v101, v001
    );
  };

  for (let r = 0; r < rows; r++) {
    const y1 = yEdges ? yEdges[r] : (rows - r) * cellH;
    const y0 = yEdges ? yEdges[r + 1] : (rows - (r + 1)) * cellH;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const lo = loLayers[idx];
      const hi = hiLayers[idx];
      if (hi <= lo) continue;
      const x0 = xEdges ? xEdges[c] : c * cellW;
      const x1 = xEdges ? xEdges[c + 1] : (c + 1) * cellW;
      if (efLayer > lo && efLayer < hi) {
        emitPrism(x0, y0, x1, y1, zAt(lo), zAt(efLayer));
        emitPrism(x0, y0, x1, y1, zAt(efLayer), zAt(hi));
      } else {
        emitPrism(x0, y0, x1, y1, zAt(lo), zAt(hi));
      }
    }
  }

  return {
    vertices: new Float32Array(vertCoords),
    triangles: new Uint32Array(triIndices),
  };
}

export interface BuildPanelPartsOptions {
  segCol?: number;
  segRow?: number;
  segCols?: number;
  segRows?: number;
  sectionIndex?: number;
  sectionCount?: number;
  connectorStyle?: ConnectorStyle;
  connectorClearanceMm?: number;
  connectorDrawMm?: number;
  connectorPocketDepthMm?: number;
  connectorProudMm?: number;
  connectorElephantFootMm?: number;
  connectorPocketToleranceOffsetMm?: number;
  seamContentAware?: boolean;
  seamSearchWindowMm?: number;
  seamRowCuts?: number[];
  seamColCuts?: number[];
  seamShiplap?: boolean;
  seamDarkEdgeEnabled?: boolean;
  seamDarkEdgeWidthMm?: number;
  seamDarkEdgeThreshold?: number;
  tabSlotWallClearanceMm?: number;
  slideSeamOrientation?: SlideSeamOrientation;
  overrideTabSlotPositions?: number[];
  edgeNotches?: {
    side: 'top' | 'bot';
    count: number;
  };
}

/**
 * Build **vectorized, Chaikin-smoothed, RDP-simplified** multi-material solids
 * for a panel or any segment `(segCol, segRow)` of a 2D segment grid.
 *
 * Each grayscale layer is traced into closed SVG contours, smoothed into continuous
 * nozzle-friendly curves (eliminating pixel stair-steps), triangulated with `earcut`,
 * and extruded into exact zero-overlap Black and White solids.
 */
export function buildPanelMultiMaterialParts(
  processed: ProcessedPanel,
  filament: FilamentConfig,
  options: BuildPanelPartsOptions = {}
): {
  parts: MultiMaterialPart[];
  sectionWidthMm: number;
  sectionHeightMm: number;
  pocketCount: number;
  pocketDepthMm: number;
  pocketFloorZMm: number;
  slabTopZMm: number;
  bossTopZMm: number;
  bossExtraHeightMm: number;
} {
  const segCols = Math.max(1, options.segCols ?? 1);
  const segRows = Math.max(1, options.segRows ?? options.sectionCount ?? 1);
  const segCol = Math.max(0, Math.min(segCols - 1, options.segCol ?? 0));
  const segRow = Math.max(0, Math.min(segRows - 1, options.segRow ?? options.sectionIndex ?? 0));
  const connectorStyle = options.connectorStyle ?? DEFAULT_CONNECTOR_STYLE;

  const srcField =
    processed.floatLayerGrid && processed.floatLayerGrid.length === processed.cols * processed.rows
      ? processed.floatLayerGrid
      : Float32Array.from(processed.layerGrid);

  const totalCellsX = Math.max(1, processed.cols - 1);
  const totalCellsY = Math.max(1, processed.rows - 1);

  let rowCuts: number[];
  let colCuts: number[];
  if (
    options.seamRowCuts &&
    options.seamRowCuts.length === segRows + 1 &&
    options.seamColCuts &&
    options.seamColCuts.length === segCols + 1
  ) {
    rowCuts = options.seamRowCuts;
    colCuts = options.seamColCuts;
  } else if (options.seamContentAware && (segRows > 1 || segCols > 1)) {
    const seamPlan = computeContentAwareSeamCuts(processed, { segCols, segRows }, {
      enabled: true,
      searchWindowMm: options.seamSearchWindowMm ?? DEFAULT_SEAM_SEARCH_WINDOW_MM,
      maxStep: getTotalDetailLayers(filament),
      orientation: filament.orientation,
    });
    rowCuts = seamPlan.rowCuts;
    colCuts = seamPlan.colCuts;
  } else {
    rowCuts = Array.from({ length: segRows + 1 }, (_, i) => Math.floor((i * totalCellsY) / segRows));
    colCuts = Array.from({ length: segCols + 1 }, (_, j) => Math.floor((j * totalCellsX) / segCols));
  }

  const cStart = colCuts[segCol];
  const cEnd = colCuts[segCol + 1];
  const rStart = rowCuts[segRow];
  const rEnd = rowCuts[segRow + 1];

  const sCols = Math.max(2, cEnd - cStart + 1);
  const sRows = Math.max(2, rEnd - rStart + 1);

  const sectionWidthMm = ((sCols - 1) / totalCellsX) * processed.widthMm;
  const sectionHeightMm = ((sRows - 1) / totalCellsY) * processed.heightMm;

  const isFaceDown = filament.orientation === 'face-down';
  const schedule = getLayerHeightSchedule(filament);
  const totalDetail = getTotalDetailLayers(filament);
  const baseZ = schedule.backingZMm;
  const detailZ = schedule.detailZMm;
  const totalZ = schedule.totalZMm;

  const hasTopSeam = segRows > 1 && segRow > 0;
  const hasBottomSeam = segRows > 1 && segRow < segRows - 1;
  const hasLeftSeam = segCols > 1 && segCol > 0;
  const hasRightSeam = segCols > 1 && segCol < segCols - 1;
  const hasAnySeam = hasTopSeam || hasBottomSeam || hasLeftSeam || hasRightSeam;

  const hasFgBg = Boolean(
    processed.fgGrid &&
      processed.bgGrid &&
      processed.fgGrid.length === processed.cols * processed.rows &&
      processed.bgGrid.length === processed.cols * processed.rows
  );
  const hasLegacyDual = Boolean(
    filament.useGrayFilament &&
      processed.backingGrid &&
      processed.backingGrid.length === processed.cols * processed.rows
  );
  const isThreeColor = isFaceDown && (hasFgBg || hasLegacyDual);

  const hasSeamFeatures = isFaceDown && isConnectorEnabled(connectorStyle) && hasAnySeam;
  const geom = resolveConnectorGeometry(filament, {
    connectorStyle,
    connectorPocketDepthMm: options.connectorPocketDepthMm,
    connectorProudMm: options.connectorProudMm,
    isThreeColor,
  });
  const tabSlotWallClearanceMm =
    options.tabSlotWallClearanceMm ??
    Math.max(0.05, (options.connectorClearanceMm ?? 0.1) + TAB_PLATE_SHRINKAGE_PER_SIDE_MM);
  const pocketDepthMm = hasSeamFeatures ? geom.pocketDepthMm : 0;
  const drawMm = Math.max(0, options.connectorDrawMm ?? DEFAULT_CONNECTOR_DRAW_MM);
  const enableShiplap = options.seamShiplap ?? true;
  const darkEdgeEnabled = isFaceDown && hasAnySeam && Boolean(options.seamDarkEdgeEnabled);
  const darkEdgeWidthMm = Math.max(0, options.seamDarkEdgeWidthMm ?? DEFAULT_SEAM_DARK_EDGE_WIDTH_MM);
  const darkEdgeThreshold = Math.max(0, Math.min(1, options.seamDarkEdgeThreshold ?? DEFAULT_SEAM_DARK_EDGE_THRESHOLD));
  const efMm = hasSeamFeatures
    ? Math.max(0, Math.min(0.4, options.connectorElephantFootMm ?? DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM))
    : 0;
  let efZ = 0;
  if (efMm > 0 && totalDetail > 0) {
    const kMin = Math.min(totalDetail, 2);
    efZ = schedule.detailZBoundaries[kMin] ?? 0;
    for (let k = kMin; k <= totalDetail; k++) {
      if ((schedule.detailZBoundaries[k] ?? 0) >= 0.2) {
        efZ = schedule.detailZBoundaries[k];
        break;
      }
    }
    efZ = Math.min(detailZ, efZ);
  }
  const seamFlags = { top: hasTopSeam, bot: hasBottomSeam, left: hasLeftSeam, right: hasRightSeam };
  const pocketTolOffsetMm = options.connectorPocketToleranceOffsetMm ?? 0;

  const panelRect: Point2D[] = [
    { x: 0, y: 0 },
    { x: sectionWidthMm, y: 0 },
    { x: sectionWidthMm, y: sectionHeightMm },
    { x: 0, y: sectionHeightMm },
  ];

  if (isThreeColor) {
    const backingLayers = Math.max(2, filament.baseLayers);
    const totalLayers = totalDetail + backingLayers;
    const bufferTopLayer = Math.min(totalLayers - 1, totalDetail + geom.grayBufferLayers);
    const bufferTopZ = schedule.allZLevels[bufferTopLayer] ?? detailZ;

    const baseVCols = Math.max(1, sCols - 1);
    const baseVRows = Math.max(1, sRows - 1);
    const baseCellW = sectionWidthMm / baseVCols;
    const baseCellH = sectionHeightMm / baseVRows;

    const buildEdgeStops = (count: number, span: number, startBand: number, endBand: number): number[] => {
      const raw: number[] = [];
      for (let i = 0; i <= count; i++) raw.push((i / count) * span);
      if (startBand > 0) raw.push(startBand);
      if (endBand > 0) raw.push(span - endBand);
      raw.sort((a, b) => a - b);
      const out: number[] = [];
      for (const v of raw) {
        const cv = Math.max(0, Math.min(span, v));
        if (out.length === 0 || cv - out[out.length - 1] > 1e-4) out.push(cv);
      }
      out[0] = 0;
      out[out.length - 1] = span;
      return out;
    };

    const effBandX = darkEdgeEnabled && darkEdgeWidthMm > 0 ? Math.min(darkEdgeWidthMm, sectionWidthMm * 0.25) : 0;
    const effBandY = darkEdgeEnabled && darkEdgeWidthMm > 0 ? Math.min(darkEdgeWidthMm, sectionHeightMm * 0.25) : 0;
    const xEdges =
      effBandX > 0 && (hasLeftSeam || hasRightSeam)
        ? buildEdgeStops(baseVCols, sectionWidthMm, hasLeftSeam ? effBandX : 0, hasRightSeam ? effBandX : 0)
        : undefined;
    const yEdgesAsc =
      effBandY > 0 && (hasTopSeam || hasBottomSeam)
        ? buildEdgeStops(baseVRows, sectionHeightMm, hasBottomSeam ? effBandY : 0, hasTopSeam ? effBandY : 0)
        : undefined;
    const yEdges = yEdgesAsc ? [...yEdgesAsc].reverse() : undefined;

    const vCols = xEdges ? xEdges.length - 1 : baseVCols;
    const vRows = yEdges ? yEdges.length - 1 : baseVRows;
    const cellCount = vCols * vRows;

    const loByColor = [new Uint8Array(cellCount), new Uint8Array(cellCount), new Uint8Array(cellCount)];
    const hiByColor = [new Uint8Array(cellCount), new Uint8Array(cellCount), new Uint8Array(cellCount)];

    const readLayerAt = (sr: number, localC: number): number => {
      const cr = Math.max(0, Math.min(processed.rows - 1, sr));
      const srcC = Math.max(0, Math.min(processed.cols - 1, processed.cols - 1 - localC));
      return Math.max(0, Math.min(totalDetail, Math.round(processed.layerGrid[cr * processed.cols + srcC] ?? 0)));
    };

    for (let r = 0; r < vRows; r++) {
      const y1 = yEdges ? yEdges[r] : (vRows - r) * baseCellH;
      const y0 = yEdges ? yEdges[r + 1] : (vRows - (r + 1)) * baseCellH;
      const yMid = 0.5 * (y0 + y1);
      const baseR = Math.max(0, Math.min(baseVRows - 1, Math.floor((sectionHeightMm - yMid) / baseCellH)));
      const srcR = Math.max(0, Math.min(processed.rows - 1, rStart + baseR));
      const yTopDist = hasTopSeam ? sectionHeightMm - yMid : Infinity;
      const yBotDist = hasBottomSeam ? yMid : Infinity;
      for (let c = 0; c < vCols; c++) {
        const x0 = xEdges ? xEdges[c] : c * baseCellW;
        const x1 = xEdges ? xEdges[c + 1] : (c + 1) * baseCellW;
        const xMid = 0.5 * (x0 + x1);
        const baseC = Math.max(0, Math.min(baseVCols - 1, Math.floor(xMid / baseCellW)));
        const localC = cStart + baseC;
        const srcC = Math.max(0, Math.min(processed.cols - 1, processed.cols - 1 - localC));
        const srcIdx = srcR * processed.cols + srcC;
        const idx = r * vCols + c;
        let w = Math.max(0, Math.min(totalDetail, Math.round(processed.layerGrid[srcIdx] ?? 0)));
        const fgCode = hasFgBg ? (processed.fgGrid![srcIdx] ?? 2) : 2;
        let bgCode = hasFgBg
          ? (processed.bgGrid![srcIdx] ?? 0)
          : processed.backingGrid![srcIdx] === 1
            ? 1
            : 0;

        if (darkEdgeEnabled && darkEdgeWidthMm > 0) {
          const xLeftDist = hasLeftSeam ? xMid : Infinity;
          const xRightDist = hasRightSeam ? sectionWidthMm - xMid : Infinity;
          const thresh = darkEdgeThreshold + 1e-6;
          const denom = Math.max(1, totalDetail);
          if (yBotDist <= effBandY + 1e-5 && readLayerAt(rStart + baseVRows, localC) / denom <= thresh) {
            w = 0;
            bgCode = 0;
          } else if (yTopDist <= effBandY + 1e-5 && readLayerAt(rStart, localC) / denom <= thresh) {
            w = 0;
            bgCode = 0;
          } else if (xLeftDist <= effBandX + 1e-5 && readLayerAt(srcR, cStart) / denom <= thresh) {
            w = 0;
            bgCode = 0;
          } else if (xRightDist <= effBandX + 1e-5 && readLayerAt(srcR, cStart + baseVCols) / denom <= thresh) {
            w = 0;
            bgCode = 0;
          }
        }

        if (fgCode === bgCode || w === 0) {
          loByColor[bgCode][idx] = 0;
          hiByColor[bgCode][idx] = bufferTopLayer;
        } else {
          loByColor[fgCode][idx] = 0;
          hiByColor[fgCode][idx] = w;
          loByColor[bgCode][idx] = w;
          hiByColor[bgCode][idx] = bufferTopLayer;
        }
      }
    }

    const blackDetailMesh = buildSeamChamferedVoxelColumnMesh(sectionWidthMm, sectionHeightMm, vCols, vRows, filament.layerHeightMm, loByColor[0], hiByColor[0], schedule.allZLevels, efMm, efZ, seamFlags, xEdges, yEdges);
    const grayMesh = buildSeamChamferedVoxelColumnMesh(sectionWidthMm, sectionHeightMm, vCols, vRows, filament.layerHeightMm, loByColor[1], hiByColor[1], schedule.allZLevels, efMm, efZ, seamFlags, xEdges, yEdges);
    const whiteMesh = buildSeamChamferedVoxelColumnMesh(sectionWidthMm, sectionHeightMm, vCols, vRows, filament.layerHeightMm, loByColor[2], hiByColor[2], schedule.allZLevels, efMm, efZ, seamFlags, xEdges, yEdges);

    const upperBlackAcc = new MeshAccumulator();
    let pocketCount = 0;
    if (hasSeamFeatures && pocketDepthMm > 0) {
      const seamOpts: SeamFeatureEdgeOptions = {
        hasTop: hasTopSeam,
        hasBot: hasBottomSeam,
        hasLeft: hasLeftSeam,
        hasRight: hasRightSeam,
        drawMm,
        pocketToleranceOffsetMm: pocketTolOffsetMm,
        enableShiplap,
        overrideTabSlotPositions: options.overrideTabSlotPositions,
        edgeNotches: options.edgeNotches,
      };
      pocketCount = isSlideMixedStyle(connectorStyle)
        ? upperBlackAcc.emitBackedSlabWithSlideMixed(
            sectionWidthMm,
            sectionHeightMm,
            bufferTopZ,
            geom.pocketFloorZMm,
            round4(geom.bossTopZMm - TAB_SLOT_DEPTH_MM),
            totalZ,
            geom.bossTopZMm,
            tabSlotWallClearanceMm,
            options.slideSeamOrientation ?? DEFAULT_SLIDE_SEAM_ORIENTATION,
            seamOpts
          )
        : isTabConnectorStyle(connectorStyle)
          ? upperBlackAcc.emitBackedSlabWithTabSlots(
              sectionWidthMm,
              sectionHeightMm,
              bufferTopZ,
              geom.pocketFloorZMm,
              totalZ,
              geom.bossTopZMm,
              connectorStyle,
              tabSlotWallClearanceMm,
              seamOpts
            )
          : upperBlackAcc.emitBackedSlabWithSeams(
              sectionWidthMm,
              sectionHeightMm,
              bufferTopZ,
              geom.pocketFloorZMm,
              totalZ,
              geom.bossTopZMm,
              seamOpts
            );
    } else {
      upperBlackAcc.emitPolyWithHoles({ outer: panelRect, holes: [] }, bufferTopZ, totalZ);
    }
    const upperBlackMesh = upperBlackAcc.toMeshData();

    const bMesh =
      blackDetailMesh.triangles.length > 0 && upperBlackMesh.triangles.length > 0
        ? mergeMeshData([blackDetailMesh, upperBlackMesh])
        : blackDetailMesh.triangles.length > 0
          ? blackDetailMesh
          : upperBlackMesh;

    const parts: MultiMaterialPart[] = [];
    if (bMesh.triangles.length > 0) {
      parts.push({ name: 'Black', mesh: bMesh, extruder: 1, colorHex: FILAMENT_COLORS.black });
    }
    if (whiteMesh.triangles.length > 0) {
      parts.push({ name: 'White', mesh: whiteMesh, extruder: 2, colorHex: FILAMENT_COLORS.white });
    }
    if (grayMesh.triangles.length > 0) {
      parts.push({ name: 'Gray', mesh: grayMesh, extruder: 3, colorHex: FILAMENT_COLORS.gray });
    }
    return {
      parts,
      sectionWidthMm,
      sectionHeightMm,
      pocketCount,
      pocketDepthMm: hasSeamFeatures ? geom.pocketDepthMm : 0,
      pocketFloorZMm: hasSeamFeatures ? geom.pocketFloorZMm : totalZ,
      slabTopZMm: totalZ,
      bossTopZMm: hasSeamFeatures ? geom.bossTopZMm : totalZ,
      bossExtraHeightMm: hasSeamFeatures ? geom.bossExtraHeightMm : 0,
    };
  }

  const segField = new Float32Array(sCols * sRows);
  for (let sr = 0; sr < sRows; sr++) {
    const srcR = Math.max(0, Math.min(processed.rows - 1, rStart + sr));
    for (let sc = 0; sc < sCols; sc++) {
      const localC = cStart + sc;
      const srcC = isFaceDown
        ? Math.max(0, Math.min(processed.cols - 1, processed.cols - 1 - localC))
        : Math.max(0, Math.min(processed.cols - 1, localC));
      segField[sr * sCols + sc] = Math.max(0, Math.min(totalDetail, srcField[srcR * processed.cols + srcC] ?? 0));
    }
  }

  let contourField: Float32Array = segField;
  let contourCols = sCols;
  let contourRows = sRows;
  let contourXCoords: number[] | undefined;
  let contourYCoords: number[] | undefined;

  if (darkEdgeEnabled && darkEdgeWidthMm > 0) {
    const resampled = buildDarkEdgeResampledField(
      segField,
      sCols,
      sRows,
      sectionWidthMm,
      sectionHeightMm,
      totalDetail,
      seamFlags,
      darkEdgeWidthMm,
      darkEdgeThreshold
    );
    contourField = resampled.field;
    contourCols = resampled.cols;
    contourRows = resampled.rows;
    contourXCoords = resampled.xCoords;
    contourYCoords = resampled.yCoords;
  }

  const smoothIterations = filament.curveSmoothing ?? 2;
  const simplifyToleranceMm = 0.08;

  const blackAcc = new MeshAccumulator();
  const whiteAcc = new MeshAccumulator();

  if (isFaceDown) {
    for (let k = 1; k <= totalDetail; k++) {
      const z0 = schedule.detailZBoundaries[k - 1];
      const z1 = schedule.detailZBoundaries[k];
      const contours = extractContoursAtThreshold(
        contourField,
        contourCols,
        contourRows,
        sectionWidthMm,
        sectionHeightMm,
        k - 0.5,
        {
          smoothIterations,
          simplifyToleranceMm,
          xCoords: contourXCoords,
          yCoords: contourYCoords,
        }
      );

      const inset0 = efMm > 0 && efZ > 0 && z0 < efZ - 1e-6 ? efMm * (1 - z0 / efZ) : 0;
      const inset1 = efMm > 0 && efZ > 0 && z1 < efZ - 1e-6 ? efMm * (1 - z1 / efZ) : 0;

      for (const wp of contours.whitePolys) {
        if (inset0 > 1e-6 || inset1 > 1e-6) {
          whiteAcc.emitLoftedPolyWithHoles(
            mapPolySeamInset(wp, sectionWidthMm, sectionHeightMm, inset0, seamFlags),
            z0,
            mapPolySeamInset(wp, sectionWidthMm, sectionHeightMm, inset1, seamFlags),
            z1
          );
        } else {
          whiteAcc.emitPolyWithHoles(wp, z0, z1);
        }
      }
      for (const bp of contours.blackPolys) {
        if (inset0 > 1e-6 || inset1 > 1e-6) {
          blackAcc.emitLoftedPolyWithHoles(
            mapPolySeamInset(bp, sectionWidthMm, sectionHeightMm, inset0, seamFlags),
            z0,
            mapPolySeamInset(bp, sectionWidthMm, sectionHeightMm, inset1, seamFlags),
            z1
          );
        } else {
          blackAcc.emitPolyWithHoles(bp, z0, z1);
        }
      }
    }

    let pocketCount = 0;
    if (hasSeamFeatures && pocketDepthMm > 0) {
      const seamOpts: SeamFeatureEdgeOptions = {
        hasTop: hasTopSeam,
        hasBot: hasBottomSeam,
        hasLeft: hasLeftSeam,
        hasRight: hasRightSeam,
        drawMm,
        pocketToleranceOffsetMm: pocketTolOffsetMm,
        enableShiplap,
        overrideTabSlotPositions: options.overrideTabSlotPositions,
        edgeNotches: options.edgeNotches,
      };
      pocketCount = isSlideMixedStyle(connectorStyle)
        ? blackAcc.emitBackedSlabWithSlideMixed(
            sectionWidthMm,
            sectionHeightMm,
            detailZ,
            geom.pocketFloorZMm,
            round4(geom.bossTopZMm - TAB_SLOT_DEPTH_MM),
            totalZ,
            geom.bossTopZMm,
            tabSlotWallClearanceMm,
            options.slideSeamOrientation ?? DEFAULT_SLIDE_SEAM_ORIENTATION,
            seamOpts
          )
        : isTabConnectorStyle(connectorStyle)
          ? blackAcc.emitBackedSlabWithTabSlots(
              sectionWidthMm,
              sectionHeightMm,
              detailZ,
              geom.pocketFloorZMm,
              totalZ,
              geom.bossTopZMm,
              connectorStyle,
              tabSlotWallClearanceMm,
              seamOpts
            )
          : blackAcc.emitBackedSlabWithSeams(
              sectionWidthMm,
              sectionHeightMm,
              detailZ,
              geom.pocketFloorZMm,
              totalZ,
              geom.bossTopZMm,
              seamOpts
            );
    } else {
      blackAcc.emitPolyWithHoles({ outer: panelRect, holes: [] }, detailZ, totalZ);
    }

    const parts: MultiMaterialPart[] = [];
    const blackMesh = blackAcc.toMeshData();
    if (blackMesh.triangles.length > 0) {
      parts.push({ name: 'Black', mesh: blackMesh, extruder: 1, colorHex: FILAMENT_COLORS.black });
    }
    const whiteMesh = whiteAcc.toMeshData();
    if (whiteMesh.triangles.length > 0) {
      parts.push({ name: 'White', mesh: whiteMesh, extruder: 2, colorHex: FILAMENT_COLORS.white });
    }

    return {
      parts,
      sectionWidthMm,
      sectionHeightMm,
      pocketCount,
      pocketDepthMm: hasSeamFeatures ? geom.pocketDepthMm : 0,
      pocketFloorZMm: hasSeamFeatures ? geom.pocketFloorZMm : totalZ,
      slabTopZMm: totalZ,
      bossTopZMm: hasSeamFeatures ? geom.bossTopZMm : totalZ,
      bossExtraHeightMm: hasSeamFeatures ? geom.bossExtraHeightMm : 0,
    };
  } else {
    blackAcc.emitPolyWithHoles({ outer: panelRect, holes: [] }, 0, baseZ);
    for (let k = 1; k <= totalDetail; k++) {
      const z0 = baseZ + schedule.detailZBoundaries[k - 1];
      const z1 = baseZ + schedule.detailZBoundaries[k];
      const contours = extractContoursAtThreshold(
        segField,
        sCols,
        sRows,
        sectionWidthMm,
        sectionHeightMm,
        k - 0.5,
        { smoothIterations, simplifyToleranceMm }
      );
      for (const wp of contours.whitePolys) {
        whiteAcc.emitPolyWithHoles(wp, z0, z1);
      }
    }
  }

  const parts: MultiMaterialPart[] = [];
  const blackMesh = blackAcc.toMeshData();
  if (blackMesh.triangles.length > 0) {
    parts.push({ name: 'Black', mesh: blackMesh, extruder: 1, colorHex: FILAMENT_COLORS.black });
  }
  const whiteMesh = whiteAcc.toMeshData();
  if (whiteMesh.triangles.length > 0) {
    parts.push({ name: 'White', mesh: whiteMesh, extruder: 2, colorHex: FILAMENT_COLORS.white });
  }

  return {
    parts,
    sectionWidthMm,
    sectionHeightMm,
    pocketCount: 0,
    pocketDepthMm: 0,
    pocketFloorZMm: totalZ,
    slabTopZMm: totalZ,
    bossTopZMm: totalZ,
    bossExtraHeightMm: 0,
  };
}

export function buildTabHookConnectorMesh(): MeshData {
  const s = TAB_HOOK_SHAFT_HALF_W_MM;
  const sp = TAB_HOOK_SPLIT_HALF_W_MM;
  const bh = TAB_HOOK_BRIDGE_HALF_LEN_MM;
  const tl = TAB_HOOK_TAB_HALF_LEN_MM;
  const hw = TAB_HOOK_OUTER_HALF_W_MM;
  const tw = TAB_HOOK_TIP_HALF_W_MM;
  const rib = TAB_HOOK_CRUSH_RIB_MM;
  const crestY = TAB_HOOK_CREST_Y_MM;
  const retY = TAB_HOOK_THROAT_LEN_MM + 0.02;
  const retStepY = retY - TAB_HOOK_DRAW_STEP_MM;
  const yCross = crestY + ((hw - s) / (hw - tw)) * (tl - crestY);

  const halfLoop = (signY: 1 | -1, withHook: boolean): Point2D[] => {
    const raw: Point2D[] = [
      { x: s, y: bh },
      { x: s, y: 4.5 },
      { x: s + rib, y: 4.5 },
      { x: s + rib, y: 5.1 },
      { x: s, y: 5.1 },
      { x: s, y: 9.0 },
      { x: s + rib, y: 9.0 },
      { x: s + rib, y: 9.6 },
      { x: s, y: 9.6 },
      { x: s, y: retY },
      ...(withHook
        ? [
            { x: 3.85, y: retY },
            { x: 4.0, y: retStepY },
            { x: hw, y: retStepY },
            { x: hw, y: crestY },
          ]
        : []),
      { x: s, y: yCross },
      { x: tw, y: tl },
      { x: sp, y: tl },
      { x: sp, y: bh },
      { x: -sp, y: bh },
      { x: -sp, y: tl },
      { x: -tw, y: tl },
      { x: -s, y: yCross },
      ...(withHook
        ? [
            { x: -hw, y: crestY },
            { x: -hw, y: retStepY },
            { x: -4.0, y: retStepY },
            { x: -3.85, y: retY },
          ]
        : []),
      { x: -s, y: retY },
      { x: -s, y: 9.6 },
      { x: -s - rib, y: 9.6 },
      { x: -s - rib, y: 9.0 },
      { x: -s, y: 9.0 },
      { x: -s, y: 5.1 },
      { x: -s - rib, y: 5.1 },
      { x: -s - rib, y: 4.5 },
      { x: -s, y: 4.5 },
      { x: -s, y: bh },
    ];
    return signY === 1 ? raw : raw.map((p) => ({ x: -p.x, y: -p.y }));
  };

  const loopLower = [...halfLoop(1, true), ...halfLoop(-1, true)];
  const loopUpper = [...halfLoop(1, false), ...halfLoop(-1, false)];

  const verts: number[] = [];
  const tris: number[] = [];
  const map = new Map<string, number>();
  const addV = (x: number, y: number, z: number): number => {
    const rx = Math.round(x * 10000);
    const ry = Math.round(y * 10000);
    const rz = Math.round(z * 10000);
    const key = `${rx},${ry},${rz}`;
    const ex = map.get(key);
    if (ex !== undefined) return ex;
    const id = verts.length / 3;
    map.set(key, id);
    verts.push(rx / 10000, ry / 10000, rz / 10000);
    return id;
  };

  const emitCap = (loop: Point2D[], z: number, faceUp: boolean) => {
    const { coords, indices } = triangulateLoopWithExactBoundary(loop);
    const ids = new Array<number>(coords.length / 2);
    for (let i = 0; i < ids.length; i++) ids[i] = addV(coords[i * 2], coords[i * 2 + 1], z);
    for (let t = 0; t < indices.length; t += 3) {
      if (faceUp) tris.push(ids[indices[t]], ids[indices[t + 1]], ids[indices[t + 2]]);
      else tris.push(ids[indices[t]], ids[indices[t + 2]], ids[indices[t + 1]]);
    }
  };

  const emitBand = (l0: Point2D[], z0: number, l1: Point2D[], z1: number) => {
    for (let i = 0; i < l0.length; i++) {
      const next = (i + 1) % l0.length;
      const b0 = addV(l0[i].x, l0[i].y, z0);
      const b1 = addV(l0[next].x, l0[next].y, z0);
      const t0 = addV(l1[i].x, l1[i].y, z1);
      const t1 = addV(l1[next].x, l1[next].y, z1);
      tris.push(b0, b1, t1, b0, t1, t0);
    }
  };

  const earCapBase: Point2D[] = [
    { x: s, y: retY },
    { x: 3.85, y: retY },
    { x: 4.0, y: retStepY },
    { x: hw, y: retStepY },
    { x: hw, y: crestY },
    { x: s, y: yCross },
  ];

  emitCap(loopLower, 0, false);
  emitBand(loopLower, 0, loopLower, TAB_HOOK_HEIGHT_MM);
  for (const sx of [1, -1]) {
    for (const sy of [1, -1]) {
      const ear = earCapBase.map((p) => ({ x: p.x * sx, y: p.y * sy }));
      emitCap(ensureWinding(ear, true), TAB_HOOK_HEIGHT_MM, true);
    }
  }
  emitBand(loopUpper, TAB_HOOK_HEIGHT_MM, loopUpper, TAB_HOOK_PRONG_HEIGHT_MM);
  emitCap(loopUpper, TAB_HOOK_PRONG_HEIGHT_MM, true);

  return { vertices: new Float32Array(verts), triangles: new Uint32Array(tris) };
}

export function buildTabHookWedgeMesh(): MeshData {
  const hw = TAB_HOOK_WEDGE_HALF_W_MM;
  const hl = TAB_HOOK_WEDGE_HALF_LEN_MM;
  const bc = TAB_HOOK_WEDGE_BRIDGE_CLEAR_MM;
  const zs = TAB_HOOK_WEDGE_STRAP_HEIGHT_MM;
  const zt = TAB_HOOK_PRONG_HEIGHT_MM;
  const zTop = TAB_HOOK_WEDGE_TOTAL_HEIGHT_MM;
  const inset = zTop - zt;

  const verts: number[] = [];
  const tris: number[] = [];
  const map = new Map<string, number>();
  const addV = (x: number, y: number, z: number): number => {
    const rx = Math.round(x * 10000);
    const ry = Math.round(y * 10000);
    const rz = Math.round(z * 10000);
    const key = `${rx},${ry},${rz}`;
    const ex = map.get(key);
    if (ex !== undefined) return ex;
    const id = verts.length / 3;
    map.set(key, id);
    verts.push(rx / 10000, ry / 10000, rz / 10000);
    return id;
  };
  const emitCap = (loop: Point2D[], z: number, faceUp: boolean) => {
    const { coords, indices } = triangulateLoopWithExactBoundary(ensureWinding(loop, true));
    const ids = new Array<number>(coords.length / 2);
    for (let i = 0; i < ids.length; i++) ids[i] = addV(coords[i * 2], coords[i * 2 + 1], z);
    for (let t = 0; t < indices.length; t += 3) {
      if (faceUp) tris.push(ids[indices[t]], ids[indices[t + 1]], ids[indices[t + 2]]);
      else tris.push(ids[indices[t]], ids[indices[t + 2]], ids[indices[t + 1]]);
    }
  };
  const emitBand = (l0: Point2D[], z0: number, l1: Point2D[], z1: number) => {
    for (let i = 0; i < l0.length; i++) {
      const next = (i + 1) % l0.length;
      const b0 = addV(l0[i].x, l0[i].y, z0);
      const b1 = addV(l0[next].x, l0[next].y, z0);
      const t0 = addV(l1[i].x, l1[i].y, z1);
      const t1 = addV(l1[next].x, l1[next].y, z1);
      tris.push(b0, b1, t1, b0, t1, t0);
    }
  };

  const strapLoop: Point2D[] = [
    { x: hw, y: -hl },
    { x: hw, y: -bc },
    { x: hw, y: bc },
    { x: hw, y: hl },
    { x: -hw, y: hl },
    { x: -hw, y: bc },
    { x: -hw, y: -bc },
    { x: -hw, y: -hl },
  ];
  const midCap: Point2D[] = [
    { x: -hw, y: -bc },
    { x: hw, y: -bc },
    { x: hw, y: bc },
    { x: -hw, y: bc },
  ];
  const tinePosBase: Point2D[] = [
    { x: -hw, y: bc },
    { x: hw, y: bc },
    { x: hw, y: hl },
    { x: -hw, y: hl },
  ];
  const tinePosTop: Point2D[] = [
    { x: -hw + inset, y: bc + inset },
    { x: hw - inset, y: bc + inset },
    { x: hw - inset, y: hl - inset },
    { x: -hw + inset, y: hl - inset },
  ];
  const tineNegBase: Point2D[] = [
    { x: -hw, y: -hl },
    { x: hw, y: -hl },
    { x: hw, y: -bc },
    { x: -hw, y: -bc },
  ];
  const tineNegTop: Point2D[] = [
    { x: -hw + inset, y: -hl + inset },
    { x: hw - inset, y: -hl + inset },
    { x: hw - inset, y: -bc - inset },
    { x: -hw + inset, y: -bc - inset },
  ];

  emitCap(strapLoop, 0, false);
  emitBand(strapLoop, 0, strapLoop, zs);
  emitCap(midCap, zs, true);
  emitBand(tinePosBase, zs, tinePosBase, zt);
  emitBand(tinePosBase, zt, tinePosTop, zTop);
  emitCap(tinePosTop, zTop, true);
  emitBand(tineNegBase, zs, tineNegBase, zt);
  emitBand(tineNegBase, zt, tineNegTop, zTop);
  emitCap(tineNegTop, zTop, true);

  return { vertices: new Float32Array(verts), triangles: new Uint32Array(tris) };
}

export function buildTabDovetailConnectorMesh(): MeshData {
  const tw = TAB_DOVETAIL_THROAT_HALF_W_MM;
  const hw = TAB_DOVETAIL_HEAD_HALF_W_MM;
  const nl = TAB_DOVETAIL_NECK_LEN_MM;
  const hl = TAB_DOVETAIL_TAB_HALF_LEN_MM;
  const rib = TAB_DOVETAIL_CRUSH_RIB_MM;
  const nx0 = TAB_DOVETAIL_NOSE_X0_MM;
  const nx1 = TAB_DOVETAIL_NOSE_X1_MM;
  const anchorX = TAB_DOVETAIL_BEAM_ANCHOR_X_MM;
  const beamT = TAB_DOVETAIL_BEAM_THICKNESS_MM;
  const relBackY = hl - beamT - 1.15;
  const relFrontY = hl - beamT;
  const gapX = -3.6;
  const zLead = 0.55;
  const zStep = TAB_DOVETAIL_LATCH_STEP_Z_MM;
  const zTop = TAB_DOVETAIL_HEIGHT_MM;
  const nosePeakY = TAB_DOVETAIL_END_LEN_MM + TAB_DOVETAIL_LATCH_ENGAGEMENT_MM;
  const noseBaseY = nosePeakY - zLead;

  const flankX = (y: number) => tw + ((hw - tw) / (hl - nl)) * (y - nl);

  const halfLoop = (sign: 1 | -1, noseY: number | null): Point2D[] => {
    const raw: Point2D[] = [
      { x: tw, y: nl },
      { x: flankX(6.0), y: 6.0 },
      { x: flankX(6.0) + rib, y: 6.0 },
      { x: flankX(6.6) + rib, y: 6.6 },
      { x: flankX(6.6), y: 6.6 },
      { x: flankX(11.0), y: 11.0 },
      { x: flankX(11.0) + rib, y: 11.0 },
      { x: flankX(11.6) + rib, y: 11.6 },
      { x: flankX(11.6), y: 11.6 },
      { x: hw, y: hl },
      { x: nx1, y: hl },
      ...(noseY !== null
        ? [
            { x: nx1, y: noseY },
            { x: nx0, y: noseY },
          ]
        : []),
      { x: nx0, y: hl },
      { x: gapX, y: hl },
      { x: gapX, y: relFrontY },
      { x: anchorX, y: relFrontY },
      { x: anchorX, y: relBackY },
      { x: -anchorX, y: relBackY },
      { x: -anchorX, y: hl },
      { x: -hw, y: hl },
      { x: -flankX(11.6), y: 11.6 },
      { x: -flankX(11.6) - rib, y: 11.6 },
      { x: -flankX(11.0) - rib, y: 11.0 },
      { x: -flankX(11.0), y: 11.0 },
      { x: -flankX(6.6), y: 6.6 },
      { x: -flankX(6.6) - rib, y: 6.6 },
      { x: -flankX(6.0) - rib, y: 6.0 },
      { x: -flankX(6.0), y: 6.0 },
      { x: -tw, y: nl },
    ];
    return sign === 1 ? raw : raw.map((p) => ({ x: -p.x, y: -p.y }));
  };

  const loop0 = [...halfLoop(1, noseBaseY), ...halfLoop(-1, noseBaseY)];
  const loopLead = [...halfLoop(1, nosePeakY), ...halfLoop(-1, nosePeakY)];
  const loopUpper = [...halfLoop(1, null), ...halfLoop(-1, null)];

  const verts: number[] = [];
  const tris: number[] = [];
  const map = new Map<string, number>();
  const addV = (x: number, y: number, z: number): number => {
    const rx = Math.round(x * 10000);
    const ry = Math.round(y * 10000);
    const rz = Math.round(z * 10000);
    const key = `${rx},${ry},${rz}`;
    const ex = map.get(key);
    if (ex !== undefined) return ex;
    const id = verts.length / 3;
    map.set(key, id);
    verts.push(rx / 10000, ry / 10000, rz / 10000);
    return id;
  };
  const emitCap = (loop: Point2D[], z: number, faceUp: boolean) => {
    const { coords, indices } = triangulatePolyWithHoles(ensureWinding(loop, true), []);
    const ids = new Array<number>(coords.length / 2);
    for (let i = 0; i < ids.length; i++) ids[i] = addV(coords[i * 2], coords[i * 2 + 1], z);
    for (let t = 0; t < indices.length; t += 3) {
      const a = ids[indices[t]];
      const b = ids[indices[t + 1]];
      const c = ids[indices[t + 2]];
      if (a === b || b === c || c === a) continue;
      if (faceUp) tris.push(a, b, c);
      else tris.push(a, c, b);
    }
  };
  const emitBand = (l0: Point2D[], z0: number, l1: Point2D[], z1: number) => {
    for (let i = 0; i < l0.length; i++) {
      const next = (i + 1) % l0.length;
      const b0 = addV(l0[i].x, l0[i].y, z0);
      const b1 = addV(l0[next].x, l0[next].y, z0);
      const t0 = addV(l1[i].x, l1[i].y, z1);
      const t1 = addV(l1[next].x, l1[next].y, z1);
      tris.push(b0, b1, t1, b0, t1, t0);
    }
  };

  emitCap(loop0, 0, false);
  emitBand(loop0, 0, loopLead, zLead);
  emitBand(loopLead, zLead, loopLead, zStep);
  emitCap(
    [
      { x: nx1, y: hl },
      { x: nx1, y: nosePeakY },
      { x: nx0, y: nosePeakY },
      { x: nx0, y: hl },
    ],
    zStep,
    true
  );
  emitCap(
    [
      { x: -nx1, y: -hl },
      { x: -nx1, y: -nosePeakY },
      { x: -nx0, y: -nosePeakY },
      { x: -nx0, y: -hl },
    ],
    zStep,
    true
  );
  emitBand(loopUpper, zStep, loopUpper, zTop);
  emitCap(loopUpper, zTop, true);

  return { vertices: new Float32Array(verts), triangles: new Uint32Array(tris) };
}

export function buildSlideRailMesh(): MeshData {
  const halfLen = SLIDE_RAIL_LEN_MM * 0.5;
  const xInBase = SLIDE_RAIL_LEG_IN_BASE_U_MM;
  const xOutBase = SLIDE_RAIL_LEG_OUT_BASE_U_MM;
  const xInTop = xInBase + (SLIDE_RIB_TOP_H_MM - SLIDE_BASE_VERT_H_MM);
  const xBridgeTop = xOutBase - (SLIDE_RAIL_HEIGHT_MM - SLIDE_BASE_VERT_H_MM);
  const zTop = SLIDE_RAIL_HEIGHT_MM;
  const zLegBase = SLIDE_RAIL_HEIGHT_MM - SLIDE_BASE_VERT_H_MM;
  const zLegSlopeTop = SLIDE_RAIL_HEIGHT_MM - SLIDE_RIB_TOP_H_MM;
  const zBridgeTop = SLIDE_RAIL_HEIGHT_MM - SLIDE_RAIL_BRIDGE_BOT_Z_MM;

  const profile: Point2D[] = [
    { x: -xBridgeTop, y: 0 },
    { x: xBridgeTop, y: 0 },
    { x: xOutBase, y: zLegBase },
    { x: xOutBase, y: zTop },
    { x: xInBase, y: zTop },
    { x: xInBase, y: zLegBase },
    { x: xInTop, y: zLegSlopeTop },
    { x: xInTop, y: zBridgeTop },
    { x: -xInTop, y: zBridgeTop },
    { x: -xInTop, y: zLegSlopeTop },
    { x: -xInBase, y: zLegBase },
    { x: -xInBase, y: zTop },
    { x: -xOutBase, y: zTop },
    { x: -xOutBase, y: zLegBase },
  ];

  const ccw = ensureWinding(profile, true);
  const verts: number[] = [];
  const tris: number[] = [];
  const map = new Map<string, number>();
  const addV = (x: number, y: number, z: number): number => {
    const rx = Math.round(x * 10000);
    const ry = Math.round(y * 10000);
    const rz = Math.round(z * 10000);
    const key = `${rx},${ry},${rz}`;
    const ex = map.get(key);
    if (ex !== undefined) return ex;
    const id = verts.length / 3;
    map.set(key, id);
    verts.push(rx / 10000, ry / 10000, rz / 10000);
    return id;
  };

  const { coords, indices } = triangulateLoopWithExactBoundary(ccw);
  const frontIds = new Array<number>(coords.length / 2);
  const backIds = new Array<number>(coords.length / 2);
  for (let i = 0; i < frontIds.length; i++) {
    frontIds[i] = addV(coords[i * 2], -halfLen, coords[i * 2 + 1]);
    backIds[i] = addV(coords[i * 2], halfLen, coords[i * 2 + 1]);
  }
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t];
    const b = indices[t + 1];
    const c = indices[t + 2];
    tris.push(frontIds[a], frontIds[b], frontIds[c]);
    tris.push(backIds[a], backIds[c], backIds[b]);
  }
  for (let i = 0; i < ccw.length; i++) {
    const next = (i + 1) % ccw.length;
    const f0 = addV(ccw[i].x, -halfLen, ccw[i].y);
    const f1 = addV(ccw[next].x, -halfLen, ccw[next].y);
    const b0 = addV(ccw[i].x, halfLen, ccw[i].y);
    const b1 = addV(ccw[next].x, halfLen, ccw[next].y);
    tris.push(f0, b0, b1, f0, b1, f1);
  }
  return { vertices: new Float32Array(verts), triangles: new Uint32Array(tris) };
}

export function buildSlideRetainerMesh(): MeshData {
  const hw = SLIDE_RETAINER_HALF_W_MM;
  const hl = SLIDE_RETAINER_LEN_MM * 0.5;
  const beamT = SLIDE_RETAINER_BEAM_T_MM;
  const reliefFrontY = hl - beamT;
  const reliefBackY = reliefFrontY - 1.15;
  const anchorX = 7.3;
  const gapRightX = -5.2;
  const gapLeftX = -6.2;
  const nx0 = -4.8;
  const nx1 = -2.4;
  const zLead = 0.5;
  const zStep = SLIDE_RETAINER_STEP_Z_MM;
  const zTop = SLIDE_RETAINER_HEIGHT_MM;
  const nosePeakY = hl + SLIDE_RETAINER_NOSE_PROTRUSION_MM;
  const noseBaseY = nosePeakY - zLead;

  const makeLoop = (noseY: number | null): Point2D[] => [
    { x: hw, y: -hl },
    { x: hw, y: hl },
    { x: nx1, y: hl },
    ...(noseY !== null
      ? [
          { x: nx1, y: noseY },
          { x: nx0, y: noseY },
        ]
      : []),
    { x: nx0, y: hl },
    { x: gapRightX, y: hl },
    { x: gapRightX, y: reliefFrontY },
    { x: anchorX, y: reliefFrontY },
    { x: anchorX, y: reliefBackY },
    { x: gapLeftX, y: reliefBackY },
    { x: gapLeftX, y: hl },
    { x: -hw, y: hl },
    { x: -hw, y: -hl },
  ];

  const loop0 = ensureWinding(makeLoop(noseBaseY), true);
  const loopLead = ensureWinding(makeLoop(nosePeakY), true);
  const loopUpper = ensureWinding(makeLoop(null), true);

  const verts: number[] = [];
  const tris: number[] = [];
  const map = new Map<string, number>();
  const addV = (x: number, y: number, z: number): number => {
    const rx = Math.round(x * 10000);
    const ry = Math.round(y * 10000);
    const rz = Math.round(z * 10000);
    const key = `${rx},${ry},${rz}`;
    const ex = map.get(key);
    if (ex !== undefined) return ex;
    const id = verts.length / 3;
    map.set(key, id);
    verts.push(rx / 10000, ry / 10000, rz / 10000);
    return id;
  };
  const emitCap = (loop: Point2D[], z: number, faceUp: boolean) => {
    const { coords, indices } = triangulatePolyWithHoles(ensureWinding(loop, true), []);
    const ids = new Array<number>(coords.length / 2);
    for (let i = 0; i < ids.length; i++) ids[i] = addV(coords[i * 2], coords[i * 2 + 1], z);
    for (let t = 0; t < indices.length; t += 3) {
      const a = ids[indices[t]];
      const b = ids[indices[t + 1]];
      const c = ids[indices[t + 2]];
      if (a === b || b === c || c === a) continue;
      if (faceUp) tris.push(a, b, c);
      else tris.push(a, c, b);
    }
  };
  const emitBand = (l0: Point2D[], z0: number, l1: Point2D[], z1: number) => {
    for (let i = 0; i < l0.length; i++) {
      const next = (i + 1) % l0.length;
      const b0 = addV(l0[i].x, l0[i].y, z0);
      const b1 = addV(l0[next].x, l0[next].y, z0);
      const t0 = addV(l1[i].x, l1[i].y, z1);
      const t1 = addV(l1[next].x, l1[next].y, z1);
      tris.push(b0, b1, t1, b0, t1, t0);
    }
  };

  emitCap(loop0, 0, false);
  emitBand(loop0, 0, loopLead, zLead);
  emitBand(loopLead, zLead, loopLead, zStep);
  emitCap(
    [
      { x: nx1, y: hl },
      { x: nx1, y: nosePeakY },
      { x: nx0, y: nosePeakY },
      { x: nx0, y: hl },
    ],
    zStep,
    true
  );
  emitBand(loopUpper, zStep, loopUpper, zTop);
  emitCap(loopUpper, zTop, true);

  return { vertices: new Float32Array(verts), triangles: new Uint32Array(tris) };
}

function transformMesh(
  mesh: MeshData,
  fn: (x: number, y: number, z: number) => [number, number, number],
  flipWinding = false
): MeshData {
  const vertices = new Float32Array(mesh.vertices.length);
  for (let i = 0; i < mesh.vertices.length; i += 3) {
    const [nx, ny, nz] = fn(mesh.vertices[i], mesh.vertices[i + 1], mesh.vertices[i + 2]);
    vertices[i] = nx;
    vertices[i + 1] = ny;
    vertices[i + 2] = nz;
  }
  const triangles = new Uint32Array(mesh.triangles.length);
  if (flipWinding) {
    for (let t = 0; t < mesh.triangles.length; t += 3) {
      triangles[t] = mesh.triangles[t];
      triangles[t + 1] = mesh.triangles[t + 2];
      triangles[t + 2] = mesh.triangles[t + 1];
    }
  } else {
    triangles.set(mesh.triangles);
  }
  return { vertices, triangles };
}

function pointInPoly2D(pt: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function signedArea2D(poly: Point2D[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

function clipSingleShellAtMaxX(mesh: MeshData, maxX: number): MeshData {
  const { vertices, triangles } = mesh;
  const eps = 1e-6;
  const keyPt = (y: number, z: number) => `${Math.round(y * 10000)},${Math.round(z * 10000)}`;

  const outVerts: number[] = [];
  const outTris: number[] = [];
  const vMap = new Map<string, number>();
  const addV = (x: number, y: number, z: number): number => {
    const rx = Math.round(x * 10000);
    const ry = Math.round(y * 10000);
    const rz = Math.round(z * 10000);
    const k = `${rx},${ry},${rz}`;
    const ex = vMap.get(k);
    if (ex !== undefined) return ex;
    const id = outVerts.length / 3;
    vMap.set(k, id);
    outVerts.push(rx / 10000, ry / 10000, rz / 10000);
    return id;
  };

  type Pt3 = [number, number, number];
  const interp = (a: Pt3, b: Pt3): Pt3 => {
    const t = (maxX - a[0]) / (b[0] - a[0]);
    return [maxX, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };

  const emitTri = (a: Pt3, b: Pt3, c: Pt3) => {
    const ia = addV(a[0], a[1], a[2]);
    const ib = addV(b[0], b[1], b[2]);
    const ic = addV(c[0], c[1], c[2]);
    if (ia === ib || ib === ic || ic === ia) return;
    outTris.push(ia, ib, ic);
  };

  for (let t = 0; t < triangles.length; t += 3) {
    const i0 = triangles[t] * 3;
    const i1 = triangles[t + 1] * 3;
    const i2 = triangles[t + 2] * 3;
    const pts: Pt3[] = [
      [vertices[i0], vertices[i0 + 1], vertices[i0 + 2]],
      [vertices[i1], vertices[i1 + 1], vertices[i1 + 2]],
      [vertices[i2], vertices[i2 + 1], vertices[i2 + 2]],
    ];
    const inside = pts.map((p) => p[0] <= maxX + eps);
    const inCount = (inside[0] ? 1 : 0) + (inside[1] ? 1 : 0) + (inside[2] ? 1 : 0);
    if (inCount === 0) continue;
    if (inCount === 3) {
      emitTri(pts[0], pts[1], pts[2]);
      continue;
    }

    const poly: Pt3[] = [];
    for (let e = 0; e < 3; e++) {
      const a = pts[e];
      const b = pts[(e + 1) % 3];
      const aIn = inside[e];
      const bIn = inside[(e + 1) % 3];
      if (aIn) poly.push(a);
      if (aIn !== bIn) poly.push(interp(a, b));
    }
    if (poly.length >= 3) {
      for (let k = 1; k < poly.length - 1; k++) {
        emitTri(poly[0], poly[k], poly[k + 1]);
      }
    }
  }

  const halfEdges = new Map<string, { u: number; v: number; count: number }>();
  for (let t = 0; t < outTris.length; t += 3) {
    const a = outTris[t];
    const b = outTris[t + 1];
    const c = outTris[t + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = `${u}->${v}`;
      const ex = halfEdges.get(k);
      if (ex) ex.count++;
      else halfEdges.set(k, { u, v, count: 1 });
    }
  }

  const dirAdj = new Map<string, Point2D[]>();
  const ptLookup = new Map<string, Point2D>();
  for (const entry of halfEdges.values()) {
    const revCount = halfEdges.get(`${entry.v}->${entry.u}`)?.count ?? 0;
    const net = entry.count - revCount;
    if (net <= 0) continue;
    const ux = outVerts[entry.u * 3];
    const vx = outVerts[entry.v * 3];
    if (Math.abs(ux - maxX) > 1e-3 || Math.abs(vx - maxX) > 1e-3) continue;
    const pU: Point2D = { x: outVerts[entry.v * 3 + 1], y: outVerts[entry.v * 3 + 2] };
    const pV: Point2D = { x: outVerts[entry.u * 3 + 1], y: outVerts[entry.u * 3 + 2] };
    const ku = keyPt(pU.x, pU.y);
    const kv = keyPt(pV.x, pV.y);
    if (ku === kv) continue;
    for (let c = 0; c < net; c++) {
      ptLookup.set(ku, pU);
      ptLookup.set(kv, pV);
      const list = dirAdj.get(ku);
      if (list) list.push(pV);
      else dirAdj.set(ku, [pV]);
    }
  }

  const loops: Point2D[][] = [];
  for (const [startK, list] of dirAdj.entries()) {
    while (list.length > 0) {
      const startPt = ptLookup.get(startK)!;
      const loop: Point2D[] = [startPt];
      let nextPt = list.pop()!;
      let guard = 0;
      while (keyPt(nextPt.x, nextPt.y) !== startK && guard++ < 5000) {
        loop.push(nextPt);
        const nk = keyPt(nextPt.x, nextPt.y);
        const nextList = dirAdj.get(nk);
        if (!nextList || nextList.length === 0) break;
        nextPt = nextList.pop()!;
      }
      if (loop.length >= 3 && Math.abs(signedArea2D(loop)) > 1e-6) {
        loops.push(loop);
      }
    }
  }

  const outers = loops.filter((l) => signedArea2D(l) > 0);
  const holes = loops.filter((l) => signedArea2D(l) < 0);
  const groups = outers.map((outer) => ({ outer, holes: [] as Point2D[][], area: signedArea2D(outer) }));
  for (const h of holes) {
    let bestIdx = -1;
    let bestArea = Infinity;
    for (let i = 0; i < groups.length; i++) {
      if (groups[i].area < bestArea && pointInPoly2D(h[0], groups[i].outer)) {
        bestArea = groups[i].area;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) groups[bestIdx].holes.push(h);
  }

  for (const g of groups) {
    const { coords, indices } = triangulatePolyWithHoles(g.outer, g.holes);
    const ptCount = coords.length / 2;
    let tris = indices.slice();
    const px = (i: number) => coords[i * 2];
    const py = (i: number) => coords[i * 2 + 1];
    let changed = true;
    let guard = 0;
    while (changed && guard++ < 16) {
      changed = false;
      const next: number[] = [];
      for (let t = 0; t < tris.length; t += 3) {
        const a = tris[t];
        const b = tris[t + 1];
        const c = tris[t + 2];
        const area2 =
          (px(b) - px(a)) * (py(c) - py(a)) - (py(b) - py(a)) * (px(c) - px(a));
        if (Math.abs(area2) <= 1e-6) continue;
        let split = false;
        const triEdges: Array<[number, number, number]> = [
          [a, b, c],
          [b, c, a],
          [c, a, b],
        ];
        for (const [u, v, opp] of triEdges) {
          const ux = px(u);
          const uy = py(u);
          const dx = px(v) - ux;
          const dy = py(v) - uy;
          const lenSq = dx * dx + dy * dy;
          if (lenSq < 1e-8) continue;
          const len = Math.sqrt(lenSq);
          const mids: Array<{ idx: number; proj: number }> = [];
          for (let m = 0; m < ptCount; m++) {
            if (m === u || m === v || m === opp) continue;
            const rx = px(m) - ux;
            const ry = py(m) - uy;
            const proj = rx * dx + ry * dy;
            if (proj <= 1e-5 || proj >= lenSq - 1e-5) continue;
            const cross = Math.abs(rx * dy - ry * dx) / len;
            if (cross <= 1e-3) {
              mids.push({ idx: m, proj });
            }
          }
          if (mids.length > 0) {
            mids.sort((p, q) => p.proj - q.proj);
            const chain = [u, ...mids.map((m) => m.idx), v];
            for (let k = 0; k < chain.length - 1; k++) {
              next.push(chain[k], chain[k + 1], opp);
            }
            split = true;
            changed = true;
            break;
          }
        }
        if (!split) next.push(a, b, c);
      }
      tris = next;
    }
    const ids = new Array<number>(ptCount);
    for (let i = 0; i < ptCount; i++) {
      ids[i] = addV(maxX, px(i), py(i));
    }
    for (let t = 0; t < tris.length; t += 3) {
      const a = ids[tris[t]];
      const b = ids[tris[t + 1]];
      const c = ids[tris[t + 2]];
      if (a === b || b === c || c === a) continue;
      outTris.push(a, b, c);
    }
  }

  return { vertices: new Float32Array(outVerts), triangles: new Uint32Array(outTris) };
}

function splitMeshIntoShells(mesh: MeshData): MeshData[] {
  const vCount = mesh.vertices.length / 3;
  const parent = new Int32Array(vCount);
  for (let i = 0; i < vCount; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let t = 0; t < mesh.triangles.length; t += 3) {
    union(mesh.triangles[t], mesh.triangles[t + 1]);
    union(mesh.triangles[t + 1], mesh.triangles[t + 2]);
  }
  const triGroups = new Map<number, number[]>();
  for (let t = 0; t < mesh.triangles.length; t += 3) {
    const r = find(mesh.triangles[t]);
    const list = triGroups.get(r);
    if (list) list.push(t);
    else triGroups.set(r, [t]);
  }
  const shells: MeshData[] = [];
  for (const tris of triGroups.values()) {
    const remap = new Map<number, number>();
    const verts: number[] = [];
    const outTris: number[] = [];
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const oldIdx = mesh.triangles[t + k];
        let nextIdx = remap.get(oldIdx);
        if (nextIdx === undefined) {
          nextIdx = verts.length / 3;
          remap.set(oldIdx, nextIdx);
          verts.push(
            mesh.vertices[oldIdx * 3],
            mesh.vertices[oldIdx * 3 + 1],
            mesh.vertices[oldIdx * 3 + 2]
          );
        }
        outTris.push(nextIdx);
      }
    }
    shells.push({ vertices: new Float32Array(verts), triangles: new Uint32Array(outTris) });
  }
  return shells;
}

function clipClosedMeshAtMaxX(mesh: MeshData, maxX: number): MeshData {
  const shells = splitMeshIntoShells(mesh);
  const clipped = shells
    .map((s) => clipSingleShellAtMaxX(s, maxX))
    .filter((s) => s.triangles.length > 0);
  return mergeMeshData(clipped);
}

export function buildSeatedJointSectionMesh(
  layout: LayoutConfig,
  filament: FilamentConfig,
  slotWallClearanceMm = 0.1 + TAB_PLATE_SHRINKAGE_PER_SIDE_MM
): MeshData {
  const plateW = 40;
  const plateH = 30;
  const couponFilament: FilamentConfig = {
    ...filament,
    orientation: 'face-down',
    useGrayFilament: false,
    curveSmoothing: 0,
  };
  const geom = resolveConnectorGeometry(couponFilament, {
    connectorStyle: 'tab-hook',
    isThreeColor: false,
  });
  const fixture = makeCouponProcessedPanel(plateW, plateH * 2, couponFilament);
  const builtA = buildPanelMultiMaterialParts(fixture, couponFilament, {
    segCol: 0,
    segRow: 0,
    segCols: 1,
    segRows: 2,
    connectorStyle: 'tab-hook',
    connectorClearanceMm: layout.connectorClearanceMm,
    tabSlotWallClearanceMm: slotWallClearanceMm,
    connectorElephantFootMm: 0,
    seamShiplap: false,
    seamDarkEdgeEnabled: false,
  });
  const builtB = buildPanelMultiMaterialParts(fixture, couponFilament, {
    segCol: 0,
    segRow: 1,
    segCols: 1,
    segRows: 2,
    connectorStyle: 'tab-hook',
    connectorClearanceMm: layout.connectorClearanceMm,
    tabSlotWallClearanceMm: slotWallClearanceMm,
    connectorElephantFootMm: 0,
    seamShiplap: false,
    seamDarkEdgeEnabled: false,
  });

  const slotCenterX = getPocketPositionsAlongSeam(plateW)[0];
  const shiftA = builtA.parts.map((p) =>
    transformMesh(p.mesh, (x, y, z) => [x - slotCenterX, y, z])
  );
  const shiftB = builtB.parts.map((p) =>
    transformMesh(p.mesh, (x, y, z) => [x - slotCenterX, y - builtB.sectionHeightMm, z])
  );
  const hook = transformMesh(buildTabHookConnectorMesh(), (x, y, z) => [
    x,
    y,
    geom.pocketFloorZMm + z,
  ]);
  const wedge = transformMesh(
    buildTabHookWedgeMesh(),
    (x, y, z) => [x, y, geom.bossTopZMm - z],
    true
  );

  const cutX = 3.55;
  return mergeMeshData([
    ...shiftA.map((m) => clipClosedMeshAtMaxX(m, cutX)),
    ...shiftB.map((m) => clipClosedMeshAtMaxX(m, cutX)),
    clipClosedMeshAtMaxX(hook, cutX),
    clipClosedMeshAtMaxX(wedge, cutX),
  ]);
}

export function buildConnectorKeyMesh(
  thicknessMm: number,
  clearanceMm = 0.1,
  options: ConnectorKeyOptions = {}
): MeshData {
  const keyTotalH = Math.max(0.4, thicknessMm);
  const pocketDepth = Math.max(
    0.1,
    options.pocketDepthMm ?? Math.min(keyTotalH, DEFAULT_CONNECTOR_POCKET_DEPTH_MM)
  );
  const c = Math.max(0, Math.min(0.6, clearanceMm));
  const tolOffset = options.toleranceOffsetMm ?? 0;
  const ucProfile = resolvePocketUndercutProfile(pocketDepth);
  const tipClearance = Math.min(CONNECTOR_SEATED_TIP_CLEARANCE_MM, pocketDepth * 0.08);
  const barbDepth = Math.max(
    0,
    Math.min(
      options.barbDepthMm ?? DEFAULT_CONNECTOR_BARB_DEPTH_MM,
      Math.max(0, ucProfile.undercutDepthMm - 0.05)
    )
  );
  const armThickness = Math.max(0.6, options.armThicknessMm ?? CONNECTOR_ARM_THICKNESS_MM);
  const preload =
    Math.max(
      0.04,
      Math.min(CONNECTOR_MAX_SEATED_INTERFERENCE_MM - 0.03, CONNECTOR_BASE_PRELOAD_MM - c)
    ) + tolOffset;

  const sBarbTop = Math.max(0.2, ucProfile.undercutTopDzMm - tipClearance);
  const sBarbPeak = Math.max(0.15, sBarbTop - barbDepth);
  const sBarbLand = Math.max(0.1, sBarbPeak - CONNECTOR_BARB_CREST_HEIGHT_MM);

  const rawZLevels = [
    0,
    Math.max(0, keyTotalH - pocketDepth),
    Math.max(0, keyTotalH - sBarbTop),
    Math.max(0, keyTotalH - sBarbPeak),
    Math.max(0, keyTotalH - sBarbLand),
    keyTotalH,
  ];
  rawZLevels.sort((a, b) => a - b);

  const zSlices: number[] = [];
  for (const z of rawZLevels) {
    if (zSlices.length === 0 || Math.abs(z - zSlices[zSlices.length - 1]) > 1e-4) {
      zSlices.push(z);
    }
  }

  const vBase = (u: number) =>
    CONNECTOR_THROAT_HALF_W_MM + CONNECTOR_DOVETAIL_SLOPE * (u - CONNECTOR_NECK_U_MM);

  const barbOffsetAtS = (s: number): number => {
    if (barbDepth <= 1e-6) return 0;
    if (s >= sBarbTop - 1e-6) return 0;
    if (s >= sBarbPeak - 1e-6) {
      return barbDepth * ((sBarbTop - s) / Math.max(1e-6, sBarbTop - sBarbPeak));
    }
    if (s >= sBarbLand - 1e-6) return barbDepth;
    return (
      -CONNECTOR_TIP_LEAD_INSET_MM +
      (barbDepth + CONNECTOR_TIP_LEAD_INSET_MM) * (s / Math.max(1e-6, sBarbLand))
    );
  };

  const buildSliceLoop = (z: number): Point2D[] => {
    const s = keyTotalH - z;
    const effDz = Math.min(pocketDepth, s + tipClearance);
    const shaftTaper = CONNECTOR_Z_TAPER_SLOPE * (pocketDepth - effDz);
    const padTaper =
      CONNECTOR_Z_TAPER_SLOPE * (pocketDepth - Math.max(effDz, ucProfile.undercutTopDzMm));
    const bOff = barbOffsetAtS(s);
    const tipBevel = s < 0.01 ? 0.12 : 0;

    const u1 = CONNECTOR_NECK_U_MM;
    const u2 = CONNECTOR_ARM_ROOT_U_MM;
    const u6 = 6.0;
    const u76 = CONNECTOR_ARM_PAD_START_U_MM;
    const u108 = CONNECTOR_ARM_PAD_END_U_MM;
    const u115 = CONNECTOR_KEY_HALF_LEN_MM;

    const xOut1 = Math.max(2.1, vBase(u1) - 0.25 - shaftTaper * 0.4 - tipBevel * 0.5);
    const xOut6 = Math.max(2.4, vBase(u6) - 0.25 - shaftTaper * 0.5 - tipBevel * 0.5);
    const xOut76Shaft = Math.max(2.7, vBase(u76) + preload - padTaper);
    const xOut108Shaft = Math.max(3.0, vBase(u108) + preload - padTaper);
    const xOut115Shaft = Math.max(2.9, vBase(u115) + preload - 0.3 - padTaper);
    const xOut76 = Math.max(2.6, xOut76Shaft + bOff);
    const xOut108 = Math.max(2.9, xOut108Shaft + bOff);
    const xOut115 = Math.max(2.8, xOut115Shaft + Math.min(bOff * 0.5, barbDepth * 0.5));

    const xIn115 = Math.min(xOut115 - 0.65, xOut115Shaft - armThickness);
    const xIn108 = Math.min(xOut108 - 0.65, xOut108Shaft - armThickness);
    const xIn76 = Math.min(xOut76 - 0.65, xOut76Shaft - armThickness);
    const xIn6 = Math.min(xOut6 - 0.65, xOut6 - armThickness);
    const xIn2 = Math.min(xOut1 - 0.65, vBase(u2) - 0.25 - armThickness);

    const xSp2 = Math.max(0.5, Math.min(xIn2 - 0.65, 0.8));
    const xSp6 = Math.max(0.6, Math.min(xIn6 - 0.65, 1.05));
    const xSp76 = Math.max(0.7, Math.min(xIn76 - 0.65, 1.25));
    const xSp108 = Math.max(0.8, Math.min(xIn108 - 0.65, 1.45));
    const xSp115 = Math.max(0.8, Math.min(xIn115 - 0.65, 1.45));

    return [
      { x: xOut1, y: u1 },
      { x: xOut6, y: u6 },
      { x: xOut76, y: u76 },
      { x: xOut108, y: u108 },
      { x: xOut115, y: u115 },
      { x: xIn115, y: u115 },
      { x: xIn108, y: u108 },
      { x: xIn76, y: u76 },
      { x: xIn6, y: u6 },
      { x: xIn2, y: u2 },
      { x: xSp2, y: u2 },
      { x: xSp6, y: u6 },
      { x: xSp76, y: u76 },
      { x: xSp108, y: u108 },
      { x: xSp115, y: u115 },

      { x: -xSp115, y: u115 },
      { x: -xSp108, y: u108 },
      { x: -xSp76, y: u76 },
      { x: -xSp6, y: u6 },
      { x: -xSp2, y: u2 },
      { x: -xIn2, y: u2 },
      { x: -xIn6, y: u6 },
      { x: -xIn76, y: u76 },
      { x: -xIn108, y: u108 },
      { x: -xIn115, y: u115 },
      { x: -xOut115, y: u115 },
      { x: -xOut108, y: u108 },
      { x: -xOut76, y: u76 },
      { x: -xOut6, y: u6 },
      { x: -xOut1, y: u1 },

      { x: -xOut1, y: -u1 },
      { x: -xOut6, y: -u6 },
      { x: -xOut76, y: -u76 },
      { x: -xOut108, y: -u108 },
      { x: -xOut115, y: -u115 },
      { x: -xIn115, y: -u115 },
      { x: -xIn108, y: -u108 },
      { x: -xIn76, y: -u76 },
      { x: -xIn6, y: -u6 },
      { x: -xIn2, y: -u2 },
      { x: -xSp2, y: -u2 },
      { x: -xSp6, y: -u6 },
      { x: -xSp76, y: -u76 },
      { x: -xSp108, y: -u108 },
      { x: -xSp115, y: -u115 },

      { x: xSp115, y: -u115 },
      { x: xSp108, y: -u108 },
      { x: xSp76, y: -u76 },
      { x: xSp6, y: -u6 },
      { x: xSp2, y: -u2 },
      { x: xIn2, y: -u2 },
      { x: xIn6, y: -u6 },
      { x: xIn76, y: -u76 },
      { x: xIn108, y: -u108 },
      { x: xIn115, y: -u115 },
      { x: xOut115, y: -u115 },
      { x: xOut108, y: -u108 },
      { x: xOut76, y: -u76 },
      { x: xOut6, y: -u6 },
      { x: xOut1, y: -u1 },
    ];
  };

  const loops = zSlices.map((z) => buildSliceLoop(z));
  const ringN = loops[0].length;
  const vertices = new Float32Array(zSlices.length * ringN * 3);
  for (let s = 0; s < zSlices.length; s++) {
    const z = zSlices[s];
    const loop = loops[s];
    for (let i = 0; i < ringN; i++) {
      const off = (s * ringN + i) * 3;
      vertices[off] = loop[i].x;
      vertices[off + 1] = loop[i].y;
      vertices[off + 2] = z;
    }
  }

  const triangles: number[] = [];
  const botTri = triangulatePolyWithHoles(loops[0], []);
  for (let t = 0; t < botTri.indices.length; t += 3) {
    triangles.push(botTri.indices[t], botTri.indices[t + 2], botTri.indices[t + 1]);
  }
  const topBase = (zSlices.length - 1) * ringN;
  const topTri = triangulatePolyWithHoles(loops[zSlices.length - 1], []);
  for (let t = 0; t < topTri.indices.length; t += 3) {
    triangles.push(
      topBase + topTri.indices[t],
      topBase + topTri.indices[t + 1],
      topBase + topTri.indices[t + 2]
    );
  }
  for (let s = 0; s < zSlices.length - 1; s++) {
    const base0 = s * ringN;
    const base1 = (s + 1) * ringN;
    for (let i = 0; i < ringN; i++) {
      const next = (i + 1) % ringN;
      const b0 = base0 + i;
      const b1 = base0 + next;
      const t0 = base1 + i;
      const t1 = base1 + next;
      triangles.push(b0, b1, t1, b0, t1, t0);
    }
  }

  return { vertices, triangles: new Uint32Array(triangles) };
}

/**
 * Build a multi-material calibration step-wedge swatch matching the chosen orientation
 * and filament pair (`'black'` = White on Black, `'gray'` = White on Gray, or any
 * `{ foreground, background }` pair of `'black' | 'gray' | 'white'`).
 */
export function buildCalibrationSwatchParts(
  filament: Pick<FilamentConfig, 'orientation' | 'layerHeightMm' | 'baseLayers' | 'whiteLayers' | 'useGrayFilament' | 'grayLayers'> &
    Partial<Pick<FilamentConfig, 'initialLayerHeightMm' | 'variableLayerHeights' | 'earlyLayerHeightMm' | 'backingLayerHeightMm'>>,
  swatchBackingOrPair: 'black' | 'gray' | { foreground: FilamentColorId; background: FilamentColorId } = 'black'
): { parts: MultiMaterialPart[]; widthMm: number; heightMm: number; stepCount: number } {
  const totalSteps = getTotalDetailLayers(filament);
  const schedule = getLayerHeightSchedule(filament);
  const stepCount = totalSteps + 1;
  const padWidthMm = 10;
  const dividerMm = 1.2;
  const marginMm = 2.0;
  const heightMm = 28;
  const widthMm = marginMm * 2 + stepCount * padWidthMm + (stepCount - 1) * dividerMm;

  const cols = Math.max(24, Math.round(widthMm / 1.0));
  const rows = 14;
  const cellW = widthMm / cols;
  const cellH = heightMm / rows;
  const isFaceDown = filament.orientation === 'face-down';
  const totalLayers = filament.baseLayers + totalSteps;

  const blackLo = new Uint8Array(cols * rows);
  const blackHi = new Uint8Array(cols * rows);
  const whiteLo = new Uint8Array(cols * rows);
  const whiteHi = new Uint8Array(cols * rows);

  for (let r = 0; r < rows; r++) {
    const y = (r + 0.5) * cellH;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const x = ((isFaceDown ? cols - 1 - c : c) + 0.5) * cellW;
      let step = 0;
      const inMargin = x < marginMm || x > widthMm - marginMm || y < 2.2 || y > heightMm - 2.2;
      if (!inMargin) {
        const innerX = x - marginMm;
        const pitch = padWidthMm + dividerMm;
        const stepIdx = Math.floor(innerX / pitch);
        const posInPitch = innerX - stepIdx * pitch;
        if (stepIdx >= 0 && stepIdx < stepCount && posInPitch <= padWidthMm) {
          step = stepIdx;
        }
      }
      if (isFaceDown) {
        whiteLo[idx] = 0; whiteHi[idx] = step;
        blackLo[idx] = step; blackHi[idx] = totalLayers;
      } else {
        blackLo[idx] = 0; blackHi[idx] = filament.baseLayers;
        whiteLo[idx] = filament.baseLayers; whiteHi[idx] = filament.baseLayers + step;
      }
    }
  }

  const pair: { foreground: FilamentColorId; background: FilamentColorId } =
    typeof swatchBackingOrPair === 'string'
      ? { foreground: 'white', background: swatchBackingOrPair }
      : swatchBackingOrPair;

  const slotMeta: Record<FilamentColorId, { name: string; extruder: 1 | 2 | 3; colorHex: string }> = {
    black: { name: 'Black', extruder: 1, colorHex: FILAMENT_COLORS.black },
    white: { name: 'White', extruder: 2, colorHex: FILAMENT_COLORS.white },
    gray: { name: 'Gray', extruder: 3, colorHex: FILAMENT_COLORS.gray },
  };
  const bgMeta = slotMeta[pair.background];
  const fgMeta = slotMeta[pair.foreground];

  return {
    parts: [
      {
        name: bgMeta.name,
        mesh: buildVoxelColumnMesh(widthMm, heightMm, cols, rows, filament.layerHeightMm, blackLo, blackHi, schedule.allZLevels),
        extruder: bgMeta.extruder,
        colorHex: bgMeta.colorHex,
      },
      {
        name: fgMeta.name,
        mesh: buildVoxelColumnMesh(widthMm, heightMm, cols, rows, filament.layerHeightMm, whiteLo, whiteHi, schedule.allZLevels),
        extruder: fgMeta.extruder,
        colorHex: fgMeta.colorHex,
      },
    ],
    widthMm,
    heightMm,
    stepCount,
  };
}

export function buildCalibrationSwatchMesh(
  filament: Pick<FilamentConfig, 'layerHeightMm' | 'baseLayers' | 'whiteLayers' | 'useGrayFilament' | 'grayLayers'>
): { mesh: MeshData; widthMm: number; heightMm: number; stepCount: number } {
  const res = buildCalibrationSwatchParts({ ...filament, orientation: 'face-down' });
  return { mesh: res.parts[0].mesh, widthMm: res.widthMm, heightMm: res.heightMm, stepCount: res.stepCount };
}

function escapeXml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmt(n: number): string {
  return Number(n.toFixed(4)).toString();
}

function meshToXml(mesh: MeshData): string {
  const { vertices, triangles } = mesh;
  const vCount = vertices.length / 3;
  const tCount = triangles.length / 3;
  const vLines = new Array<string>(vCount);
  for (let v = 0; v < vCount; v++) {
    const o = v * 3;
    vLines[v] = `<vertex x="${fmt(vertices[o])}" y="${fmt(vertices[o + 1])}" z="${fmt(vertices[o + 2])}"/>`;
  }
  const tLines = new Array<string>(tCount);
  for (let t = 0; t < tCount; t++) {
    const o = t * 3;
    tLines[t] = `<triangle v1="${triangles[o]}" v2="${triangles[o + 1]}" v3="${triangles[o + 2]}"/>`;
  }
  return `      <mesh>
        <vertices>
${vLines.join('\n')}
        </vertices>
        <triangles>
${tLines.join('\n')}
        </triangles>
      </mesh>`;
}

function makeUuid(tag: string, id: number): string {
  const hex = id.toString(16).padStart(8, '0');
  return `${hex}-${tag}-4c03-9d28-80fed5dfa1dc`;
}

/**
 * 57 non-`filament_` per-filament array keys from Bambu Studio's
 * `fdm_filament_common.json` / `fdm_filament_pla.json` that must stay
 * length-synchronized with `filamentCount` for multi-color slicing to succeed.
 */
const EXTRA_FILAMENT_ARRAY_KEYS = new Set<string>([
  'activate_air_filtration',
  'additional_cooling_fan_speed',
  'additional_fan_full_speed_layer',
  'chamber_temperatures',
  'circle_compensation_speed',
  'close_additional_fan_first_x_layers',
  'close_fan_the_first_x_layers',
  'complete_print_exhaust_fan_speed',
  'cool_plate_temp',
  'cool_plate_temp_initial_layer',
  'cooling_perimeter_transition_distance',
  'cooling_slowdown_logic',
  'counter_coef_1',
  'counter_coef_2',
  'counter_coef_3',
  'counter_limit_max',
  'counter_limit_min',
  'diameter_limit',
  'during_print_exhaust_fan_speed',
  'effect_plate_temp',
  'effect_plate_temp_initial_layer',
  'eng_plate_temp',
  'eng_plate_temp_initial_layer',
  'fan_cooling_layer_time',
  'fan_max_speed',
  'fan_min_speed',
  'first_x_layer_fan_speed',
  'full_fan_speed_layer',
  'hole_coef_1',
  'hole_coef_2',
  'hole_coef_3',
  'hole_limit_max',
  'hole_limit_min',
  'hot_plate_temp',
  'hot_plate_temp_initial_layer',
  'impact_strength_z',
  'long_retractions_when_ec',
  'no_slow_down_for_cooling_on_outwalls',
  'nozzle_temperature',
  'nozzle_temperature_initial_layer',
  'nozzle_temperature_range_high',
  'nozzle_temperature_range_low',
  'overhang_fan_speed',
  'overhang_fan_threshold',
  'override_process_overhang_speed',
  'reduce_fan_stop_start_freq',
  'required_nozzle_HRC',
  'retraction_distances_when_ec',
  'slow_down_for_layer_cooling',
  'slow_down_layer_time',
  'slow_down_min_speed',
  'supertack_plate_temp',
  'supertack_plate_temp_initial_layer',
  'temperature_vitrification',
  'textured_plate_temp',
  'textured_plate_temp_initial_layer',
  'volumetric_speed_coefficients',
]);

/**
 * Clone the genuine Bambu Studio 02.09.02.65 P1S `project_settings.config` template
 * and keep every per-filament array strictly length-synchronized to `filamentCount` (2 or 3).
 */
function buildBambuProjectSettings(
  plateW: number,
  plateH: number,
  metadata: PrintMetadata
): string {
  const ps: Record<string, unknown> = structuredClone(bambuProjectTemplate) as Record<string, unknown>;
  const targetCount = metadata.singleColor ? 1 : metadata.useGrayFilament ? 3 : 2;
  const colours = metadata.singleColor
    ? ['#18181B']
    : metadata.useGrayFilament
      ? ['#18181B', '#F8F8FA', '#7A7E86']
      : ['#18181B', '#F8F8FA'];

  // Synchronize all per-filament arrays (both `filament_*` and the 57 extra keys) to exact length `targetCount`
  for (const [key, val] of Object.entries(ps)) {
    if (!Array.isArray(val)) continue;
    if ((key.startsWith('filament_') || EXTRA_FILAMENT_ARRAY_KEYS.has(key)) && (val.length === 1 || val.length === 2)) {
      if (key === 'filament_self_index' || key === 'filament_map' || key === 'filament_map_2') {
        ps[key] = Array.from({ length: targetCount }, (_, i) => String(i + 1));
      } else {
        const next = [...val];
        while (next.length < targetCount) {
          next.push(next[next.length - 1]);
        }
        ps[key] = next.slice(0, targetCount);
      }
    }
  }

  const initialLh = metadata.initialLayerHeightMm ?? metadata.layerHeightMm;
  const earlyLh = metadata.earlyLayerHeightMm ?? metadata.layerHeightMm;
  const minLh = Math.min(0.07, initialLh, metadata.layerHeightMm, earlyLh);

  const flushMatrix: string[] = [];
  for (let i = 0; i < targetCount; i++) {
    for (let j = 0; j < targetCount; j++) {
      flushMatrix.push(i === j ? '0' : '280');
    }
  }
  const flushVector = Array.from({ length: targetCount * 2 }, () => '140');

  const processDiffs =
    'elefant_foot_compensation;initial_layer_acceleration;initial_layer_flow_ratio;initial_layer_infill_speed;initial_layer_print_height;initial_layer_speed;layer_height;sparse_infill_density;sparse_infill_pattern;wall_generator';
  const filamentDiffs =
    'hot_plate_temp;hot_plate_temp_initial_layer;textured_plate_temp;textured_plate_temp_initial_layer';

  ps.version = '02.09.02.65';
  ps.from = 'project';
  ps.name = 'project_settings';
  ps.curr_bed_type = 'High Temp Plate';
  ps.printable_area = ['0x0', `${plateW}x0`, `${plateW}x${plateH}`, `0x${plateH}`];
  ps.filament_colour = colours;
  ps.filament_type = Array.from({ length: targetCount }, () => 'PLA');
  ps.filament_map_mode = 'Auto For Flush';
  ps.flush_volumes_matrix = flushMatrix;
  ps.flush_volumes_vector = flushVector;
  ps.layer_height = metadata.layerHeightMm.toFixed(2);
  ps.initial_layer_print_height = initialLh.toFixed(2);
  ps.min_layer_height = [minLh.toFixed(2)];
  // Tuned slow first layer + Smooth PEI adhesion for fine 0.08 mm face-down art
  ps.initial_layer_speed = ['22', '22'];
  ps.initial_layer_infill_speed = ['35', '35'];
  ps.initial_layer_acceleration = ['300', '300'];
  ps.initial_layer_flow_ratio = '1.04';
  ps.hot_plate_temp_initial_layer = Array.from({ length: targetCount }, () => '60');
  ps.hot_plate_temp = Array.from({ length: targetCount }, () => '55');
  ps.textured_plate_temp_initial_layer = Array.from({ length: targetCount }, () => '60');
  ps.textured_plate_temp = Array.from({ length: targetCount }, () => '55');
  // Keep precise_z_height at '0': empirically '1' triggers Bambu Studio exit -100 with layer_config_ranges.xml
  ps.precise_z_height = '0';
  ps.sparse_infill_pattern = 'zig-zag';
  ps.sparse_infill_density = '100%';
  ps.wall_generator = 'arachne';
  ps.elefant_foot_compensation = '0.05';
  // Explicitly mark overridden keys so Bambu Studio does not revert them to system preset defaults on open
  ps.different_settings_to_system = [
    processDiffs,
    ...Array.from({ length: targetCount }, () => filamentDiffs),
    'min_layer_height',
  ];
  ps.inherits_group = Array.from({ length: targetCount + 2 }, () => '');

  return JSON.stringify(ps, null, 2);
}

export async function generateMultiMaterial3mfBlob(
  groups: ExportObjectGroup[],
  metadata: PrintMetadata,
  options?: { plateWidthMm?: number; plateHeightMm?: number }
): Promise<Blob> {
  const zip = new JSZip();

  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="png" ContentType="image/png"/>
 <Default Extension="gcode" ContentType="text/x.gcode"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

  const modelRelLines: string[] = [];
  const objResourceLines: string[] = [];
  const buildChunks: string[] = [];
  const configObjects: string[] = [];
  const platesMap = new Map<
    number,
    { name: string; instances: Array<{ objectId: number; identifyId: number }> }
  >();

  const plateW = options?.plateWidthMm ?? 256;
  const plateH = options?.plateHeightMm ?? 256;
  const distinctPlates = new Set(groups.map((g) => g.plateIndex).filter((p): p is number => p !== undefined && p >= 1));
  const totalPlateCount = Math.max(1, distinctPlates.size);
  // Bambu Studio arranges N plates into a ceil(sqrt(N))-column grid (2 for 3..4, 3 for 5..9, 4 for 10..16, etc.)
  const plateCols = Math.max(1, Math.ceil(Math.sqrt(totalPlateCount)));
  const pitchX = plateW * 1.2;
  const pitchY = plateH * 1.2;

  let nextId = 1;
  let nextObjFileIdx = 1;
  let nextIdentifyId = 100;
  let seqObjIdx = 0;
  const panelRangeObjectIds: number[] = [];

  for (const group of groups) {
    const nonEmptyParts = group.parts.filter((p) => p.mesh.triangles.length > 0);
    if (nonEmptyParts.length === 0) continue;

    // Bambu Studio's Metadata/layer_config_ranges.xml references 1-based sequential object indices
    // (NOT the XML resource parentId). Track them here for panel/swatch objects.
    seqObjIdx += 1;
    if (!group.skipLayerRanges) {
      panelRangeObjectIds.push(seqObjIdx);
    }

    // Put each assembly object's sub-meshes inside its own /3D/Objects/object_N.model
    // matching native Bambu Studio 02.09.02.65 production extension format.
    const objFileName = `object_${nextObjFileIdx}.model`;
    const objRelPath = `/3D/Objects/${objFileName}`;
    modelRelLines.push(
      ` <Relationship Target="${objRelPath}" Id="rel-${nextObjFileIdx}" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>`
    );
    nextObjFileIdx += 1;

    const partResourceChunks: string[] = [];
    const componentLines: string[] = [];
    const partConfigLines: string[] = [];
    let totalFaceCount = 0;

    for (const part of nonEmptyParts) {
      const partId = nextId++;
      const faceCount = Math.floor(part.mesh.triangles.length / 3);
      totalFaceCount += faceCount;
      partResourceChunks.push(
        `  <object id="${partId}" p:UUID="${makeUuid('81cb', partId)}" type="model">
${meshToXml(part.mesh)}
  </object>`
      );
      componentLines.push(
        `    <component p:path="${objRelPath}" objectid="${partId}" p:UUID="${makeUuid('b206', partId)}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>`
      );
      partConfigLines.push(
        `    <part id="${partId}" subtype="normal_part" uuid="${makeUuid('46b2', partId)}">
      <metadata key="name" value="${escapeXml(part.name)}"/>
      <metadata key="extruder" value="${part.extruder}"/>
      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
      <mesh_stat face_count="${faceCount}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>
    </part>`
      );
    }

    const objectModelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <resources>
${partResourceChunks.join('\n')}
 </resources>
 <build/>
</model>`;
    zip.folder('3D')?.folder('Objects')?.file(objFileName, objectModelXml);

    const parentId = nextId++;
    objResourceLines.push(
      `  <object id="${parentId}" p:UUID="${makeUuid('61cb', parentId)}" type="model">
   <components>
${componentLines.join('\n')}
   </components>
  </object>`
    );

    let ox = group.offsetX ?? 0;
    let oy = group.offsetY ?? 0;

    if (group.plateIndex !== undefined && group.plateIndex >= 1) {
      const pIdx0 = group.plateIndex - 1;
      const pCol = pIdx0 % plateCols;
      const pRow = Math.floor(pIdx0 / plateCols);
      const plateOriginX = pCol * pitchX;
      const plateOriginY = -pRow * pitchY;
      const objW = group.widthMm ?? 0;
      const objH = group.heightMm ?? 0;
      const centerX = objW > 0 ? (plateW - objW) / 2 : plateW / 2;
      const centerY = objH > 0 ? (plateH - objH) / 2 : plateH / 2;
      ox = plateOriginX + centerX + (group.offsetX ?? 0);
      oy = plateOriginY + centerY + (group.offsetY ?? 0);

      let plateEntry = platesMap.get(group.plateIndex);
      if (!plateEntry) {
        plateEntry = { name: group.plateName ?? group.name, instances: [] };
        platesMap.set(group.plateIndex, plateEntry);
      }
      plateEntry.instances.push({
        objectId: parentId,
        identifyId: nextIdentifyId++,
      });
    }

    buildChunks.push(
      `  <item objectid="${parentId}" p:UUID="${makeUuid('b1ec', parentId)}" transform="1 0 0 0 1 0 0 0 1 ${fmt(ox)} ${fmt(oy)} 0" printable="1"/>`
    );

    configObjects.push(
      `  <object id="${parentId}">
    <metadata key="name" value="${escapeXml(group.name)}"/>
    <metadata key="extruder" value="1"/>
    <metadata face_count="${totalFaceCount}"/>
${partConfigLines.join('\n')}
  </object>`
    );
  }

  const plateXmlChunks: string[] = [];
  if (platesMap.size > 0) {
    const sortedPlateIds = Array.from(platesMap.keys()).sort((a, b) => a - b);
    for (const pid of sortedPlateIds) {
      const entry = platesMap.get(pid)!;
      const instXml = entry.instances
        .map(
          (inst) => `    <model_instance>
      <metadata key="object_id" value="${inst.objectId}"/>
      <metadata key="instance_id" value="0"/>
      <metadata key="identify_id" value="${inst.identifyId}"/>
    </model_instance>`
        )
        .join('\n');
      plateXmlChunks.push(
        `  <plate>
    <metadata key="plater_id" value="${pid}"/>
    <metadata key="plater_name" value="${escapeXml(entry.name)}"/>
    <metadata key="locked" value="false"/>
    <metadata key="filament_map_mode" value="Auto For Flush"/>
    <metadata key="gcode_file" value=""/>
${instXml}
  </plate>`
      );
    }
  }

  const modelRelsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${modelRelLines.join('\n')}
</Relationships>`;

  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="Application">BambuStudio-02.09.02.65</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <metadata name="Title">${escapeXml(metadata.title)}</metadata>
 <metadata name="Description">${escapeXml(
    `Orientation: ${metadata.orientation} | Layer height: ${metadata.layerHeightMm}mm | Black layers: ${metadata.baseLayers} | White layers: ${metadata.whiteLayers} | Profile: ${metadata.profileName}`
  )}</metadata>
 <resources>
${objResourceLines.join('\n')}
 </resources>
 <build p:UUID="2c7c17d8-22b5-4d84-8835-1976022ea369">
${buildChunks.join('\n')}
 </build>
</model>`;

  const modelSettingsConfig = `<?xml version="1.0" encoding="UTF-8"?>
<config>
${configObjects.join('\n')}${plateXmlChunks.length > 0 ? '\n' + plateXmlChunks.join('\n') : ''}
  <assemble>
  </assemble>
</config>`;

  const sliceInfoConfig = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <header>
    <header_item key="X-BBL-Client-Type" value="slicer"/>
    <header_item key="X-BBL-Client-Version" value="02.09.02.65"/>
  </header>
</config>`;

  // Use the genuine Bambu Studio 02.09.02.65 P1S template so all 600+ keys and
  // per-filament arrays are strictly synchronized and never trigger OOB crashes.
  const projectSettingsConfig = buildBambuProjectSettings(plateW, plateH, metadata);

  const filamentSeqObj: Record<string, { nozzle_sequence: number[]; optimal_assignment: number[]; sequence: number[] }> = {};
  if (platesMap.size > 0) {
    for (const pid of Array.from(platesMap.keys()).sort((a, b) => a - b)) {
      filamentSeqObj[`plate_${pid}`] = { nozzle_sequence: [], optimal_assignment: [], sequence: [] };
    }
  } else {
    filamentSeqObj.plate_1 = { nozzle_sequence: [], optimal_assignment: [], sequence: [] };
  }

  zip.file('[Content_Types].xml', contentTypes);
  zip.folder('_rels')?.file('.rels', rels);
  zip.folder('3D')?.file('3dmodel.model', modelXml);
  zip.folder('3D')?.folder('_rels')?.file('3dmodel.model.rels', modelRelsXml);
  zip.folder('Metadata')?.file('model_settings.config', modelSettingsConfig);
  zip.folder('Metadata')?.file('slice_info.config', sliceInfoConfig);
  zip.folder('Metadata')?.file('project_settings.config', projectSettingsConfig);
  zip.folder('Metadata')?.file('filament_sequence.json', JSON.stringify(filamentSeqObj));

  // Embed native Bambu Studio Height Range Modifiers when variableLayerHeights is enabled
  if (metadata.variableLayerHeights && panelRangeObjectIds.length > 0) {
    const schedule = getLayerHeightSchedule({
      ...metadata,
      baseLayers: metadata.baseLayers + (metadata.bossExtraLayers ?? 0),
    });
    if (schedule.heightRanges.length > 0) {
      const objBlocks = panelRangeObjectIds.map((seqId) => {
        const rangeBlocks = schedule.heightRanges.map(
          (r) =>
            `  <range min_z="${fmt(r.minZ)}" max_z="${fmt(r.maxZ)}">\n   <option opt_key="layer_height">${fmt(r.layerHeightMm)}</option>\n  </range>`
        );
        return ` <object id="${seqId}">\n${rangeBlocks.join('\n')}\n </object>`;
      });
      const layerRangesXml = `<?xml version="1.0" encoding="utf-8"?>\n<objects>\n${objBlocks.join('\n')}\n</objects>\n`;
      zip.folder('Metadata')?.file('layer_config_ranges.xml', layerRangesXml);
    }
  }

  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 } });
}

/** Merge copies of `baseMesh` placed at XY offsets into a single MeshData. */
function mergeMeshesWithOffsets(
  baseMesh: MeshData,
  offsets: Array<{ dx: number; dy: number }>
): MeshData {
  const bv = baseMesh.vertices;
  const bt = baseMesh.triangles;
  const vCount = bv.length / 3;
  const tCount = bt.length / 3;
  const n = offsets.length;

  const vertices = new Float32Array(n * bv.length);
  const triangles = new Uint32Array(n * bt.length);

  for (let k = 0; k < n; k++) {
    const { dx, dy } = offsets[k];
    const vBase = k * bv.length;
    const tBase = k * bt.length;
    const vIdxOff = k * vCount;

    for (let i = 0; i < vCount; i++) {
      vertices[vBase + i * 3] = bv[i * 3] + dx;
      vertices[vBase + i * 3 + 1] = bv[i * 3 + 1] + dy;
      vertices[vBase + i * 3 + 2] = bv[i * 3 + 2];
    }
    for (let i = 0; i < tCount * 3; i++) {
      triangles[tBase + i] = bt[i] + vIdxOff;
    }
  }

  return { vertices, triangles };
}

/** Bambu Studio hard maximum plates per single .3mf project file (verified empirically against 02.09.02.65). */
export const BAMBU_MAX_PLATES = 36;

/**
 * Build a single Bambu Studio multi-plate `.3MF` file (when totalPlates <= 36)
 * OR a `.zip` containing multiple `<= 36`-plate Bambu Studio project `.3MF` files
 * (when totalPlates > 36) so Bambu Studio never crashes on its 36-plate limit.
 */
function buildConnectorPlateGroup(
  plateIndex: number,
  totalKeys: number,
  layout: LayoutConfig,
  filament: FilamentConfig,
  connectorCounts?: { slideCount: number; tabHookCount: number }
): { group: ExportObjectGroup; bossExtraLayers: number } {
  const geom = resolveConnectorGeometry(filament, {
    connectorStyle: layout.connectorStyle,
    connectorPocketDepthMm: layout.connectorPocketDepthMm,
    connectorProudMm: layout.connectorProudMm,
    isThreeColor: paletteUsesGray(filament),
  });
  const bossExtraLayers = geom.bossExtraLayers;

  if (layout.connectorStyle === 'slide-mixed') {
    const slideCount = Math.max(0, connectorCounts?.slideCount ?? Math.ceil(totalKeys * 0.5));
    const tabCount = Math.max(0, connectorCounts?.tabHookCount ?? Math.max(0, totalKeys - slideCount));
    const railMesh = buildSlideRailMesh();
    const retainerMesh = buildSlideRetainerMesh();
    const hookMesh = buildTabHookConnectorMesh();
    const wedgeMesh = buildTabHookWedgeMesh();
    const railOffsets: Array<{ dx: number; dy: number }> = [];
    const retainerOffsets: Array<{ dx: number; dy: number }> = [];
    const hookOffsets: Array<{ dx: number; dy: number }> = [];
    const wedgeOffsets: Array<{ dx: number; dy: number }> = [];
    const maxW = Math.max(120, (layout.plateWidthMm || 256) - 24);
    let cursorX = -maxW * 0.5 + 10;
    let cursorY = -80;
    let rowH = 0;
    const placeItem = (w: number, h: number): { dx: number; dy: number } => {
      if (cursorX + w > maxW * 0.5) {
        cursorX = -maxW * 0.5 + 10;
        cursorY += rowH + 6;
        rowH = 0;
      }
      const dx = cursorX + w * 0.5;
      const dy = cursorY + h * 0.5;
      cursorX += w + 5;
      rowH = Math.max(rowH, h);
      return { dx, dy };
    };
    for (let i = 0; i < slideCount; i++) {
      railOffsets.push(placeItem(16.8, 22.0));
      retainerOffsets.push(placeItem(16.6, 22.8));
    }
    for (let i = 0; i < tabCount; i++) {
      hookOffsets.push(placeItem(8.7, 36.0));
      wedgeOffsets.push(placeItem(3.2, 30.0));
    }
    const shiftAllY = -(cursorY + rowH + 80) * 0.5;
    for (const arr of [railOffsets, retainerOffsets, hookOffsets, wedgeOffsets]) {
      for (const o of arr) o.dy += shiftAllY;
    }
    const parts: MultiMaterialPart[] = [];
    if (railOffsets.length > 0) {
      parts.push({
        name: 'Connector_Slide_Rails',
        mesh: mergeMeshesWithOffsets(railMesh, railOffsets),
        extruder: 1,
        colorHex: FILAMENT_COLORS.black,
      });
    }
    if (retainerOffsets.length > 0) {
      parts.push({
        name: 'Connector_Slide_Retainers',
        mesh: mergeMeshesWithOffsets(retainerMesh, retainerOffsets),
        extruder: 1,
        colorHex: FILAMENT_COLORS.black,
      });
    }
    if (hookOffsets.length > 0) {
      parts.push({
        name: 'Connector_Tabs_Hooks',
        mesh: mergeMeshesWithOffsets(hookMesh, hookOffsets),
        extruder: 1,
        colorHex: FILAMENT_COLORS.black,
      });
    }
    if (wedgeOffsets.length > 0) {
      parts.push({
        name: 'Connector_Tabs_Wedges',
        mesh: mergeMeshesWithOffsets(wedgeMesh, wedgeOffsets),
        extruder: 1,
        colorHex: FILAMENT_COLORS.black,
      });
    }
    return {
      bossExtraLayers,
      group: {
        name: 'Connector_Tabs',
        plateIndex,
        plateName: 'Connector_Tabs',
        widthMm: 0,
        heightMm: 0,
        offsetX: 0,
        offsetY: 0,
        skipLayerRanges: true,
        parts,
      },
    };
  }

  if (layout.connectorStyle === 'tab-hook') {
    const hookMesh = buildTabHookConnectorMesh();
    const wedgeMesh = buildTabHookWedgeMesh();
    const cols = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(totalKeys))));
    const rows = Math.ceil(totalKeys / cols);
    const stepX = 18;
    const stepY = 40;
    const gridW = (cols - 1) * stepX + 12;
    const gridH = (rows - 1) * stepY + 36;
    const hookOffsets: Array<{ dx: number; dy: number }> = [];
    const wedgeOffsets: Array<{ dx: number; dy: number }> = [];
    for (let i = 0; i < totalKeys; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const bx = -gridW / 2 + 6 + col * stepX;
      const by = -gridH / 2 + 18 + row * stepY;
      hookOffsets.push({ dx: bx, dy: by });
      wedgeOffsets.push({ dx: bx + 7, dy: by });
    }
    const mergedHooks = mergeMeshesWithOffsets(hookMesh, hookOffsets);
    const mergedWedges = mergeMeshesWithOffsets(wedgeMesh, wedgeOffsets);
    return {
      bossExtraLayers,
      group: {
        name: 'Connector_Tabs',
        plateIndex,
        plateName: 'Connector_Tabs',
        widthMm: 0,
        heightMm: 0,
        offsetX: 0,
        offsetY: 0,
        skipLayerRanges: true,
        parts: [
          { name: 'Connector_Tabs_Hooks', mesh: mergedHooks, extruder: 1, colorHex: FILAMENT_COLORS.black },
          { name: 'Connector_Tabs_Wedges', mesh: mergedWedges, extruder: 1, colorHex: FILAMENT_COLORS.black },
        ],
      },
    };
  }

  if (layout.connectorStyle === 'tab-dovetail') {
    const tabMesh = buildTabDovetailConnectorMesh();
    const cols = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(totalKeys))));
    const rows = Math.ceil(totalKeys / cols);
    const stepX = 15;
    const stepY = 38;
    const gridW = (cols - 1) * stepX + 12;
    const gridH = (rows - 1) * stepY + 34;
    const offsets: Array<{ dx: number; dy: number }> = [];
    for (let i = 0; i < totalKeys; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      offsets.push({
        dx: -gridW / 2 + 6 + col * stepX,
        dy: -gridH / 2 + 17 + row * stepY,
      });
    }
    const mergedTabs = mergeMeshesWithOffsets(tabMesh, offsets);
    return {
      bossExtraLayers,
      group: {
        name: 'Connector_Tabs',
        plateIndex,
        plateName: 'Connector_Tabs',
        widthMm: 0,
        heightMm: 0,
        offsetX: 0,
        offsetY: 0,
        skipLayerRanges: true,
        parts: [{ name: 'Connector_Tabs', mesh: mergedTabs, extruder: 1, colorHex: FILAMENT_COLORS.black }],
      },
    };
  }

  const keyMesh = buildConnectorKeyMesh(geom.keyTotalHeightMm, layout.connectorClearanceMm, {
    pocketDepthMm: geom.pocketDepthMm,
    drawMm: layout.connectorDrawMm ?? DEFAULT_CONNECTOR_DRAW_MM,
  });
  const cols = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(totalKeys))));
  const rows = Math.ceil(totalKeys / cols);
  const stepX = 18;
  const stepY = 27;
  const gridW = (cols - 1) * stepX + 14;
  const gridH = (rows - 1) * stepY + 23;
  const offsets: Array<{ dx: number; dy: number }> = [];
  for (let i = 0; i < totalKeys; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    offsets.push({
      dx: -gridW / 2 + 7 + col * stepX,
      dy: -gridH / 2 + 11.5 + row * stepY,
    });
  }
  const mergedKeys = mergeMeshesWithOffsets(keyMesh, offsets);
  return {
    bossExtraLayers,
    group: {
      name: 'Connector_Keys',
      plateIndex,
      plateName: 'Connector_Keys',
      widthMm: 0,
      heightMm: 0,
      offsetX: 0,
      offsetY: 0,
      skipLayerRanges: true,
      parts: [{ name: 'Connector_Keys', mesh: mergedKeys, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    },
  };
}

export async function buildMultiPlateProjectBatch(
  segmentGroups: ExportObjectGroup[],
  panels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  totalKeys: number
): Promise<{ blob: Blob; filename: string; fileCount: number; plateCount: number }> {
  const allGroups: ExportObjectGroup[] = segmentGroups.map((g, i) => ({
    ...g,
    plateIndex: i + 1,
    plateName: g.plateName ?? g.name,
    offsetX: 0,
    offsetY: 0,
  }));

  let plateCount = segmentGroups.length;
  let bossExtraLayers = 0;

  if (totalKeys > 0 && filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)) {
    plateCount += 1;
    const built = buildConnectorPlateGroup(plateCount, totalKeys, layout, filament);
    bossExtraLayers = built.bossExtraLayers;
    allGroups.push(built.group);
  }

  if (plateCount <= BAMBU_MAX_PLATES) {
    const blob = await generateMultiMaterial3mfBlob(
      allGroups,
      {
        title: `PanelForge (${plateCount} plates)`,
        orientation: filament.orientation,
        layerHeightMm: filament.layerHeightMm,
        initialLayerHeightMm: filament.initialLayerHeightMm,
        variableLayerHeights: filament.variableLayerHeights,
        earlyLayerHeightMm: filament.earlyLayerHeightMm,
        backingLayerHeightMm: filament.backingLayerHeightMm,
        baseLayers: filament.baseLayers,
        bossExtraLayers,
        whiteLayers: filament.whiteLayers,
        useGrayFilament: paletteUsesGray(filament),
        grayLayers: filament.grayLayers,
        profileName: filament.profileName,
      },
      { plateWidthMm: layout.plateWidthMm, plateHeightMm: layout.plateHeightMm }
    );
    return {
      blob,
      filename: `panelforge_${panels.length}_panels_${plateCount}plates.3mf`,
      fileCount: 1,
      plateCount,
    };
  }

  const zip = new JSZip();
  const chunkCount = Math.ceil(allGroups.length / BAMBU_MAX_PLATES);

  for (let c = 0; c < chunkCount; c++) {
    const start = c * BAMBU_MAX_PLATES;
    const end = Math.min(allGroups.length, start + BAMBU_MAX_PLATES);
    const chunk = allGroups.slice(start, end).map((g, idx) => ({
      ...g,
      plateIndex: idx + 1,
    }));
    const chunkBlob = await generateMultiMaterial3mfBlob(
      chunk,
      {
        title: `PanelForge Part ${c + 1} (plates ${start + 1}-${end})`,
        orientation: filament.orientation,
        layerHeightMm: filament.layerHeightMm,
        initialLayerHeightMm: filament.initialLayerHeightMm,
        variableLayerHeights: filament.variableLayerHeights,
        earlyLayerHeightMm: filament.earlyLayerHeightMm,
        backingLayerHeightMm: filament.backingLayerHeightMm,
        baseLayers: filament.baseLayers,
        bossExtraLayers,
        whiteLayers: filament.whiteLayers,
        useGrayFilament: paletteUsesGray(filament),
        grayLayers: filament.grayLayers,
        profileName: filament.profileName,
      },
      { plateWidthMm: layout.plateWidthMm, plateHeightMm: layout.plateHeightMm }
    );
    zip.file(`panelforge_part${c + 1}_plates_${start + 1}-${end}.3mf`, chunkBlob);
  }

  zip.file('PRINT_INSTRUCTIONS.txt', buildPrintInstructions(panels, layout, filament, totalKeys));
  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 } });

  return {
    blob: zipBlob,
    filename: `panelforge_${panels.length}_panels_${plateCount}plates_${chunkCount}files.zip`,
    fileCount: chunkCount,
    plateCount,
  };
}

/**
 * Export **one multi-plate Bambu Studio `.3MF` project file per character (panel)**
 * bundled into a `.zip` alongside `PRINT_INSTRUCTIONS.txt`.
 * Each `panel_0N.3mf` holds all of that panel's segments (1 per plate) plus its
 * own merged `Connector_Keys` plate, keeping every file comfortably under Bambu
 * Studio's 36-plate hard limit.
 */
export async function exportPerPanelMultiPlateZip(
  panelProjects: Array<{
    name: string;
    segments: ExportObjectGroup[];
    keyCount: number;
    connectorCounts?: { slideCount: number; tabHookCount: number };
  }>,
  panels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig
): Promise<Blob> {
  const zip = new JSZip();
  let totalKeys = 0;

  for (const proj of panelProjects) {
    const { blob } = await buildMultiPlateProject3mf(
      proj.segments,
      layout,
      filament,
      proj.keyCount,
      proj.connectorCounts
    );
    zip.file(`${proj.name}.3mf`, blob);
    totalKeys += proj.keyCount;
  }

  zip.file('PRINT_INSTRUCTIONS.txt', buildPrintInstructions(panels, layout, filament, totalKeys));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 } });
}

/**
 * Build a single Bambu Studio multi-plate `.3MF` file where every panel/segment
 * sits on its own dedicated build plate (Plate 1, Plate 2, ...), plus a final
 * plate containing all beveled bowtie connector keys merged into one clean object.
 */
export async function buildMultiPlateProject3mf(
  segmentGroups: ExportObjectGroup[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  totalKeys: number,
  connectorCounts?: { slideCount: number; tabHookCount: number }
): Promise<{ blob: Blob; plateCount: number }> {
  const allGroups: ExportObjectGroup[] = segmentGroups.map((g, i) => ({
    ...g,
    plateIndex: i + 1,
    plateName: g.plateName ?? g.name,
    offsetX: 0,
    offsetY: 0,
  }));

  let plateCount = segmentGroups.length;
  let bossExtraLayers = 0;

  if (totalKeys > 0 && filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)) {
    plateCount += 1;
    const built = buildConnectorPlateGroup(plateCount, totalKeys, layout, filament, connectorCounts);
    bossExtraLayers = built.bossExtraLayers;
    allGroups.push(built.group);
  }

  const blob = await generateMultiMaterial3mfBlob(
    allGroups,
    {
      title: `PanelForge (${plateCount} plates)`,
      orientation: filament.orientation,
      layerHeightMm: filament.layerHeightMm,
      initialLayerHeightMm: filament.initialLayerHeightMm,
      variableLayerHeights: filament.variableLayerHeights,
      earlyLayerHeightMm: filament.earlyLayerHeightMm,
      backingLayerHeightMm: filament.backingLayerHeightMm,
      baseLayers: filament.baseLayers,
      bossExtraLayers,
      whiteLayers: filament.whiteLayers,
      useGrayFilament: paletteUsesGray(filament),
      grayLayers: filament.grayLayers,
      profileName: filament.profileName,
    },
    { plateWidthMm: layout.plateWidthMm, plateHeightMm: layout.plateHeightMm }
  );

  return { blob, plateCount };
}

export async function generate3mfBlob(
  objects: Array<{ name: string; mesh: MeshData; offsetX?: number; offsetY?: number }>,
  metadata: Omit<PrintMetadata, 'orientation'> & { orientation?: PrintMetadata['orientation'] }
): Promise<Blob> {
  return generateMultiMaterial3mfBlob(
    objects.map((o) => ({
      name: o.name,
      offsetX: o.offsetX,
      offsetY: o.offsetY,
      parts: [{ name: o.name, mesh: o.mesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    })),
    { ...metadata, orientation: metadata.orientation ?? 'face-down' }
  );
}

export function buildPrintInstructions(
  panels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  totalKeys: number
): string {
  const bounds = computeWallBounds(panels, layout);
  const schedule = getLayerHeightSchedule(filament);
  const totalZ = schedule.totalZMm;
  const isFaceDown = filament.orientation === 'face-down';

  const lines: string[] = [
    'PANELFORGE — BAMBU STUDIO MULTI-COLOR SMOOTH-CONTOUR .3MF INSTRUCTIONS',
    '======================================================================',
    '',
    `ORIENTATION: ${isFaceDown ? 'FACE-DOWN (SMOOTH PEI FRONT)' : 'FACE-UP (CONTOURED RELIEF)'}`,
    `  Initial layer height:     ${schedule.initialLayerHeightMm.toFixed(2)} mm (locked in .3mf project_settings)`,
    `  Detail layer height:      ${schedule.detailLayerHeightMm.toFixed(2)} mm`,
    ...(filament.variableLayerHeights
      ? [
          `  Variable layer heights:   ON — embedded in .3mf (Early L2–4: ${schedule.earlyLayerHeightMm.toFixed(2)} mm | Backing: ${schedule.backingLayerHeightMm.toFixed(2)} mm)`,
          ...schedule.heightRanges.map(
            (r) => `    Auto range modifier:    ${r.minZ.toFixed(2)} – ${r.maxZ.toFixed(2)} mm  →  ${r.layerHeightMm.toFixed(2)} mm`
          ),
        ]
      : []),
    '  Infill:                   100% rectilinear',
    '  Wall loops:               1–2',
    '  Supports:                 None',
    '  Bed plate:                Smooth PEI / High Temp Plate',
    '  Elephant foot comp:       0.15 mm (important for invisible hairline butt seams!)',
    '  Arachne wall generator:   On (keeps fine curved white edges razor sharp)',
    '',
    'AMS FILAMENT SLOT MAPPING (auto-assigned in .3mf)',
    '  Slot 1 (Black):           Backing / Black ink areas',
    '  Slot 2 (White):           Smooth contoured art detail & grayscale bleed',
    '',
    `  Total thickness:          ${totalZ.toFixed(2)} mm`,
    `  Calibration:              ${filament.profileName}`,
    '',
    'SECTIONS & CONNECTORS',
    `  Mode:                     ${layout.sectionsPerPanel === 0 ? 'Auto 2D fit to build plate' : `${layout.sectionsPerPanel} vertical rows`}`,
    `  Connector style:          ${
      layout.connectorStyle === 'slide-mixed'
        ? `Slide-in rails on ${layout.slideSeamOrientation === 'horizontal' ? 'horizontal' : 'vertical'} seams + hooked split tabs on ${layout.slideSeamOrientation === 'horizontal' ? 'vertical' : 'horizontal'} seams`
        : layout.connectorStyle === 'tab-hook'
          ? 'Separate flat-printed hooked split tabs + locking wedges'
          : layout.connectorStyle === 'tab-dovetail'
            ? 'Separate flat-printed rigid dovetail tabs with end Z-latches'
            : layout.connectorStyle === 'back-keys'
              ? 'Hidden back-recessed beveled bowtie keys'
              : 'None'
    }`,
  ];

  if (totalKeys > 0) {
    const drawVal = layout.connectorDrawMm ?? DEFAULT_CONNECTOR_DRAW_MM;
    const ribVal = layout.connectorRibHeightMm ?? DEFAULT_CONNECTOR_RIB_HEIGHT_MM;
    const efVal = layout.connectorElephantFootMm ?? DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM;
    if (isSlideMixedStyle(layout.connectorStyle)) {
      const slideOrientation = layout.slideSeamOrientation ?? DEFAULT_SLIDE_SEAM_ORIENTATION;
      lines.push(
        `  Slide seams:              ${slideOrientation} (double-dovetail slide rails + snap retainers, 3.60 mm channel)`,
        `  Tab seams:                ${slideOrientation === 'vertical' ? 'horizontal' : 'vertical'} (hooked split tabs + locking wedges, 3.00 mm slot)`,
        `  Assumed shrinkage:        ${TAB_PLATE_SHRINKAGE_PER_SIDE_MM.toFixed(3)} mm/side`,
        `  Seam elephant-foot comp:  ${efVal.toFixed(2)} mm chamfer on seam edges only`,
        '  Assembly:                 Assemble from bottom-right (R_M,C_N) to top-left (R1C1) face-down on a flat table.',
        '                            Drop each slide rail into the open entry bay, slide toward the closed stop, press the retainer clip in,',
        '                            and drop hooked tabs + locking wedges straight down into the perpendicular seam slots.'
      );
    } else if (isTabConnectorStyle(layout.connectorStyle)) {
      lines.push(
        `  Connector tabs:           ${totalKeys} ${layout.connectorStyle === 'tab-hook' ? 'hooked split tabs (+ wedges)' : 'rigid dovetail tabs'} (assumed shrinkage ${TAB_PLATE_SHRINKAGE_PER_SIDE_MM.toFixed(3)} mm/side)`,
        `  Seam elephant-foot comp:  ${efVal.toFixed(2)} mm chamfer on seam edges only`,
        '  Assembly:                 Lay segments face-down on a flat table, align V-registration lugs,',
        layout.connectorStyle === 'tab-hook'
          ? '                            squeeze tab prongs, drop into both slots until hooks click, then press the locking wedge flat into the split.'
          : '                            and drop the dovetail tab straight down into both slots until both end Z-latches click under the bridged lips.'
      );
    } else {
      lines.push(
        `  Connector keys:           ${totalKeys} compliant wedge keys (clearance ${layout.connectorClearanceMm.toFixed(2)} mm | draw ${drawVal.toFixed(2)} mm | rib ${ribVal.toFixed(1)} mm)`,
        `  Registration:             Self-aligning backing V-lugs and V-sockets`,
        `  Seam elephant-foot comp:  ${efVal.toFixed(2)} mm chamfer on seam edges only`,
        '  Assembly:                 Lay segments face-down on a flat table, align V-registration lugs,',
        '                            and press the snap-latch keys rib-up into the back pockets',
        '                            (narrow beveled tip in first) until the barbs click under the undercut ledges.'
      );
    }
  }

  lines.push(
    '',
    'FINAL WALL LAYOUT',
    `  Total wall span:          ${(bounds.totalWidthMm / 10).toFixed(1)} cm wide × ${(bounds.totalHeightMm / 10).toFixed(1)} cm tall`,
    `  Panel gap:                ${layout.gapMm.toFixed(1)} mm`,
    '',
    'PANEL OFFSETS (relative to center line; + = higher on wall)'
  );

  bounds.panelRects.forEach((r, idx) => {
    const sign = r.yOffsetMm >= 0 ? '+' : '';
    lines.push(
      `  panel_${String(idx + 1).padStart(2, '0')} :  ${r.width.toFixed(1)} × ${r.height.toFixed(1)} mm  |  Y offset: ${sign}${r.yOffsetMm.toFixed(1)} mm`
    );
  });

  return lines.join('\n');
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

export async function generateAllPanelsZip(
  fileGroups: Array<{ filename: string; group: ExportObjectGroup }>,
  panels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  totalKeys: number,
  connectorCounts?: { slideCount: number; tabHookCount: number }
): Promise<Blob> {
  const zip = new JSZip();
  const geomForZip = resolveConnectorGeometry(filament, {
    connectorStyle: layout.connectorStyle,
    connectorPocketDepthMm: layout.connectorPocketDepthMm,
    connectorProudMm: layout.connectorProudMm,
    isThreeColor: paletteUsesGray(filament),
  });
  const metadata: PrintMetadata = {
    title: 'PanelForge Panel',
    orientation: filament.orientation,
    layerHeightMm: filament.layerHeightMm,
    initialLayerHeightMm: filament.initialLayerHeightMm,
    variableLayerHeights: filament.variableLayerHeights,
    earlyLayerHeightMm: filament.earlyLayerHeightMm,
    backingLayerHeightMm: filament.backingLayerHeightMm,
    baseLayers: filament.baseLayers,
    bossExtraLayers:
      totalKeys > 0 && filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)
        ? geomForZip.bossExtraLayers
        : 0,
    whiteLayers: filament.whiteLayers,
    useGrayFilament: paletteUsesGray(filament),
    grayLayers: filament.grayLayers,
    profileName: filament.profileName,
  };

  for (const item of fileGroups) {
    const blob = await generateMultiMaterial3mfBlob([item.group], {
      ...metadata,
      title: item.group.name,
    });
    zip.file(item.filename, blob);
  }

  if (totalKeys > 0 && filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)) {
    if (layout.connectorStyle === 'slide-mixed') {
      const builtPlate = buildConnectorPlateGroup(1, totalKeys, layout, filament, connectorCounts);
      const tabsBlob = await generateMultiMaterial3mfBlob([builtPlate.group], {
        ...metadata,
        title: 'PanelForge Slide Rails & Hook Tabs',
        useGrayFilament: false,
      });
      zip.file('connector_tabs.3mf', tabsBlob);
    } else if (layout.connectorStyle === 'tab-hook') {
      const hookMesh = buildTabHookConnectorMesh();
      const wedgeMesh = buildTabHookWedgeMesh();
      const tabGroups: ExportObjectGroup[] = [];
      const cols = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(totalKeys))));
      for (let i = 0; i < totalKeys; i++) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        tabGroups.push({
          name: `connector_tab_hook_${i + 1}`,
          offsetX: col * 18,
          offsetY: row * 40,
          skipLayerRanges: true,
          parts: [
            { name: `hook_${i + 1}`, mesh: hookMesh, extruder: 1, colorHex: FILAMENT_COLORS.black },
            { name: `wedge_${i + 1}`, mesh: wedgeMesh, extruder: 1, colorHex: FILAMENT_COLORS.black },
          ],
        });
      }
      const tabsBlob = await generateMultiMaterial3mfBlob(tabGroups, {
        ...metadata,
        title: 'PanelForge Hooked Split Tabs',
        useGrayFilament: false,
      });
      zip.file('connector_tabs.3mf', tabsBlob);
    } else if (layout.connectorStyle === 'tab-dovetail') {
      const tabMesh = buildTabDovetailConnectorMesh();
      const tabGroups: ExportObjectGroup[] = [];
      const cols = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(totalKeys))));
      for (let i = 0; i < totalKeys; i++) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        tabGroups.push({
          name: `connector_tab_dovetail_${i + 1}`,
          offsetX: col * 15,
          offsetY: row * 38,
          skipLayerRanges: true,
          parts: [{ name: `dovetail_${i + 1}`, mesh: tabMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
        });
      }
      const tabsBlob = await generateMultiMaterial3mfBlob(tabGroups, {
        ...metadata,
        title: 'PanelForge Rigid Dovetail Tabs',
        useGrayFilament: false,
      });
      zip.file('connector_tabs.3mf', tabsBlob);
    } else {
      const keyMesh = buildConnectorKeyMesh(geomForZip.keyTotalHeightMm, layout.connectorClearanceMm, {
        pocketDepthMm: geomForZip.pocketDepthMm,
        drawMm: layout.connectorDrawMm ?? DEFAULT_CONNECTOR_DRAW_MM,
      });
      const keyGroups: ExportObjectGroup[] = [];
      const cols = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(totalKeys))));
      for (let i = 0; i < totalKeys; i++) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        keyGroups.push({
          name: `connector_key_${i + 1}`,
          offsetX: col * 18,
          offsetY: row * 27,
          skipLayerRanges: true,
          parts: [{ name: `key_${i + 1}`, mesh: keyMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
        });
      }
      const keysBlob = await generateMultiMaterial3mfBlob(keyGroups, {
        ...metadata,
        title: 'PanelForge Connector Keys',
        useGrayFilament: false,
      });
      zip.file('connector_keys.3mf', keysBlob);
    }
  }

  zip.file('PRINT_INSTRUCTIONS.txt', buildPrintInstructions(panels, layout, filament, totalKeys));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 } });
}

export function mergeMeshData(meshes: MeshData[]): MeshData {
  let totalV = 0;
  let totalT = 0;
  for (const m of meshes) {
    totalV += m.vertices.length;
    totalT += m.triangles.length;
  }
  const vertices = new Float32Array(totalV);
  const triangles = new Uint32Array(totalT);
  let vOff = 0;
  let tOff = 0;
  let idxOff = 0;
  for (const m of meshes) {
    vertices.set(m.vertices, vOff);
    for (let i = 0; i < m.triangles.length; i++) {
      triangles[tOff + i] = m.triangles[i] + idxOff;
    }
    vOff += m.vertices.length;
    tOff += m.triangles.length;
    idxOff += m.vertices.length / 3;
  }
  return { vertices, triangles };
}

export function meshToBinaryStl(mesh: MeshData): Uint8Array {
  const { vertices, triangles } = mesh;
  const triCount = Math.floor(triangles.length / 3);
  const buf = new ArrayBuffer(84 + triCount * 50);
  const view = new DataView(buf);
  view.setUint32(80, triCount, true);
  let offset = 84;
  for (let t = 0; t < triCount; t++) {
    const a = triangles[t * 3] * 3;
    const b = triangles[t * 3 + 1] * 3;
    const c = triangles[t * 3 + 2] * 3;
    const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2];
    const bx = vertices[b], by = vertices[b + 1], bz = vertices[b + 2];
    const cx = vertices[c], cy = vertices[c + 1], cz = vertices[c + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      nx /= len;
      ny /= len;
      nz /= len;
    }
    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);
    view.setFloat32(offset + 12, ax, true);
    view.setFloat32(offset + 16, ay, true);
    view.setFloat32(offset + 20, az, true);
    view.setFloat32(offset + 24, bx, true);
    view.setFloat32(offset + 28, by, true);
    view.setFloat32(offset + 32, bz, true);
    view.setFloat32(offset + 36, cx, true);
    view.setFloat32(offset + 40, cy, true);
    view.setFloat32(offset + 44, cz, true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }
  return new Uint8Array(buf);
}

const STROKE_FONT: Record<string, Array<[number, number, number, number]>> = {
  '-': [[0.1, 0.43, 0.9, 0.57]],
  '+': [
    [0.1, 0.43, 0.9, 0.57],
    [0.43, 0.15, 0.57, 0.85],
  ],
  '.': [[0.35, 0.0, 0.65, 0.2]],
  '0': [
    [0.1, 0.0, 0.9, 0.15],
    [0.1, 0.85, 0.9, 1.0],
    [0.05, 0.15, 0.25, 0.85],
    [0.75, 0.15, 0.95, 0.85],
  ],
  '1': [
    [0.42, 0.15, 0.62, 1.0],
    [0.2, 0.0, 0.85, 0.15],
  ],
  '2': [
    [0.08, 0.85, 0.92, 1.0],
    [0.72, 0.55, 0.92, 0.85],
    [0.08, 0.42, 0.92, 0.55],
    [0.08, 0.15, 0.28, 0.42],
    [0.08, 0.0, 0.92, 0.15],
  ],
  '5': [
    [0.08, 0.85, 0.92, 1.0],
    [0.08, 0.55, 0.28, 0.85],
    [0.08, 0.42, 0.92, 0.55],
    [0.72, 0.15, 0.92, 0.42],
    [0.08, 0.0, 0.92, 0.15],
  ],
  '3': [
    [0.08, 0.85, 0.92, 1.0],
    [0.72, 0.55, 0.92, 0.85],
    [0.2, 0.42, 0.92, 0.55],
    [0.72, 0.15, 0.92, 0.42],
    [0.08, 0.0, 0.92, 0.15],
  ],
  '4': [
    [0.08, 0.45, 0.28, 1.0],
    [0.72, 0.0, 0.92, 1.0],
    [0.08, 0.42, 0.92, 0.56],
  ],
  '6': [
    [0.08, 0.85, 0.92, 1.0],
    [0.08, 0.15, 0.28, 0.85],
    [0.08, 0.42, 0.92, 0.55],
    [0.72, 0.15, 0.92, 0.42],
    [0.08, 0.0, 0.92, 0.15],
  ],
  '7': [
    [0.08, 0.85, 0.92, 1.0],
    [0.72, 0.0, 0.92, 0.85],
  ],
  '8': [
    [0.08, 0.85, 0.92, 1.0],
    [0.08, 0.42, 0.92, 0.55],
    [0.08, 0.0, 0.92, 0.15],
    [0.08, 0.15, 0.28, 0.85],
    [0.72, 0.15, 0.92, 0.85],
  ],
  '9': [
    [0.08, 0.85, 0.92, 1.0],
    [0.08, 0.42, 0.92, 0.55],
    [0.08, 0.55, 0.28, 0.85],
    [0.72, 0.15, 0.92, 0.85],
    [0.08, 0.0, 0.92, 0.15],
  ],
  D: [
    [0.05, 0.0, 0.25, 1.0],
    [0.25, 0.85, 0.78, 1.0],
    [0.25, 0.0, 0.78, 0.15],
    [0.72, 0.15, 0.92, 0.85],
  ],
  T: [
    [0.05, 0.85, 0.95, 1.0],
    [0.4, 0.0, 0.6, 0.85],
  ],
  W: [
    [0.05, 0.0, 0.22, 1.0],
    [0.78, 0.0, 0.95, 1.0],
    [0.42, 0.0, 0.58, 0.55],
    [0.22, 0.0, 0.78, 0.15],
  ],
  A: [
    [0.05, 0.0, 0.25, 0.85],
    [0.75, 0.0, 0.95, 0.85],
    [0.05, 0.85, 0.95, 1.0],
    [0.25, 0.4, 0.75, 0.55],
  ],
  B: [
    [0.05, 0.0, 0.25, 1.0],
    [0.25, 0.85, 0.85, 1.0],
    [0.25, 0.45, 0.85, 0.58],
    [0.25, 0.0, 0.85, 0.15],
    [0.72, 0.58, 0.92, 0.85],
    [0.72, 0.15, 0.92, 0.45],
  ],
  H: [
    [0.05, 0.0, 0.25, 1.0],
    [0.75, 0.0, 0.95, 1.0],
    [0.25, 0.42, 0.75, 0.58],
  ],
  L: [
    [0.08, 0.15, 0.28, 1.0],
    [0.08, 0.0, 0.92, 0.15],
  ],
  M: [
    [0.05, 0.0, 0.22, 1.0],
    [0.78, 0.0, 0.95, 1.0],
    [0.22, 0.75, 0.42, 0.95],
    [0.58, 0.75, 0.78, 0.95],
    [0.42, 0.42, 0.58, 0.75],
  ],
  S: [
    [0.08, 0.85, 0.92, 1.0],
    [0.08, 0.55, 0.28, 0.85],
    [0.08, 0.42, 0.92, 0.55],
    [0.72, 0.15, 0.92, 0.42],
    [0.08, 0.0, 0.92, 0.15],
  ],
  I: [
    [0.15, 0.85, 0.85, 1.0],
    [0.4, 0.15, 0.6, 0.85],
    [0.15, 0.0, 0.85, 0.15],
  ],
  E: [
    [0.08, 0.0, 0.28, 1.0],
    [0.28, 0.85, 0.92, 1.0],
    [0.28, 0.42, 0.78, 0.56],
    [0.28, 0.0, 0.92, 0.15],
  ],
  V: [
    [0.06, 0.3, 0.26, 1.0],
    [0.74, 0.3, 0.94, 1.0],
    [0.24, 0.12, 0.42, 0.3],
    [0.58, 0.12, 0.76, 0.3],
    [0.4, 0.0, 0.6, 0.12],
  ],
  C: [
    [0.08, 0.15, 0.28, 0.85],
    [0.08, 0.85, 0.92, 1.0],
    [0.08, 0.0, 0.92, 0.15],
  ],
};

export function buildEmbossedTextMesh(
  text: string,
  originX: number,
  originY: number,
  zBase: number,
  heightMm: number,
  charHeightMm = 5.0,
  strokeMm = 0.9
): MeshData {
  const acc = new MeshAccumulator();
  const charW = charHeightMm * 0.62;
  const gapW = charHeightMm * 0.24;
  let cursorX = originX;
  const h = Math.max(0.1, heightMm);
  for (const ch of text) {
    if (ch === ' ') {
      cursorX += charW * 0.55;
      continue;
    }
    const boxes = STROKE_FONT[ch];
    if (boxes) {
      for (const [ux0, uy0, ux1, uy1] of boxes) {
        const bx0 = cursorX + ux0 * charW;
        const bx1 = cursorX + ux1 * charW;
        const by0 = originY + uy0 * charHeightMm;
        const by1 = originY + uy1 * charHeightMm;
        const minW = Math.min(strokeMm, charW * 0.25);
        const effX1 = Math.max(bx1, bx0 + minW);
        const effY1 = Math.max(by1, by0 + minW * 0.7);
        acc.emitBox(bx0, by0, zBase, effX1, effY1, zBase + h);
      }
    }
    cursorX += charW + gapW;
  }
  return acc.toMeshData();
}

function makeCouponProcessedPanel(
  widthMm: number,
  heightMm: number,
  filament: FilamentConfig
): ProcessedPanel {
  const cols = 13;
  const rows = 9;
  const layerGrid = new Uint8Array(cols * rows);
  const floatLayerGrid = new Float32Array(cols * rows);
  const schedule = getLayerHeightSchedule(filament);
  const emptyImg = {
    width: cols,
    height: rows,
    data: new Uint8ClampedArray(cols * rows * 4),
  } as ImageData;
  return {
    id: 1,
    widthMm,
    heightMm,
    yOffsetMm: 0,
    cols,
    rows,
    layerGrid,
    floatLayerGrid,
    simulatedData: emptyImg,
    sourceData: emptyImg,
    layerMapData: emptyImg,
    maxZMm: schedule.totalZMm,
    baseZMm: schedule.backingZMm,
    triangleCount: 0,
  };
}

function measureEmbossedTextWidth(text: string, charHeightMm: number): number {
  const charW = charHeightMm * 0.62;
  const gapW = charHeightMm * 0.24;
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === ' ') {
      width += charW * 0.55;
    } else {
      width += charW + gapW;
    }
  }
  return text.length > 0 && text[text.length - 1] !== ' ' ? Math.max(0, width - gapW) : width;
}

export function buildConnectorCouponVariantMeshes(
  variant: CouponVariantSpec,
  layout: LayoutConfig,
  filament: FilamentConfig
): {
  variant: CouponVariantSpec;
  sideAParts: MultiMaterialPart[];
  sideBParts: MultiMaterialPart[];
  keyMesh: MeshData;
  sideWidthMm: number;
  sideHeightMm: number;
  pocketDepthMm: number;
  totalZMm: number;
  slabTopZMm: number;
  bossExtraHeightMm: number;
  minBlackFloorMm: number;
  keyTotalHeightMm: number;
} {
  const sideW = 60;
  const sideH = 36;
  const panelHeightTotal = sideH * 2;
  const couponFilament: FilamentConfig = {
    ...filament,
    orientation: 'face-down',
    useGrayFilament: false,
    curveSmoothing: 0,
  };
  const geom = resolveConnectorGeometry(couponFilament, {
    connectorPocketDepthMm: layout.connectorPocketDepthMm,
    connectorProudMm: layout.connectorProudMm,
    isThreeColor: false,
  });
  const drawMm = layout.connectorDrawMm ?? DEFAULT_CONNECTOR_DRAW_MM;
  const efMm = layout.connectorElephantFootMm ?? DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM;
  const enableShiplap = layout.seamShiplap ?? true;
  const fixture = makeCouponProcessedPanel(sideW, panelHeightTotal, couponFilament);

  const builtA = buildPanelMultiMaterialParts(fixture, couponFilament, {
    segCol: 0,
    segRow: 0,
    segCols: 1,
    segRows: 2,
    connectorStyle: 'back-keys',
    connectorClearanceMm: layout.connectorClearanceMm,
    connectorDrawMm: drawMm,
    connectorPocketDepthMm: geom.pocketDepthMm,
    connectorProudMm: geom.proudMm,
    connectorElephantFootMm: efMm,
    connectorPocketToleranceOffsetMm: -variant.toleranceErrorMm,
    seamShiplap: enableShiplap,
    edgeNotches: { side: 'top', count: variant.notchCount },
  });

  const builtB = buildPanelMultiMaterialParts(fixture, couponFilament, {
    segCol: 0,
    segRow: 1,
    segCols: 1,
    segRows: 2,
    connectorStyle: 'back-keys',
    connectorClearanceMm: layout.connectorClearanceMm,
    connectorDrawMm: drawMm,
    connectorPocketDepthMm: geom.pocketDepthMm,
    connectorProudMm: geom.proudMm,
    connectorElephantFootMm: efMm,
    connectorPocketToleranceOffsetMm: -variant.toleranceErrorMm,
    seamShiplap: enableShiplap,
    edgeNotches: { side: 'bot', count: variant.notchCount },
  });

  const labelHeightMm = 0.4;
  const charHeightMm = 4.6;
  const labelTextA = `${variant.label} A`;
  const labelTextB = `${variant.label} B`;
  const originXA = Math.max(4, (sideW - measureEmbossedTextWidth(labelTextA, charHeightMm)) * 0.5);
  const originXB = Math.max(4, (sideW - measureEmbossedTextWidth(labelTextB, charHeightMm)) * 0.5);
  const textMeshA = buildEmbossedTextMesh(labelTextA, originXA, 22, geom.slabTopZMm, labelHeightMm, charHeightMm, 0.85);
  const textMeshB = buildEmbossedTextMesh(labelTextB, originXB, 9, geom.slabTopZMm, labelHeightMm, charHeightMm, 0.85);

  const attachLabel = (parts: MultiMaterialPart[], labelMesh: MeshData): MultiMaterialPart[] => {
    const meshes = parts.map((p) => p.mesh);
    meshes.push(labelMesh);
    return [{ name: 'Black', mesh: mergeMeshData(meshes), extruder: 1, colorHex: FILAMENT_COLORS.black }];
  };

  const keyMesh = buildConnectorKeyMesh(geom.keyTotalHeightMm, layout.connectorClearanceMm, {
    pocketDepthMm: geom.pocketDepthMm,
    drawMm,
    barbDepthMm: variant.barbDepthMm,
    armThicknessMm: variant.armThicknessMm,
  });

  return {
    variant,
    sideAParts: attachLabel(builtA.parts, textMeshA),
    sideBParts: attachLabel(builtB.parts, textMeshB),
    keyMesh,
    sideWidthMm: sideW,
    sideHeightMm: sideH,
    pocketDepthMm: geom.pocketDepthMm,
    totalZMm: geom.bossTopZMm,
    slabTopZMm: geom.slabTopZMm,
    bossExtraHeightMm: geom.bossExtraHeightMm,
    minBlackFloorMm: geom.minBlackFloorMm,
    keyTotalHeightMm: geom.keyTotalHeightMm,
  };
}

export function buildTabCouponVariantMeshes(
  variant: TabCouponVariantSpec,
  layout: LayoutConfig,
  filament: FilamentConfig
): {
  variant: TabCouponVariantSpec;
  sideAParts: MultiMaterialPart[];
  sideBParts: MultiMaterialPart[];
  connectorMesh: MeshData;
  wedgeMesh: MeshData | null;
  sideWidthMm: number;
  sideHeightMm: number;
  slotDepthMm: number;
  totalZMm: number;
  slabTopZMm: number;
  bossExtraHeightMm: number;
  minBlackFloorMm: number;
} {
  const sideW = 60;
  const sideH = 37;
  const panelHeightTotal = sideH * 2;
  const couponFilament: FilamentConfig = {
    ...filament,
    orientation: 'face-down',
    useGrayFilament: false,
    curveSmoothing: 0,
  };
  const geom = resolveConnectorGeometry(couponFilament, {
    connectorStyle: variant.style,
    isThreeColor: false,
  });
  const efMm = layout.connectorElephantFootMm ?? DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM;
  const enableShiplap = layout.seamShiplap ?? true;
  const fixture = makeCouponProcessedPanel(sideW, panelHeightTotal, couponFilament);

  const builtA = buildPanelMultiMaterialParts(fixture, couponFilament, {
    segCol: 0,
    segRow: 0,
    segCols: 1,
    segRows: 2,
    connectorStyle: variant.style,
    connectorClearanceMm: layout.connectorClearanceMm,
    tabSlotWallClearanceMm: variant.slotWallClearanceMm,
    connectorElephantFootMm: efMm,
    seamShiplap: enableShiplap,
    edgeNotches: { side: 'top', count: variant.notchCount },
  });

  const builtB = buildPanelMultiMaterialParts(fixture, couponFilament, {
    segCol: 0,
    segRow: 1,
    segCols: 1,
    segRows: 2,
    connectorStyle: variant.style,
    connectorClearanceMm: layout.connectorClearanceMm,
    tabSlotWallClearanceMm: variant.slotWallClearanceMm,
    connectorElephantFootMm: efMm,
    seamShiplap: enableShiplap,
    edgeNotches: { side: 'bot', count: variant.notchCount },
  });

  const labelHeightMm = 0.4;
  const charHeightMm = 4.2;
  const labelTextA = `${variant.label} A`;
  const labelTextB = `${variant.label} B`;
  const originXA = Math.max(4, (sideW - measureEmbossedTextWidth(labelTextA, charHeightMm)) * 0.5);
  const originXB = Math.max(4, (sideW - measureEmbossedTextWidth(labelTextB, charHeightMm)) * 0.5);
  const textMeshA = buildEmbossedTextMesh(labelTextA, originXA, 26.0, geom.slabTopZMm, labelHeightMm, charHeightMm, 0.8);
  const textMeshB = buildEmbossedTextMesh(labelTextB, originXB, 6.5, geom.slabTopZMm, labelHeightMm, charHeightMm, 0.8);

  const attachLabel = (parts: MultiMaterialPart[], labelMesh: MeshData): MultiMaterialPart[] => {
    const meshes = parts.map((p) => p.mesh);
    meshes.push(labelMesh);
    return [{ name: 'Black', mesh: mergeMeshData(meshes), extruder: 1, colorHex: FILAMENT_COLORS.black }];
  };

  const connectorMesh =
    variant.style === 'tab-hook' ? buildTabHookConnectorMesh() : buildTabDovetailConnectorMesh();
  const wedgeMesh = variant.style === 'tab-hook' ? buildTabHookWedgeMesh() : null;

  return {
    variant,
    sideAParts: attachLabel(builtA.parts, textMeshA),
    sideBParts: attachLabel(builtB.parts, textMeshB),
    connectorMesh,
    wedgeMesh,
    sideWidthMm: sideW,
    sideHeightMm: sideH,
    slotDepthMm: geom.pocketDepthMm,
    totalZMm: geom.bossTopZMm,
    slabTopZMm: geom.slabTopZMm,
    bossExtraHeightMm: geom.bossExtraHeightMm,
    minBlackFloorMm: geom.minBlackFloorMm,
  };
}

export async function buildTabConnectorTestCoupon3mf(
  layout: LayoutConfig,
  filament: FilamentConfig
): Promise<{
  blob: Blob;
  filename: string;
  plateCount: number;
  variants: readonly TabCouponVariantSpec[];
  objectNames: string[];
}> {
  const plateW = layout.plateWidthMm || 256;
  const plateH = layout.plateHeightMm || 256;
  const singlePlate = plateW >= 220 && plateH >= 220;
  const groups: ExportObjectGroup[] = [];
  const objectNames: string[] = [];
  const couponGeom = resolveConnectorGeometry(
    { ...filament, orientation: 'face-down', useGrayFilament: false },
    { connectorStyle: 'tab-hook', isThreeColor: false }
  );

  for (let i = 0; i < TAB_COUPON_VARIANTS.length; i++) {
    const variant = TAB_COUPON_VARIANTS[i];
    const built = buildTabCouponVariantMeshes(variant, layout, filament);
    const plateIndex = singlePlate ? 1 : i < 3 ? 1 : 2;
    const rowInPlate = singlePlate ? i : i < 3 ? i : i - 3;
    const rowsOnThisPlate = singlePlate ? TAB_COUPON_VARIANTS.length : 3;
    const rowPitch = 39.2;
    const totalGridH = (rowsOnThisPlate - 1) * rowPitch + built.sideHeightMm;
    const rowY = -totalGridH * 0.5 + rowInPlate * rowPitch;

    const sideAX = singlePlate ? -114 : -92;
    const sideBX = singlePlate ? -49 : -28;
    const c1X = singlePlate ? 30 : 50;
    const c2X = singlePlate ? 50 : 70;
    const w1X = singlePlate ? 68 : 88;
    const w2X = singlePlate ? 80 : 100;

    const nameA = `coupon_${variant.id}_A`;
    const nameB = `coupon_${variant.id}_B`;
    const nameC1 = `coupon_${variant.id}_tab1`;
    const nameC2 = `coupon_${variant.id}_tab2`;
    objectNames.push(nameA, nameB, nameC1, nameC2);

    groups.push({
      name: nameA,
      plateIndex,
      plateName: singlePlate ? 'Tab_Connector_Coupon' : `Tab_Coupon_Plate_${plateIndex}`,
      widthMm: 0,
      heightMm: 0,
      offsetX: sideAX,
      offsetY: rowY,
      parts: built.sideAParts,
    });
    groups.push({
      name: nameB,
      plateIndex,
      plateName: singlePlate ? 'Tab_Connector_Coupon' : `Tab_Coupon_Plate_${plateIndex}`,
      widthMm: 0,
      heightMm: 0,
      offsetX: sideBX,
      offsetY: rowY,
      parts: built.sideBParts,
    });
    groups.push({
      name: nameC1,
      plateIndex,
      plateName: singlePlate ? 'Tab_Connector_Coupon' : `Tab_Coupon_Plate_${plateIndex}`,
      widthMm: 0,
      heightMm: 0,
      offsetX: c1X,
      offsetY: rowY + built.sideHeightMm * 0.5,
      skipLayerRanges: true,
      parts: [{ name: nameC1, mesh: built.connectorMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
    groups.push({
      name: nameC2,
      plateIndex,
      plateName: singlePlate ? 'Tab_Connector_Coupon' : `Tab_Coupon_Plate_${plateIndex}`,
      widthMm: 0,
      heightMm: 0,
      offsetX: c2X,
      offsetY: rowY + built.sideHeightMm * 0.5,
      skipLayerRanges: true,
      parts: [{ name: nameC2, mesh: built.connectorMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
    if (built.wedgeMesh) {
      const nameW1 = `coupon_${variant.id}_wedge1`;
      const nameW2 = `coupon_${variant.id}_wedge2`;
      objectNames.push(nameW1, nameW2);
      groups.push({
        name: nameW1,
        plateIndex,
        plateName: singlePlate ? 'Tab_Connector_Coupon' : `Tab_Coupon_Plate_${plateIndex}`,
        widthMm: 0,
        heightMm: 0,
        offsetX: w1X,
        offsetY: rowY + built.sideHeightMm * 0.5,
        skipLayerRanges: true,
        parts: [{ name: nameW1, mesh: built.wedgeMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
      });
      groups.push({
        name: nameW2,
        plateIndex,
        plateName: singlePlate ? 'Tab_Connector_Coupon' : `Tab_Coupon_Plate_${plateIndex}`,
        widthMm: 0,
        heightMm: 0,
        offsetX: w2X,
        offsetY: rowY + built.sideHeightMm * 0.5,
        skipLayerRanges: true,
        parts: [{ name: nameW2, mesh: built.wedgeMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
      });
    }
  }

  const plateCount = singlePlate ? 1 : 2;
  const blob = await generateMultiMaterial3mfBlob(
    groups,
    {
      title: 'PanelForge Tab Connector Test Coupon (Hook + Dovetail, 0.10/0.18/0.25)',
      orientation: 'face-down',
      layerHeightMm: filament.layerHeightMm,
      initialLayerHeightMm: filament.initialLayerHeightMm,
      variableLayerHeights: filament.variableLayerHeights,
      earlyLayerHeightMm: filament.earlyLayerHeightMm,
      backingLayerHeightMm: filament.backingLayerHeightMm,
      baseLayers: filament.baseLayers,
      bossExtraLayers: couponGeom.bossExtraLayers,
      whiteLayers: filament.whiteLayers,
      useGrayFilament: false,
      grayLayers: 0,
      singleColor: true,
      profileName: filament.profileName,
    },
    { plateWidthMm: plateW, plateHeightMm: plateH }
  );

  return {
    blob,
    filename: 'panelforge_tab_connector_test_coupon.3mf',
    plateCount,
    variants: TAB_COUPON_VARIANTS,
    objectNames,
  };
}

export function buildSlideCouponVariantMeshes(
  variant: SlideCouponVariantSpec,
  layout: LayoutConfig,
  filament: FilamentConfig
): {
  variant: SlideCouponVariantSpec;
  sideAParts: MultiMaterialPart[];
  sideBParts: MultiMaterialPart[];
  sideCParts: MultiMaterialPart[];
  railMesh: MeshData;
  retainerMesh: MeshData;
  hookMesh: MeshData;
  wedgeMesh: MeshData;
  sideAWidthMm: number;
  sideBWidthMm: number;
  sideHeightMm: number;
  sideCHeightMm: number;
  tabSlotXMm: number;
  slideSlotDepthMm: number;
  tabSlotDepthMm: number;
  totalZMm: number;
  slabTopZMm: number;
  bossExtraHeightMm: number;
  minBlackFloorMm: number;
} {
  const sideAW = 40;
  const sideBW = 34;
  const sideH = 56;
  const sideCH = 34;
  const tabSlotX = 14;
  const couponFilament: FilamentConfig = {
    ...filament,
    orientation: 'face-down',
    useGrayFilament: false,
    curveSmoothing: 0,
  };
  const geom = resolveConnectorGeometry(couponFilament, {
    connectorStyle: 'slide-mixed',
    isThreeColor: false,
  });
  const efMm = layout.connectorElephantFootMm ?? DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM;
  const enableShiplap = layout.seamShiplap ?? true;
  const fixtureA = makeCouponProcessedPanel(sideAW * 2, sideH * 2, couponFilament);
  const fixtureB = makeCouponProcessedPanel(sideBW * 2, sideH, couponFilament);
  const fixtureC = makeCouponProcessedPanel(sideAW, sideCH * 2, couponFilament);

  const builtA = buildPanelMultiMaterialParts(fixtureA, couponFilament, {
    segCol: 0,
    segRow: 0,
    segCols: 2,
    segRows: 2,
    connectorStyle: 'slide-mixed',
    slideSeamOrientation: 'vertical',
    connectorClearanceMm: layout.connectorClearanceMm,
    tabSlotWallClearanceMm: variant.slotWallClearanceMm,
    overrideTabSlotPositions: [tabSlotX],
    connectorElephantFootMm: efMm,
    seamShiplap: enableShiplap,
    edgeNotches: { side: 'top', count: variant.notchCount },
  });

  const builtB = buildPanelMultiMaterialParts(fixtureB, couponFilament, {
    segCol: 1,
    segRow: 0,
    segCols: 2,
    segRows: 1,
    connectorStyle: 'slide-mixed',
    slideSeamOrientation: 'vertical',
    connectorClearanceMm: layout.connectorClearanceMm,
    tabSlotWallClearanceMm: variant.slotWallClearanceMm,
    connectorElephantFootMm: efMm,
    seamShiplap: enableShiplap,
    edgeNotches: { side: 'top', count: variant.notchCount },
  });

  const builtC = buildPanelMultiMaterialParts(fixtureC, couponFilament, {
    segCol: 0,
    segRow: 1,
    segCols: 1,
    segRows: 2,
    connectorStyle: 'slide-mixed',
    slideSeamOrientation: 'vertical',
    connectorClearanceMm: layout.connectorClearanceMm,
    tabSlotWallClearanceMm: variant.slotWallClearanceMm,
    overrideTabSlotPositions: [tabSlotX],
    connectorElephantFootMm: efMm,
    seamShiplap: enableShiplap,
    edgeNotches: { side: 'bot', count: variant.notchCount },
  });

  const labelHeightMm = 0.4;
  const charHeightMm = 3.6;
  const textMeshA = buildEmbossedTextMesh(`${variant.label} A`, 7, 36, geom.slabTopZMm, labelHeightMm, charHeightMm, 0.72);
  const textMeshB = buildEmbossedTextMesh(`${variant.label} B`, 13, 26, geom.slabTopZMm, labelHeightMm, charHeightMm, 0.72);
  const textMeshC = buildEmbossedTextMesh(`${variant.label} C`, 11, 5, geom.slabTopZMm, labelHeightMm, charHeightMm, 0.72);

  const attachLabel = (parts: MultiMaterialPart[], labelMesh: MeshData): MultiMaterialPart[] => {
    const meshes = parts.map((p) => p.mesh);
    meshes.push(labelMesh);
    return [{ name: 'Black', mesh: mergeMeshData(meshes), extruder: 1, colorHex: FILAMENT_COLORS.black }];
  };

  return {
    variant,
    sideAParts: attachLabel(builtA.parts, textMeshA),
    sideBParts: attachLabel(builtB.parts, textMeshB),
    sideCParts: attachLabel(builtC.parts, textMeshC),
    railMesh: buildSlideRailMesh(),
    retainerMesh: buildSlideRetainerMesh(),
    hookMesh: buildTabHookConnectorMesh(),
    wedgeMesh: buildTabHookWedgeMesh(),
    sideAWidthMm: sideAW,
    sideBWidthMm: sideBW,
    sideHeightMm: sideH,
    sideCHeightMm: sideCH,
    tabSlotXMm: tabSlotX,
    slideSlotDepthMm: geom.pocketDepthMm,
    tabSlotDepthMm: TAB_SLOT_DEPTH_MM,
    totalZMm: geom.bossTopZMm,
    slabTopZMm: geom.slabTopZMm,
    bossExtraHeightMm: geom.bossExtraHeightMm,
    minBlackFloorMm: geom.minBlackFloorMm,
  };
}

export async function buildSlideConnectorTestCoupon3mf(
  layout: LayoutConfig,
  filament: FilamentConfig
): Promise<{
  blob: Blob;
  filename: string;
  plateCount: number;
  variants: readonly SlideCouponVariantSpec[];
  objectNames: string[];
}> {
  const plateW = layout.plateWidthMm || 256;
  const plateH = layout.plateHeightMm || 256;
  const singlePlate = plateW >= 240 && plateH >= 240;
  const groups: ExportObjectGroup[] = [];
  const objectNames: string[] = [];
  const couponGeom = resolveConnectorGeometry(
    { ...filament, orientation: 'face-down', useGrayFilament: false },
    { connectorStyle: 'slide-mixed', isThreeColor: false }
  );

  for (let i = 0; i < SLIDE_COUPON_VARIANTS.length; i++) {
    const variant = SLIDE_COUPON_VARIANTS[i];
    const built = buildSlideCouponVariantMeshes(variant, layout, filament);
    const plateIndex = singlePlate ? 1 : i + 1;
    const colLeft = singlePlate ? (i - 1) * 84 - 39 : -39;
    const yA = 16;
    const yC = -22;
    const midY = -50;

    const nameA = `coupon_${variant.id}_A`;
    const nameB = `coupon_${variant.id}_B`;
    const nameC = `coupon_${variant.id}_C`;
    const nameR = `coupon_${variant.id}_rail`;
    const nameRet = `coupon_${variant.id}_retainer`;
    const nameH = `coupon_${variant.id}_hook`;
    const nameW = `coupon_${variant.id}_wedge`;
    objectNames.push(nameA, nameB, nameC, nameR, nameRet, nameH, nameW);

    const plateName = singlePlate ? 'Slide_Connector_Coupon' : `Slide_Coupon_${variant.id}`;
    groups.push({
      name: nameA,
      plateIndex,
      plateName,
      widthMm: 0,
      heightMm: 0,
      offsetX: colLeft,
      offsetY: yA,
      parts: built.sideAParts,
    });
    groups.push({
      name: nameB,
      plateIndex,
      plateName,
      widthMm: 0,
      heightMm: 0,
      offsetX: colLeft + 44,
      offsetY: yA,
      parts: built.sideBParts,
    });
    groups.push({
      name: nameC,
      plateIndex,
      plateName,
      widthMm: 0,
      heightMm: 0,
      offsetX: colLeft,
      offsetY: yC,
      parts: built.sideCParts,
    });
    groups.push({
      name: nameR,
      plateIndex,
      plateName,
      widthMm: 0,
      heightMm: 0,
      offsetX: colLeft + 10,
      offsetY: midY,
      skipLayerRanges: true,
      parts: [{ name: nameR, mesh: built.railMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
    groups.push({
      name: nameRet,
      plateIndex,
      plateName,
      widthMm: 0,
      heightMm: 0,
      offsetX: colLeft + 32,
      offsetY: midY,
      skipLayerRanges: true,
      parts: [{ name: nameRet, mesh: built.retainerMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
    groups.push({
      name: nameH,
      plateIndex,
      plateName,
      widthMm: 0,
      heightMm: 0,
      offsetX: colLeft + 52,
      offsetY: midY,
      skipLayerRanges: true,
      parts: [{ name: nameH, mesh: built.hookMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
    groups.push({
      name: nameW,
      plateIndex,
      plateName,
      widthMm: 0,
      heightMm: 0,
      offsetX: colLeft + 65,
      offsetY: midY,
      skipLayerRanges: true,
      parts: [{ name: nameW, mesh: built.wedgeMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
  }

  const plateCount = singlePlate ? 1 : SLIDE_COUPON_VARIANTS.length;
  const blob = await generateMultiMaterial3mfBlob(
    groups,
    {
      title: 'PanelForge Slide + Hook Connector Test Coupon (0.10/0.18/0.25)',
      orientation: 'face-down',
      layerHeightMm: filament.layerHeightMm,
      initialLayerHeightMm: filament.initialLayerHeightMm,
      variableLayerHeights: filament.variableLayerHeights,
      earlyLayerHeightMm: filament.earlyLayerHeightMm,
      backingLayerHeightMm: filament.backingLayerHeightMm,
      baseLayers: filament.baseLayers,
      bossExtraLayers: couponGeom.bossExtraLayers,
      whiteLayers: filament.whiteLayers,
      useGrayFilament: false,
      grayLayers: 0,
      singleColor: true,
      profileName: filament.profileName,
    },
    { plateWidthMm: plateW, plateHeightMm: plateH }
  );

  return {
    blob,
    filename: 'panelforge_slide_connector_test_coupon.3mf',
    plateCount,
    variants: SLIDE_COUPON_VARIANTS,
    objectNames,
  };
}

export async function buildConnectorTestCoupon3mf(
  layout: LayoutConfig,
  filament: FilamentConfig
): Promise<{
  blob: Blob;
  filename: string;
  plateCount: number;
  variants: readonly CouponVariantSpec[];
  tabVariants?: readonly TabCouponVariantSpec[];
  slideVariants?: readonly SlideCouponVariantSpec[];
  objectNames: string[];
}> {
  if (isSlideMixedStyle(layout.connectorStyle)) {
    const slideRes = await buildSlideConnectorTestCoupon3mf(layout, filament);
    return {
      blob: slideRes.blob,
      filename: slideRes.filename,
      plateCount: slideRes.plateCount,
      variants: [],
      slideVariants: slideRes.variants,
      objectNames: slideRes.objectNames,
    };
  }
  if (isTabConnectorStyle(layout.connectorStyle)) {
    const tabRes = await buildTabConnectorTestCoupon3mf(layout, filament);
    return {
      blob: tabRes.blob,
      filename: tabRes.filename,
      plateCount: tabRes.plateCount,
      variants: [],
      tabVariants: tabRes.variants,
      objectNames: tabRes.objectNames,
    };
  }
  const plateW = layout.plateWidthMm || 256;
  const plateH = layout.plateHeightMm || 256;
  const singlePlate = plateW >= 220 && plateH >= 220;
  const groups: ExportObjectGroup[] = [];
  const objectNames: string[] = [];
  const couponGeom = resolveConnectorGeometry(
    { ...filament, orientation: 'face-down', useGrayFilament: false },
    {
      connectorPocketDepthMm: layout.connectorPocketDepthMm,
      connectorProudMm: layout.connectorProudMm,
      isThreeColor: false,
    }
  );

  for (let i = 0; i < COUPON_VARIANTS.length; i++) {
    const variant = COUPON_VARIANTS[i];
    const built = buildConnectorCouponVariantMeshes(variant, layout, filament);
    const plateIndex = singlePlate ? 1 : i < 3 ? 1 : 2;
    const rowInPlate = singlePlate ? i : i < 3 ? i : i - 3;
    const rowsOnThisPlate = singlePlate ? COUPON_VARIANTS.length : 3;
    const rowPitch = 38.5;
    const totalGridH = (rowsOnThisPlate - 1) * rowPitch + built.sideHeightMm;
    const rowY = -totalGridH * 0.5 + rowInPlate * rowPitch;

    const sideAX = singlePlate ? -88 : -72;
    const sideBX = singlePlate ? -22 : -6;
    const key1X = singlePlate ? 55 : 58;
    const key2X = singlePlate ? 73 : 76;

    const nameA = `coupon_${variant.id}_A`;
    const nameB = `coupon_${variant.id}_B`;
    const nameK1 = `coupon_${variant.id}_key1`;
    const nameK2 = `coupon_${variant.id}_key2`;
    objectNames.push(nameA, nameB, nameK1, nameK2);

    groups.push({
      name: nameA,
      plateIndex,
      plateName: singlePlate ? 'Connector_Test_Coupon' : `Coupon_Plate_${plateIndex}`,
      widthMm: 0,
      heightMm: 0,
      offsetX: sideAX,
      offsetY: rowY,
      parts: built.sideAParts,
    });
    groups.push({
      name: nameB,
      plateIndex,
      plateName: singlePlate ? 'Connector_Test_Coupon' : `Coupon_Plate_${plateIndex}`,
      widthMm: 0,
      heightMm: 0,
      offsetX: sideBX,
      offsetY: rowY,
      parts: built.sideBParts,
    });
    groups.push({
      name: nameK1,
      plateIndex,
      plateName: singlePlate ? 'Connector_Test_Coupon' : `Coupon_Plate_${plateIndex}`,
      widthMm: 0,
      heightMm: 0,
      offsetX: key1X,
      offsetY: rowY + built.sideHeightMm * 0.5,
      skipLayerRanges: true,
      parts: [{ name: nameK1, mesh: built.keyMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
    groups.push({
      name: nameK2,
      plateIndex,
      plateName: singlePlate ? 'Connector_Test_Coupon' : `Coupon_Plate_${plateIndex}`,
      widthMm: 0,
      heightMm: 0,
      offsetX: key2X,
      offsetY: rowY + built.sideHeightMm * 0.5,
      skipLayerRanges: true,
      parts: [{ name: nameK2, mesh: built.keyMesh, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
  }

  const plateCount = singlePlate ? 1 : 2;
  const blob = await generateMultiMaterial3mfBlob(
    groups,
    {
      title: 'PanelForge Snap-Latch Test Coupon (0 & +0.05 mm, L/M/H)',
      orientation: 'face-down',
      layerHeightMm: filament.layerHeightMm,
      initialLayerHeightMm: filament.initialLayerHeightMm,
      variableLayerHeights: filament.variableLayerHeights,
      earlyLayerHeightMm: filament.earlyLayerHeightMm,
      backingLayerHeightMm: filament.backingLayerHeightMm,
      baseLayers: filament.baseLayers,
      bossExtraLayers: couponGeom.bossExtraLayers,
      whiteLayers: filament.whiteLayers,
      useGrayFilament: false,
      grayLayers: 0,
      singleColor: true,
      profileName: filament.profileName,
    },
    { plateWidthMm: plateW, plateHeightMm: plateH }
  );

  return {
    blob,
    filename: 'panelforge_connector_test_coupon.3mf',
    plateCount,
    variants: COUPON_VARIANTS,
    objectNames,
  };
}
