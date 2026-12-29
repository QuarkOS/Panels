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
  filament: Pick<FilamentConfig, 'layerHeightMm' | 'baseLayers'>
): number {
  const desired = Math.max(2, Math.round(0.8 / filament.layerHeightMm));
  return Math.max(1, Math.min(Math.max(1, filament.baseLayers - 1), desired));
}

class MeshAccumulator {
  private verts: number[] = [];
  private tris: number[] = [];
  private map = new Map<string, number>();

  private addVertex(x: number, y: number, z: number): number {
    // Round to 0.0001 mm (0.1 micron) to weld shared vertices cleanly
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

  public emitPolyWithHoles(poly: PolyWithHoles, z0: number, z1: number) {
    if (z1 <= z0 + 1e-6) return;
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

    // Bottom (-Z) and Top (+Z) triangulated faces (earcut returns CCW triangles)
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t];
      const b = indices[t + 1];
      const c = indices[t + 2];
      this.tris.push(botIds[a], botIds[c], botIds[b]);
      this.tris.push(topIds[a], topIds[b], topIds[c]);
    }

    // Side walls along outer loop (CCW -> outward normal) and each hole (CW -> inward hole wall)
    const emitLoopWalls = (loop: Point2D[]) => {
      const n = loop.length;
      for (let i = 0; i < n; i++) {
        const p0 = loop[i];
        const p1 = loop[(i + 1) % n];
        const b0 = this.addVertex(p0.x, p0.y, z0);
        const b1 = this.addVertex(p1.x, p1.y, z0);
        const t0 = this.addVertex(p0.x, p0.y, z1);
        const t1 = this.addVertex(p1.x, p1.y, z1);
        this.tris.push(b0, b1, t1);
        this.tris.push(b0, t1, t0);
      }
    };

    emitLoopWalls(poly.outer);
    for (const hole of poly.holes) emitLoopWalls(hole);
  }

  public toMeshData(): MeshData {
    return {
      vertices: new Float32Array(this.verts),
      triangles: new Uint32Array(this.tris),
    };
  }
}

/**
 * Build CW half-bowtie pocket hole loops along all internal segment seams
 * so the upper backing slab is extruded cleanly with vector cutouts.
 */
