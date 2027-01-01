import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  buildMultiPlateProject3mf,
  buildPanelMultiMaterialParts,
  buildTabDovetailConnectorMesh,
  buildTabHookConnectorMesh,
  buildTabHookWedgeMesh,
  computeContentAwareSeamCuts,
  computePanelSections,
  CONNECTOR_MIN_BLACK_FLOOR_MM,
  DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM,
  getPocketPositionsAlongSeam,
  getRegistrationPositionsAlongSeam,
  SEAM_REAR_RELIEF_MM,
  TAB_DOVETAIL_THROAT_HALF_W_MM,
  TAB_HOOK_SHAFT_HALF_W_MM,
  TAB_PLATE_SHRINKAGE_PER_SIDE_MM,
  TAB_SLOT_LEAD_IN_MM,
} from '../mesh3mf';
import { getLayerHeightSchedule } from '../calibration';
import type { ConnectorStyle, FilamentConfig, LayoutConfig, MeshData, ProcessedPanel } from '../../types';

const defaultFilament: FilamentConfig = {
  orientation: 'face-down',
  layerHeightMm: 0.08,
  initialLayerHeightMm: 0.08,
  variableLayerHeights: true,
  earlyLayerHeightMm: 0.06,
  backingLayerHeightMm: 0.2,
  baseLayers: 6,
  whiteLayers: 10,
  whiteTDMm: 4.5,
  useGrayFilament: false,
  grayLayers: 0,
  grayTDMm: 2.5,
  calibrationMode: 'td',
  measuredSteps: [],
  measuredGraySteps: [],
  resolutionMm: 0.4,
  curveSmoothing: 1,
  dithering: 'none',
  profileName: 'Default PLA',
};

const defaultLayout: LayoutConfig = {
  panelCount: 1,
  panelWidthMm: 180,
  panelHeightMm: 360,
  gapMm: 10,
  plateWidthMm: 256,
  plateHeightMm: 256,
  sectionsPerPanel: 2,
  connectorStyle: 'tab-hook',
  connectorClearanceMm: 0.1,
  connectorDrawMm: 0.15,
  connectorPocketDepthMm: 2.2,
  connectorProudMm: 0.6,
  connectorRibHeightMm: 2.8,
  connectorElephantFootMm: DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM,
  seamContentAware: true,
  seamSearchWindowMm: 10,
  seamShiplap: true,
  seamDarkEdgeEnabled: true,
  seamDarkEdgeWidthMm: 0.45,
  seamDarkEdgeThreshold: 0.35,
  mappingMode: 'wall',
  imageScale: 1,
  imagePanX: 0,
  imagePanY: 0,
};

function makeSyntheticPanel(
  widthMm: number,
  heightMm: number,
  cols: number,
  rows: number,
  valueFn: (r: number, c: number) => number,
  withGray = false
): ProcessedPanel {
  const n = cols * rows;
  const layerGrid = new Uint8Array(n);
  const floatLayerGrid = new Float32Array(n);
  const bgGrid = withGray ? new Uint8Array(n) : undefined;
  const fgGrid = withGray ? new Uint8Array(n) : undefined;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const v = Math.max(0, Math.min(10, valueFn(r, c)));
      floatLayerGrid[idx] = v;
      layerGrid[idx] = Math.round(v);
      if (bgGrid && fgGrid) {
        bgGrid[idx] = (r + c) % 3 === 0 ? 1 : 0;
        fgGrid[idx] = 2;
      }
    }
  }
  const blank = { width: cols, height: rows, data: new Uint8ClampedArray(n * 4) } as ImageData;
  return {
    id: 1,
    widthMm,
    heightMm,
    yOffsetMm: 0,
    cols,
    rows,
    layerGrid,
    floatLayerGrid,
    ...(bgGrid ? { bgGrid } : {}),
    ...(fgGrid ? { fgGrid } : {}),
    simulatedData: blank,
    sourceData: blank,
    layerMapData: blank,
    maxZMm: 1.94,
    baseZMm: 1.2,
    triangleCount: 0,
  };
}

