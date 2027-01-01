import * as THREE from 'three';
import type { FilamentConfig, LayoutConfig, ProcessedPanel } from '../types';
import { getTotalDetailLayers } from './calibration';
import {
  computeContentAwareSeamCuts,
  computePanelSections,
  getPocketPositionsAlongSeam,
  isConnectorEnabled,
  type ContentAwareSeamPlan,
  type PanelSectionPlan,
} from './panelPlanning';

export interface PreviewSeamLine {
  axis: 'horizontal' | 'vertical';
  seamIndex: number;
  /** Seam position in mm from the top (horizontal) or print-space left (vertical) edge. */
  backPosMm: number;
  /** Seam position in mm in front-view coordinates (X mirrored for face-down vertical seams). */
  frontPosMm: number;
  /** World Z (horizontal) or world X (vertical) coordinate in back view. */
  backWorldCoord: number;
  /** World Z (horizontal) or world X (vertical) coordinate in front view. */
  frontWorldCoord: number;
  /** Shift from nominal uniform cut in mm. */
  shiftMm: number;
}

export interface PreviewConnectorPocket {
  axis: 'horizontal' | 'vertical';
  /** World X center in back-view coordinates. */
  x: number;
  /** World Z center in back-view coordinates. */
  z: number;
  /** Pocket box width along world X (mm). */
  sizeX: number;
  /** Pocket box length along world Z (mm). */
  sizeZ: number;
}

export interface PreviewSeamGeometry {
  plan: PanelSectionPlan;
  seamCuts: ContentAwareSeamPlan;
  seams: PreviewSeamLine[];
  pockets: PreviewConnectorPocket[];
}

export const PREVIEW_POCKET_WIDTH_MM = 8.4;
export const PREVIEW_POCKET_LENGTH_MM = 18;

/**
 * Compute 2D seam lines and back-face connector pocket positions for Preview3D,
 * using the same content-aware seam options as 3MF export in App.tsx.
 */