function buildSeamPocketHoles(
  widthMm: number,
  heightMm: number,
  hasTop: boolean,
  hasBot: boolean,
  hasLeft: boolean,
  hasRight: boolean
): Point2D[][] {
  const holes: Point2D[][] = [];
  const hPos = getPocketPositionsAlongSeam(widthMm);
  const vPos = getPocketPositionsAlongSeam(heightMm);
  const eps = 0.05; // Tiny inset from exact outer edge so earcut keeps outer boundary non-degenerate

  if (hasTop) {
    for (const px of hPos) {
      holes.push(
        ensureWinding(
          [
            { x: px - 2.5, y: heightMm - eps },
            { x: px + 2.5, y: heightMm - eps },
            { x: px + 4.2, y: heightMm - 9 },
            { x: px - 4.2, y: heightMm - 9 },
          ],
          false
        )
      );
    }
  }
  if (hasBot) {
    for (const px of hPos) {
      holes.push(
        ensureWinding(
          [
            { x: px - 2.5, y: eps },
            { x: px - 4.2, y: 9 },
            { x: px + 4.2, y: 9 },
            { x: px + 2.5, y: eps },
          ],
          false
        )
      );
    }
  }
  if (hasLeft) {
    for (const py of vPos) {
      holes.push(
        ensureWinding(
          [
            { x: eps, y: py - 2.5 },
            { x: 9, y: py - 4.2 },
            { x: 9, y: py + 4.2 },
            { x: eps, y: py + 2.5 },
          ],
          false
        )
      );
    }
  }
  if (hasRight) {
    for (const py of vPos) {
      holes.push(
        ensureWinding(
          [
            { x: widthMm - eps, y: py - 2.5 },
            { x: widthMm - eps, y: py + 2.5 },
            { x: widthMm - 9, y: py + 4.2 },
            { x: widthMm - 9, y: py - 4.2 },
          ],
          false
        )
      );
    }
  }
  return holes;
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
} {
  const segCols = Math.max(1, options.segCols ?? 1);
  const segRows = Math.max(1, options.segRows ?? options.sectionCount ?? 1);
  const segCol = Math.max(0, Math.min(segCols - 1, options.segCol ?? 0));
  const segRow = Math.max(0, Math.min(segRows - 1, options.segRow ?? options.sectionIndex ?? 0));
  const connectorStyle = options.connectorStyle ?? 'back-keys';

  const srcField =
    processed.floatLayerGrid && processed.floatLayerGrid.length === processed.cols * processed.rows
      ? processed.floatLayerGrid
      : Float32Array.from(processed.layerGrid);

  const totalCellsX = Math.max(1, processed.cols - 1);
  const totalCellsY = Math.max(1, processed.rows - 1);

  const cStart = Math.floor((segCol * totalCellsX) / segCols);
  const cEnd = Math.floor(((segCol + 1) * totalCellsX) / segCols);
  const rStart = Math.floor((segRow * totalCellsY) / segRows);
  const rEnd = Math.floor(((segRow + 1) * totalCellsY) / segRows);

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

  const pocketHoles =
    isFaceDown && connectorStyle === 'back-keys' && hasAnySeam
      ? buildSeamPocketHoles(sectionWidthMm, sectionHeightMm, hasTopSeam, hasBottomSeam, hasLeftSeam, hasRightSeam)
      : [];
  const pocketDepthLayers = pocketHoles.length > 0 ? getConnectorPocketDepthLayers(filament) : 0;
  const pocketDepthMm = pocketDepthLayers > 0
    ? Math.min(Math.max(0.2, baseZ - schedule.backingLayerHeightMm), pocketDepthLayers * schedule.backingLayerHeightMm)
    : 0;

  const panelRect: Point2D[] = [
    { x: 0, y: 0 },
    { x: sectionWidthMm, y: 0 },
    { x: sectionWidthMm, y: sectionHeightMm },
    { x: 0, y: sectionHeightMm },
  ];

  // Universal 3-color multi-palette mode (Black + White + Gray) in face-down orientation:
  // Supports ANY combination of active foreground/background palettes per pixel with zero overlap.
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
  if (isFaceDown && (hasFgBg || hasLegacyDual)) {
    const backingLayers = Math.max(2, filament.baseLayers);
    const totalLayers = totalDetail + backingLayers;
    const grayBufferLayers = Math.min(2, Math.max(1, backingLayers - pocketDepthLayers - 1));
    const bufferTopLayer = Math.min(totalLayers - 1, totalDetail + grayBufferLayers);
    const bufferTopZ = schedule.allZLevels[bufferTopLayer] ?? detailZ;

    const vCols = Math.max(1, sCols - 1);
    const vRows = Math.max(1, sRows - 1);
    const cellCount = vCols * vRows;

    const loByColor = [new Uint8Array(cellCount), new Uint8Array(cellCount), new Uint8Array(cellCount)];
    const hiByColor = [new Uint8Array(cellCount), new Uint8Array(cellCount), new Uint8Array(cellCount)];

    for (let r = 0; r < vRows; r++) {
      const srcR = Math.max(0, Math.min(processed.rows - 1, rStart + r));
      for (let c = 0; c < vCols; c++) {
        const localC = cStart + c;
        const srcC = Math.max(0, Math.min(processed.cols - 1, processed.cols - 1 - localC));
        const srcIdx = srcR * processed.cols + srcC;
        const idx = r * vCols + c;
        const w = Math.max(0, Math.min(totalDetail, Math.round(processed.layerGrid[srcIdx] ?? 0)));
        const fgCode = hasFgBg ? (processed.fgGrid![srcIdx] ?? 2) : 2;
        const bgCode = hasFgBg
          ? (processed.bgGrid![srcIdx] ?? 0)
          : processed.backingGrid![srcIdx] === 1
            ? 1
            : 0;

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

    const blackDetailMesh = buildVoxelColumnMesh(sectionWidthMm, sectionHeightMm, vCols, vRows, filament.layerHeightMm, loByColor[0], hiByColor[0], schedule.allZLevels);
    const grayMesh = buildVoxelColumnMesh(sectionWidthMm, sectionHeightMm, vCols, vRows, filament.layerHeightMm, loByColor[1], hiByColor[1], schedule.allZLevels);
    const whiteMesh = buildVoxelColumnMesh(sectionWidthMm, sectionHeightMm, vCols, vRows, filament.layerHeightMm, loByColor[2], hiByColor[2], schedule.allZLevels);

    const upperBlackAcc = new MeshAccumulator();
    if (pocketDepthMm > 0) {
      const pocketFloorZ = Math.max(bufferTopZ, totalZ - pocketDepthMm);
      if (pocketFloorZ > bufferTopZ + 1e-6) {
        upperBlackAcc.emitPolyWithHoles({ outer: panelRect, holes: [] }, bufferTopZ, pocketFloorZ);
      }
      upperBlackAcc.emitPolyWithHoles({ outer: panelRect, holes: pocketHoles }, pocketFloorZ, totalZ);
    } else {
      upperBlackAcc.emitPolyWithHoles({ outer: panelRect, holes: [] }, bufferTopZ, totalZ);
    }
    const upperBlackMesh = upperBlackAcc.toMeshData();

    // Merge lower Black voxel mesh + upper solid Black backing slab
    const bMesh =
      blackDetailMesh.triangles.length > 0 && upperBlackMesh.triangles.length > 0
        ? (() => {
            const vA = blackDetailMesh.vertices;
            const vB = upperBlackMesh.vertices;
            const tA = blackDetailMesh.triangles;
            const tB = upperBlackMesh.triangles;
            const vOffset = vA.length / 3;
            const vertices = new Float32Array(vA.length + vB.length);
            vertices.set(vA, 0);
            vertices.set(vB, vA.length);
            const triangles = new Uint32Array(tA.length + tB.length);
            triangles.set(tA, 0);
            for (let i = 0; i < tB.length; i++) triangles[tA.length + i] = tB[i] + vOffset;
            return { vertices, triangles };
          })()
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
    return { parts, sectionWidthMm, sectionHeightMm, pocketCount: pocketHoles.length };
  }

  // Slice segment field (mirroring X in face-down mode so flipping face-up restores correct art)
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

  const smoothIterations = filament.curveSmoothing ?? 2;
  const simplifyToleranceMm = 0.08;

  const blackAcc = new MeshAccumulator();
  const whiteAcc = new MeshAccumulator();

  if (isFaceDown) {
    // Trace each grayscale bleed layer k = 1 .. totalDetail into smoothed vector polygons
    for (let k = 1; k <= totalDetail; k++) {
      const z0 = schedule.detailZBoundaries[k - 1];
      const z1 = schedule.detailZBoundaries[k];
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
      for (const bp of contours.blackPolys) {
        blackAcc.emitPolyWithHoles(bp, z0, z1);
      }
    }

    // Solid Black backing slab behind all detail layers
    if (pocketDepthMm > 0) {
      const pocketFloorZ = Math.max(detailZ, totalZ - pocketDepthMm);
      if (pocketFloorZ > detailZ + 1e-6) {
        blackAcc.emitPolyWithHoles({ outer: panelRect, holes: [] }, detailZ, pocketFloorZ);
      }
      blackAcc.emitPolyWithHoles({ outer: panelRect, holes: pocketHoles }, pocketFloorZ, totalZ);
    } else {
      blackAcc.emitPolyWithHoles({ outer: panelRect, holes: [] }, detailZ, totalZ);
    }
  } else {
    // Face-up relief: solid Black base slab at z=0..baseZ, smoothed White layers stacked above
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

  return { parts, sectionWidthMm, sectionHeightMm, pocketCount: pocketHoles.length };
}

/**
 * Build a strictly watertight extruded bowtie/dogbone snap-in connector key prism
 * with a subtle bottom entry bevel so it slides cleanly into the back pocket and wedges tight.
 */
export function buildConnectorKeyMesh(
  thicknessMm: number,
  clearanceMm = 0.10
): MeshData {
  const c = Math.max(0, Math.min(0.6, clearanceMm));
  const halfLen = 9 - c;
  const endHalfW = 4.2 - c;
  const waistHalfW = 2.5 - c;
  const z = Math.max(0.4, thicknessMm);
  const bevel = Math.min(0.25, c + 0.12);

  // CCW polygon in XY plane
  const topPoly: Array<[number, number]> = [
    [-endHalfW, -halfLen],
    [endHalfW, -halfLen],
    [waistHalfW, 0],
    [endHalfW, halfLen],
    [-endHalfW, halfLen],
    [-waistHalfW, 0],
  ];

  // Bottom lead-in face inset slightly for easy insertion
  const botPoly: Array<[number, number]> = topPoly.map(([x, y]) => {
    const sx = Math.abs(x) > 0.1 ? (Math.abs(x) - bevel) / Math.abs(x) : 1;
    const sy = Math.abs(y) > 0.1 ? (Math.abs(y) - bevel) / Math.abs(y) : 1;
    return [x * sx, y * sy];
  });

  const n = topPoly.length;
  const vertices = new Float32Array((2 * n + 2) * 3);
  const botCenterIdx = 2 * n;
  const topCenterIdx = 2 * n + 1;

  for (let i = 0; i < n; i++) {
    vertices[i * 3] = botPoly[i][0];
    vertices[i * 3 + 1] = botPoly[i][1];
    vertices[i * 3 + 2] = 0;

    vertices[(n + i) * 3] = topPoly[i][0];
    vertices[(n + i) * 3 + 1] = topPoly[i][1];
    vertices[(n + i) * 3 + 2] = z;
  }

  vertices[botCenterIdx * 3] = 0;
  vertices[botCenterIdx * 3 + 1] = 0;
  vertices[botCenterIdx * 3 + 2] = 0;
  vertices[topCenterIdx * 3] = 0;
  vertices[topCenterIdx * 3 + 1] = 0;
  vertices[topCenterIdx * 3 + 2] = z;

  const triangles: number[] = [];
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const b0 = i;
    const b1 = next;
    const t0 = n + i;
    const t1 = n + next;
    triangles.push(b0, b1, t1, b0, t1, t0);
    triangles.push(botCenterIdx, b1, b0);
    triangles.push(topCenterIdx, t0, t1);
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
  const targetCount = metadata.useGrayFilament ? 3 : 2;
  const colours = metadata.useGrayFilament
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
    const schedule = getLayerHeightSchedule(metadata);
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

  if (totalKeys > 0 && filament.orientation === 'face-down' && layout.connectorStyle === 'back-keys') {
    plateCount += 1;
    const pocketLayers = getConnectorPocketDepthLayers(filament);
    const schedule = getLayerHeightSchedule(filament);
    const pocketDepthMm = Math.min(
      Math.max(0.2, schedule.backingZMm - schedule.backingLayerHeightMm),
      pocketLayers * schedule.backingLayerHeightMm
    );
    const keyThicknessMm = Math.max(0.4, pocketDepthMm);
    const keyMesh = buildConnectorKeyMesh(keyThicknessMm, layout.connectorClearanceMm);
    const cols = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(totalKeys))));
    const rows = Math.ceil(totalKeys / cols);
    const stepX = 12;
    const stepY = 22;
    const gridW = (cols - 1) * stepX + 8.4;
    const gridH = (rows - 1) * stepY + 18;

    const offsets: Array<{ dx: number; dy: number }> = [];
    for (let i = 0; i < totalKeys; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      offsets.push({
        dx: -gridW / 2 + 4.2 + col * stepX,
        dy: -gridH / 2 + 9 + row * stepY,
      });
    }

    const mergedKeys = mergeMeshesWithOffsets(keyMesh, offsets);
    allGroups.push({
      name: 'Connector_Keys',
      plateIndex: plateCount,
      plateName: 'Connector_Keys',
      widthMm: 0,
      heightMm: 0,
      offsetX: 0,
      offsetY: 0,
      skipLayerRanges: true,
      parts: [{ name: 'Connector_Keys', mesh: mergedKeys, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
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

  // Split cleanly into <= 36-plate Bambu Studio project files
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
  panelProjects: Array<{ name: string; segments: ExportObjectGroup[]; keyCount: number }>,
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
      proj.keyCount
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
  totalKeys: number
): Promise<{ blob: Blob; plateCount: number }> {
  const allGroups: ExportObjectGroup[] = segmentGroups.map((g, i) => ({
    ...g,
    plateIndex: i + 1,
    plateName: g.plateName ?? g.name,
    offsetX: 0,
    offsetY: 0,
  }));

  let plateCount = segmentGroups.length;

  if (totalKeys > 0 && filament.orientation === 'face-down' && layout.connectorStyle === 'back-keys') {
    plateCount += 1;
    const pocketLayers = getConnectorPocketDepthLayers(filament);
    const schedule = getLayerHeightSchedule(filament);
    const pocketDepthMm = Math.min(
      Math.max(0.2, schedule.backingZMm - schedule.backingLayerHeightMm),
      pocketLayers * schedule.backingLayerHeightMm
    );
    const keyThicknessMm = Math.max(0.4, pocketDepthMm);
    const keyMesh = buildConnectorKeyMesh(keyThicknessMm, layout.connectorClearanceMm);
    const cols = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(totalKeys))));
    const rows = Math.ceil(totalKeys / cols);
    const stepX = 12;
    const stepY = 22;
    const gridW = (cols - 1) * stepX + 8.4;
    const gridH = (rows - 1) * stepY + 18;

    const offsets: Array<{ dx: number; dy: number }> = [];
    for (let i = 0; i < totalKeys; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      offsets.push({
        dx: -gridW / 2 + 4.2 + col * stepX,
        dy: -gridH / 2 + 9 + row * stepY,
      });
    }

    const mergedKeys = mergeMeshesWithOffsets(keyMesh, offsets);
    allGroups.push({
      name: 'Connector_Keys',
      plateIndex: plateCount,
      plateName: 'Connector_Keys',
      widthMm: 0, // Already centered locally around (0, 0)
      heightMm: 0,
      offsetX: 0,
      offsetY: 0,
      skipLayerRanges: true,
      parts: [{ name: 'Connector_Keys', mesh: mergedKeys, extruder: 1, colorHex: FILAMENT_COLORS.black }],
    });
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
    `  Connector style:          ${layout.connectorStyle === 'back-keys' ? 'Hidden back-recessed beveled bowtie keys' : 'None'}`,
  ];

  if (totalKeys > 0) {
    lines.push(
      `  Connector keys:           ${totalKeys} keys in connector_keys.3mf (clearance ${layout.connectorClearanceMm.toFixed(2)} mm)`,
      '  Assembly:                 Lay segments face-down on a flat table, butt the straight edges flush,',
      '                            and press the beveled bowtie keys into the back pockets (bevel side down).',
      '                            Add a tiny drop of CA glue on the back if desired.'
    );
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
  totalKeys: number
): Promise<Blob> {
  const zip = new JSZip();
  const metadata: PrintMetadata = {
    title: 'PanelForge Panel',
    orientation: filament.orientation,
    layerHeightMm: filament.layerHeightMm,
    initialLayerHeightMm: filament.initialLayerHeightMm,
    variableLayerHeights: filament.variableLayerHeights,
    earlyLayerHeightMm: filament.earlyLayerHeightMm,
    backingLayerHeightMm: filament.backingLayerHeightMm,
    baseLayers: filament.baseLayers,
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

  if (totalKeys > 0 && filament.orientation === 'face-down' && layout.connectorStyle === 'back-keys') {
    const pocketLayers = getConnectorPocketDepthLayers(filament);
    const schedule = getLayerHeightSchedule(filament);
    const pocketDepthMm = Math.min(
      Math.max(0.2, schedule.backingZMm - schedule.backingLayerHeightMm),
      pocketLayers * schedule.backingLayerHeightMm
    );
    const keyThicknessMm = Math.max(0.4, pocketDepthMm);
    const keyMesh = buildConnectorKeyMesh(keyThicknessMm, layout.connectorClearanceMm);
    const keyGroups: ExportObjectGroup[] = [];
    const cols = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(totalKeys))));

    for (let i = 0; i < totalKeys; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      keyGroups.push({
        name: `connector_key_${i + 1}`,
        offsetX: col * 14,
        offsetY: row * 24,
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

  zip.file('PRINT_INSTRUCTIONS.txt', buildPrintInstructions(panels, layout, filament, totalKeys));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 } });
}