interface MeshAuditReport {
  vertexCount: number;
  triangleCount: number;
  nanOrInfVertices: number;
  degenerateTriangles: number;
  nonManifoldEdges: number;
  boundaryEdges: number;
  signedVolumeMm3: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
}

function auditMesh(mesh: MeshData): MeshAuditReport {
  const { vertices, triangles } = mesh;
  const vertexCount = vertices.length / 3;
  const triangleCount = triangles.length / 3;
  let nanOrInfVertices = 0;
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < vertices.length; i += 3) {
    const x = vertices[i];
    const y = vertices[i + 1];
    const z = vertices[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      nanOrInfVertices++;
      continue;
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  let degenerateTriangles = 0;
  let signedVolumeMm3 = 0;
  const edgeCounts = new Map<string, number>();

  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t];
    const b = triangles[t + 1];
    const c = triangles[t + 2];
    const ax = vertices[a * 3], ay = vertices[a * 3 + 1], az = vertices[a * 3 + 2];
    const bx = vertices[b * 3], by = vertices[b * 3 + 1], bz = vertices[b * 3 + 2];
    const cx = vertices[c * 3], cy = vertices[c * 3 + 1], cz = vertices[c * 3 + 2];

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const crx = aby * acz - abz * acy;
    const cry = abz * acx - abx * acz;
    const crz = abx * acy - aby * acx;
    const area2 = Math.hypot(crx, cry, crz);
    if (area2 <= 1e-10) degenerateTriangles++;

    signedVolumeMm3 +=
      (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;

    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = `${u}->${v}`;
      edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
    }
  }

  let nonManifoldEdges = 0;
  let boundaryEdges = 0;
  for (const [k, count] of edgeCounts.entries()) {
    if (count !== 1) nonManifoldEdges++;
    const [u, v] = k.split('->');
    if (!edgeCounts.has(`${v}->${u}`)) boundaryEdges++;
  }

  return {
    vertexCount,
    triangleCount,
    nanOrInfVertices,
    degenerateTriangles,
    nonManifoldEdges,
    boundaryEdges,
    signedVolumeMm3,
    bounds: { minX, maxX, minY, maxY, minZ, maxZ },
  };
}

function assertStrictManifold(mesh: MeshData) {
  const report = auditMesh(mesh);
  expect(report.vertexCount).toBeGreaterThan(0);
  expect(report.triangleCount).toBeGreaterThan(0);
  expect(report.nanOrInfVertices).toBe(0);
  expect(report.degenerateTriangles).toBe(0);
  expect(report.nonManifoldEdges).toBe(0);
  expect(report.boundaryEdges).toBe(0);
  expect(report.signedVolumeMm3).toBeGreaterThan(0);
  return report;
}

function parse3mfObjectMeshes(xml: string): MeshData[] {
  const meshes: MeshData[] = [];
  const meshBlocks = xml.match(/<mesh>[\s\S]*?<\/mesh>/g) ?? [];
  for (const block of meshBlocks) {
    const verts: number[] = [];
    const tris: number[] = [];
    for (const m of block.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\s*\/>/g)) {
      verts.push(Number(m[1]), Number(m[2]), Number(m[3]));
    }
    for (const m of block.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\s*\/>/g)) {
      tris.push(Number(m[1]), Number(m[2]), Number(m[3]));
    }
    if (tris.length > 0) {
      meshes.push({ vertices: new Float32Array(verts), triangles: new Uint32Array(tris) });
    }
  }
  return meshes;
}