export function computePreviewSeamGeometry(
  panel: Pick<ProcessedPanel, 'cols' | 'rows' | 'widthMm' | 'heightMm' | 'layerGrid' | 'floatLayerGrid'>,
  filament: FilamentConfig,
  layout: Pick<
    LayoutConfig,
    | 'plateWidthMm'
    | 'plateHeightMm'
    | 'sectionsPerPanel'
    | 'connectorStyle'
    | 'seamContentAware'
    | 'seamSearchWindowMm'
  >
): PreviewSeamGeometry {
  const plan = computePanelSections(
    panel.heightMm,
    layout.plateWidthMm,
    layout.plateHeightMm,
    panel.widthMm,
    layout.sectionsPerPanel
  );

  const totalCellsX = Math.max(1, panel.cols - 1);
  const totalCellsY = Math.max(1, panel.rows - 1);

  if (plan.sectionCount <= 1) {
    return {
      plan,
      seamCuts: {
        rowCuts: [0, totalCellsY],
        colCuts: [0, totalCellsX],
        seams: [],
        avgNominalLuminance: 0,
        avgChosenLuminance: 0,
        avgDarknessImprovementPct: 0,
      },
      seams: [],
      pockets: [],
    };
  }

  const seamCuts = computeContentAwareSeamCuts(panel, plan, {
    enabled: layout.seamContentAware ?? true,
    searchWindowMm: layout.seamSearchWindowMm ?? 10,
    maxStep: getTotalDetailLayers(filament),
    orientation: filament.orientation,
    plateWidthMm: layout.plateWidthMm,
    plateHeightMm: layout.plateHeightMm,
  });

  const isFaceDown = filament.orientation === 'face-down';

  const seams: PreviewSeamLine[] = seamCuts.seams.map((seam) => {
    if (seam.axis === 'horizontal') {
      const backPosMm = seam.chosenPosMm;
      const frontPosMm = seam.chosenPosMm;
      const worldZ = -panel.heightMm / 2 + backPosMm;
      return {
        axis: 'horizontal',
        seamIndex: seam.seamIndex,
        backPosMm,
        frontPosMm,
        backWorldCoord: worldZ,
        frontWorldCoord: worldZ,
        shiftMm: seam.shiftMm,
      };
    }

    const backPosMm = seam.chosenPosMm;
    const frontPosMm = isFaceDown ? panel.widthMm - seam.chosenPosMm : seam.chosenPosMm;
    return {
      axis: 'vertical',
      seamIndex: seam.seamIndex,
      backPosMm,
      frontPosMm,
      backWorldCoord: -panel.widthMm / 2 + backPosMm,
      frontWorldCoord: -panel.widthMm / 2 + frontPosMm,
      shiftMm: seam.shiftMm,
    };
  });

  const pockets: PreviewConnectorPocket[] = [];
  if (isConnectorEnabled(layout.connectorStyle)) {
    const rowPositionsMm = seamCuts.rowCuts.map((cell) => (cell / totalCellsY) * panel.heightMm);
    const colPositionsMm = seamCuts.colCuts.map((cell) => (cell / totalCellsX) * panel.widthMm);

    // Horizontal internal seams: split across column segments, pockets oriented along Z (perpendicular to X)
    for (let i = 1; i < rowPositionsMm.length - 1; i++) {
      const seamZ = -panel.heightMm / 2 + rowPositionsMm[i];
      for (let sc = 0; sc < colPositionsMm.length - 1; sc++) {
        const segStart = colPositionsMm[sc];
        const segLen = colPositionsMm[sc + 1] - segStart;
        if (segLen <= 0) continue;
        for (const offset of getPocketPositionsAlongSeam(segLen)) {
          pockets.push({
            axis: 'horizontal',
            x: -panel.widthMm / 2 + segStart + offset,
            z: seamZ,
            sizeX: PREVIEW_POCKET_WIDTH_MM,
            sizeZ: PREVIEW_POCKET_LENGTH_MM,
          });
        }
      }
    }

    // Vertical internal seams: split across row segments, pockets oriented along X (perpendicular to Z)
    for (let j = 1; j < colPositionsMm.length - 1; j++) {
      const seamX = -panel.widthMm / 2 + colPositionsMm[j];
      for (let sr = 0; sr < rowPositionsMm.length - 1; sr++) {
        const segStart = rowPositionsMm[sr];
        const segLen = rowPositionsMm[sr + 1] - segStart;
        if (segLen <= 0) continue;
        for (const offset of getPocketPositionsAlongSeam(segLen)) {
          pockets.push({
            axis: 'vertical',
            x: seamX,
            z: -panel.heightMm / 2 + segStart + offset,
            sizeX: PREVIEW_POCKET_LENGTH_MM,
            sizeZ: PREVIEW_POCKET_WIDTH_MM,
          });
        }
      }
    }
  }

  return {
    plan,
    seamCuts,
    seams,
    pockets,
  };
}

/**
 * Recursively dispose every BufferGeometry, Material (single or array), and Texture
 * attached to a Three.js Object3D subtree (including Mesh, LineSegments, GridHelper).
 */
export function disposeObject3D(root: THREE.Object3D): void {
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  const disposedMaterials = new Set<THREE.Material>();
  const disposedTextures = new Set<THREE.Texture>();

  const disposeMaterial = (material: THREE.Material) => {
    if (disposedMaterials.has(material)) return;
    disposedMaterials.add(material);

    for (const value of Object.values(material)) {
      if (
        value &&
        typeof value === 'object' &&
        'isTexture' in value &&
        (value as THREE.Texture).isTexture &&
        !disposedTextures.has(value as THREE.Texture)
      ) {
        disposedTextures.add(value as THREE.Texture);
        (value as THREE.Texture).dispose();
      }
    }

    material.dispose();
  };

  root.traverse((obj) => {
    const candidate = obj as THREE.Object3D & {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };

    if (candidate.geometry && !disposedGeometries.has(candidate.geometry)) {
      disposedGeometries.add(candidate.geometry);
      candidate.geometry.dispose();
    }

    if (candidate.material) {
      if (Array.isArray(candidate.material)) {
        for (const mat of candidate.material) {
          if (mat) disposeMaterial(mat);
        }
      } else {
        disposeMaterial(candidate.material);
      }
    }
  });
}