describe('Empirical connector & seamline geometric verification', () => {
  it('produces strictly manifold, zero-degenerate-triangle 3MF meshes across all connector styles and shiplap modes', async () => {
    const styles: ConnectorStyle[] = ['tab-hook', 'tab-dovetail', 'back-keys', 'none'];
    const panel2 = makeSyntheticPanel(160, 240, 17, 25, (r, c) => ((r + c) / 40) * 10, false);
    const panel3 = makeSyntheticPanel(160, 240, 17, 25, (r, c) => ((r + c) / 40) * 10, true);

    for (const style of styles) {
      for (const shiplap of [true, false]) {
        for (const useGray of [false, true]) {
          const fil = useGray ? { ...defaultFilament, useGrayFilament: true } : defaultFilament;
          const panel = useGray ? panel3 : panel2;
          const built = buildPanelMultiMaterialParts(panel, fil, {
            segCol: 0,
            segRow: 0,
            segCols: 1,
            segRows: 2,
            connectorStyle: style,
            seamShiplap: shiplap,
          });
          for (const part of built.parts) {
            assertStrictManifold(part.mesh);
          }
        }
      }
    }

    // Verify standalone connector meshes
    assertStrictManifold(buildTabHookConnectorMesh());
    assertStrictManifold(buildTabHookWedgeMesh());
    assertStrictManifold(buildTabDovetailConnectorMesh());

    // Round-trip verify actual exported .3mf archive geometry for tab-hook & tab-dovetail
    for (const style of ['tab-hook', 'tab-dovetail', 'back-keys'] as const) {
      const top = buildPanelMultiMaterialParts(panel2, defaultFilament, {
        segCol: 0,
        segRow: 0,
        segCols: 1,
        segRows: 2,
        connectorStyle: style,
        seamShiplap: true,
      });
      const bot = buildPanelMultiMaterialParts(panel2, defaultFilament, {
        segCol: 0,
        segRow: 1,
        segCols: 1,
        segRows: 2,
        connectorStyle: style,
        seamShiplap: true,
      });
      const { blob } = await buildMultiPlateProject3mf(
        [
          { name: 'panel_01_s1', parts: top.parts, widthMm: top.sectionWidthMm, heightMm: top.sectionHeightMm },
          { name: 'panel_01_s2', parts: bot.parts, widthMm: bot.sectionWidthMm, heightMm: bot.sectionHeightMm },
        ],
        { ...defaultLayout, connectorStyle: style },
        defaultFilament,
        3
      );
      const zip = await JSZip.loadAsync(await blob.arrayBuffer());
      const objectFiles = Object.keys(zip.files).filter(
        (k) => k.startsWith('3D/Objects/') && k.endsWith('.model')
      );
      expect(objectFiles.length).toBeGreaterThanOrEqual(3);
      for (const file of objectFiles) {
        const xml = await zip.file(file)!.async('string');
        const meshes = parse3mfObjectMeshes(xml);
        expect(meshes.length).toBeGreaterThan(0);
        for (const m of meshes) {
          assertStrictManifold(m);
        }
      }
    }
  });

  it('guarantees zero front-face scarring: all connectors, shiplap, and V-reg features stay strictly behind front artwork', () => {
    const schedule = getLayerHeightSchedule(defaultFilament);
    const panel2 = makeSyntheticPanel(160, 240, 17, 25, (r, c) => ((r + c) / 40) * 10, false);
    const panel3 = makeSyntheticPanel(160, 240, 17, 25, (r, c) => ((r + c) / 40) * 10, true);

    for (const style of ['tab-hook', 'tab-dovetail', 'back-keys'] as const) {
      for (const useGray of [false, true]) {
        const fil = useGray ? { ...defaultFilament, useGrayFilament: true } : defaultFilament;
        const panel = useGray ? panel3 : panel2;
        const built = buildPanelMultiMaterialParts(panel, fil, {
          segCol: 0,
          segRow: 0,
          segCols: 1,
          segRows: 2,
          connectorStyle: style,
          seamShiplap: true,
        });

        const artTopZ = schedule.detailZMm + (useGray ? 2 * schedule.backingLayerHeightMm : 0);
        const floorClearanceFromArt = built.pocketFloorZMm - artTopZ;
        expect(floorClearanceFromArt).toBeGreaterThanOrEqual(CONNECTOR_MIN_BLACK_FLOOR_MM - 1e-4);

        // No vertex below detailZ may protrude past the seam plane (y < 0) or exceed width/height
        for (const part of built.parts) {
          const v = part.mesh.vertices;
          for (let i = 0; i < v.length; i += 3) {
            const x = v[i], y = v[i + 1], z = v[i + 2];
            if (z < schedule.detailZMm - 1e-4) {
              expect(x).toBeGreaterThanOrEqual(-1e-4);
              expect(x).toBeLessThanOrEqual(built.sectionWidthMm + 1e-4);
              expect(y).toBeGreaterThanOrEqual(-1e-4);
              expect(y).toBeLessThanOrEqual(built.sectionHeightMm + 1e-4);
            }
            // Any shiplap/lug protrusion past y = 0 must strictly be in the backing (z > detailZ)
            if (y < -1e-3) {
              expect(z).toBeGreaterThan(schedule.detailZMm + 1e-3);
            }
          }
        }
      }
    }
  });

  it('achieves exact 0.00 mm nominal front-face seam gap, 0.00 mm Z-step, bidirectional V-reg Z-lock, and 0.15-0.25 mm mating clearance', () => {
    const panel = makeSyntheticPanel(160, 240, 17, 25, (r, c) => ((r + c) / 40) * 10);
    const schedule = getLayerHeightSchedule(defaultFilament);

    for (const style of ['tab-hook', 'tab-dovetail', 'back-keys'] as const) {
      const top = buildPanelMultiMaterialParts(panel, defaultFilament, {
        segCol: 0,
        segRow: 0,
        segCols: 1,
        segRows: 2,
        connectorStyle: style,
        seamShiplap: true,
      });
      const bot = buildPanelMultiMaterialParts(panel, defaultFilament, {
        segCol: 0,
        segRow: 1,
        segCols: 1,
        segRows: 2,
        connectorStyle: style,
        seamShiplap: true,
      });

      // Front-face (z = 0) seam butt alignment: 0.00 mm gap, 0.00 mm Z-step
      let topMinYAtZ0 = Infinity;
      let botMaxYAtZ0 = -Infinity;
      let topMinZ = Infinity;
      let botMinZ = Infinity;
      for (const part of top.parts) {
        const v = part.mesh.vertices;
        for (let i = 0; i < v.length; i += 3) {
          if (v[i + 2] < topMinZ) topMinZ = v[i + 2];
          if (Math.abs(v[i + 2]) < 1e-4 && v[i + 1] < topMinYAtZ0) topMinYAtZ0 = v[i + 1];
        }
      }
      for (const part of bot.parts) {
        const v = part.mesh.vertices;
        for (let i = 0; i < v.length; i += 3) {
          if (v[i + 2] < botMinZ) botMinZ = v[i + 2];
          if (Math.abs(v[i + 2]) < 1e-4 && v[i + 1] > botMaxYAtZ0) botMaxYAtZ0 = v[i + 1];
        }
      }

      const nominalFrontSeamGapMm = topMinYAtZ0 + (bot.sectionHeightMm - botMaxYAtZ0);
      const nominalZStepMm = Math.abs(topMinZ - botMinZ);
      expect(nominalFrontSeamGapMm).toBeCloseTo(0, 4);
      expect(nominalZStepMm).toBeCloseTo(0, 4);

      // Bidirectional V-registration Z-lock with shiplap enabled:
      // At a registration lug position, protrusion peaks in mid-upper backing and tapers back at slabTopZ
      const regX = getRegistrationPositionsAlongSeam(top.sectionWidthMm)[0];
      const topBlack = top.parts.find((p) => p.name === 'Black')!.mesh;
      const botBlack = bot.parts.find((p) => p.name === 'Black')!.mesh;
      let lugPeakProtrusion = 0;
      let lugTopProtrusion = 0;
      let socketPeakRecess = 0;
      let socketTopRecess = 0;
      for (let i = 0; i < topBlack.vertices.length; i += 3) {
        const x = topBlack.vertices[i], y = topBlack.vertices[i + 1], z = topBlack.vertices[i + 2];
        if (Math.abs(x - regX) <= 2.2 && z > schedule.detailZMm) {
          const prot = -y;
          if (prot > lugPeakProtrusion) lugPeakProtrusion = prot;
          if (Math.abs(z - top.slabTopZMm) < 1e-3 && prot > lugTopProtrusion) lugTopProtrusion = prot;
        }
      }
      for (let i = 0; i < botBlack.vertices.length; i += 3) {
        const x = botBlack.vertices[i], y = botBlack.vertices[i + 1], z = botBlack.vertices[i + 2];
        if (Math.abs(x - regX) <= 2.35 && z > schedule.detailZMm) {
          const rec = bot.sectionHeightMm - y;
          if (rec > socketPeakRecess) socketPeakRecess = rec;
          if (Math.abs(z - bot.slabTopZMm) < 1e-3 && rec > socketTopRecess) socketTopRecess = rec;
        }
      }
      // Bidirectional V-ridge: peak strictly deeper than slabTopZ shoulder on both lug and socket
      expect(lugPeakProtrusion - lugTopProtrusion).toBeGreaterThanOrEqual(0.15);
      expect(socketPeakRecess - socketTopRecess).toBeGreaterThanOrEqual(0.15);
      // Nominal mating clearance at V-ridge peak is within 0.15-0.25 mm target print tolerance
      const vRegClearanceMm = socketPeakRecess - lugPeakProtrusion;
      expect(vRegClearanceMm).toBeGreaterThanOrEqual(0.15);
      expect(vRegClearanceMm).toBeLessThanOrEqual(0.25);
    }

    // Slot-to-tab clearance & 45-degree mouth lead-in funnel for tab-hook and tab-dovetail
    for (const style of ['tab-hook', 'tab-dovetail'] as const) {
      const built = buildPanelMultiMaterialParts(panel, defaultFilament, {
        segCol: 0,
        segRow: 0,
        segCols: 1,
        segRows: 2,
        connectorStyle: style,
        connectorClearanceMm: 0.1,
        seamShiplap: false,
      });
      const black = built.parts.find((p) => p.name === 'Black')!.mesh;
      const slotX = getPocketPositionsAlongSeam(built.sectionWidthMm)[0];
      const baseHalfW =
        style === 'tab-hook' ? TAB_HOOK_SHAFT_HALF_W_MM : TAB_DOVETAIL_THROAT_HALF_W_MM;

      let midThroatHalfW = Infinity;
      let mouthTopThroatHalfW = Infinity;
      let rearReliefAtSlabTop = Infinity;

      for (let i = 0; i < black.vertices.length; i += 3) {
        const x = black.vertices[i], y = black.vertices[i + 1], z = black.vertices[i + 2];
        const dx = Math.abs(x - slotX);
        if (Math.abs(y - SEAM_REAR_RELIEF_MM) < 0.05 && Math.abs(z - (built.bossTopZMm - TAB_SLOT_LEAD_IN_MM)) < 0.02 && dx > 2.0 && dx < 5.0) {
          midThroatHalfW = Math.min(midThroatHalfW, dx);
        }
        if (Math.abs(y - SEAM_REAR_RELIEF_MM) < 0.05 && Math.abs(z - built.bossTopZMm) < 0.02 && dx > 2.0 && dx < 5.5) {
          mouthTopThroatHalfW = Math.min(mouthTopThroatHalfW, dx);
        }
        if (Math.abs(z - built.slabTopZMm) < 0.01 && Math.abs(x - built.sectionWidthMm * 0.5) < 5.0) {
          rearReliefAtSlabTop = Math.min(rearReliefAtSlabTop, y);
        }
      }

      // Nominal slot-to-tab clearance is within 0.15-0.25 mm print tolerance (0.10 + 0.075 = 0.175 mm)
      const slotClearancePerSide = midThroatHalfW - baseHalfW;
      expect(slotClearancePerSide).toBeCloseTo(0.1 + TAB_PLATE_SHRINKAGE_PER_SIDE_MM, 3);
      expect(slotClearancePerSide).toBeGreaterThanOrEqual(0.15);
      expect(slotClearancePerSide).toBeLessThanOrEqual(0.25);

      // 45-degree slot-mouth lead-in funnel flares outward by TAB_SLOT_LEAD_IN_MM at bossTopZ
      expect(mouthTopThroatHalfW - midThroatHalfW).toBeCloseTo(TAB_SLOT_LEAD_IN_MM, 2);

      // Non-shiplap rear micro-relief relieves back edge by SEAM_REAR_RELIEF_MM while front stays 0.00 mm
      expect(rearReliefAtSlabTop).toBeCloseTo(SEAM_REAR_RELIEF_MM, 3);
    }
  });

  it('routes content-aware seams onto high-contrast boundaries and dark valleys while respecting strict print-bed bounds', () => {
    const cols = 41;
    const rows = 81;

    // Case 1: High-contrast boundary inside +/-10 mm window (cellMmY = 4.5 mm -> window [38..42])
    const boundaryPanel = makeSyntheticPanel(180, 360, cols, rows, (r) => {
      if (r < 38) return 8.0;
      if (r === 38) return 2.5;
      if (r === 39) return 9.0;
      return 7.0;
    });
    const boundaryPlan = computeContentAwareSeamCuts(
      boundaryPanel,
      { segCols: 1, segRows: 2 },
      { enabled: true, searchWindowMm: 10, maxStep: 10, plateWidthMm: 256, plateHeightMm: 256 }
    );
    expect(boundaryPlan.seams[0].chosenCell).toBe(38);
    expect(boundaryPlan.seams[0].chosenScore).toBeLessThan(boundaryPlan.seams[0].nominalScore);

    // Case 2: Pure edge preference at equal luminance — row 38 has a crisp light/dark step next to it,
    // whereas nominal row 40 is flat midtone (luminance 0.50 everywhere around row 40)
    const edgeVsFlatPanel = makeSyntheticPanel(180, 360, cols, rows, (r) => {
      if (r <= 37) return 0.5;
      if (r === 38) return 5.0; // same luminance as nominal (5.0), but right on a 0.5 -> 9.5 edge!
      if (r === 39) return 9.5;
      return 5.0;
    });
    const edgePlan = computeContentAwareSeamCuts(
      edgeVsFlatPanel,
      { segCols: 1, segRows: 2 },
      { enabled: true, searchWindowMm: 10, maxStep: 10, plateWidthMm: 256, plateHeightMm: 256 }
    );
    expect(edgePlan.seams[0].chosenScore).toBeLessThan(edgePlan.seams[0].nominalScore);
    expect(edgePlan.seams[0].chosenCell).toBe(38);

    // Case 3: Print-bed bounds safety — 470 mm tall panel on 256x256 plate (usable = 240 mm)
    // Nominal split is at 235 mm; dark valley at 225 mm would make bottom segment 245 mm > 240 mm!
    const nearLimitPanel = makeSyntheticPanel(180, 470, 37, 95, (r) => {
      // Nominal row = 47 (235 mm). Put a tempting dark valley at row 45 (225 mm)
      return r === 45 ? 0 : 8;
    });
    const planNear = computePanelSections(470, 256, 256, 180, 0);
    const cutsNear = computeContentAwareSeamCuts(nearLimitPanel, planNear, {
      enabled: true,
      searchWindowMm: 15,
      maxStep: 10,
      plateWidthMm: 256,
      plateHeightMm: 256,
    });
    const totalCellsY = nearLimitPanel.rows - 1;
    const usableSpan = 256 - 16;
    for (let i = 0; i < planNear.segRows; i++) {
      const segHeightMm =
        ((cutsNear.rowCuts[i + 1] - cutsNear.rowCuts[i]) / totalCellsY) * nearLimitPanel.heightMm;
      expect(segHeightMm).toBeLessThanOrEqual(usableSpan + 1e-4);
    }
  });
});
