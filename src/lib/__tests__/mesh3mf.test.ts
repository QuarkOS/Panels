import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  applySeamDarkEdgeToField,
  buildCalibrationSwatchMesh,
  buildCalibrationSwatchParts,
  buildConnectorCouponVariantMeshes,
  buildConnectorKeyMesh,
  buildConnectorTestCoupon3mf,
  buildHeightmapMesh,
  buildMultiPlateProject3mf,
  buildPanelMultiMaterialParts,
  buildSeatedJointSectionMesh,
  buildSlideConnectorTestCoupon3mf,
  buildSlideCouponVariantMeshes,
  buildSlideRailMesh,
  buildSlideRetainerMesh,
  buildTabConnectorTestCoupon3mf,
  buildTabCouponVariantMeshes,
  buildTabDovetailConnectorMesh,
  buildTabHookConnectorMesh,
  buildTabHookWedgeMesh,
  buildVoxelColumnMesh,
  computeContentAwareSeamCuts,
  COUPON_VARIANTS,
  computeConnectorCompliance,
  computePanelSections,
  computeSlideConnectorMetrics,
  computeTabDovetailMetrics,
  computeTabHookMetrics,
  CONNECTOR_COUPON_TOLERANCE_SWEEP_MM,
  CONNECTOR_DOVETAIL_SLOPE,
  CONNECTOR_MAX_SEATED_INTERFERENCE_MM,
  CONNECTOR_MIN_BLACK_FLOOR_MM,
  CONNECTOR_PLA_FRICTION,
  CONNECTOR_POCKET_UNDERCUT_MM,
  CONNECTOR_THROAT_HALF_W_MM,
  CONNECTOR_Z_TAPER_SLOPE,
  countSlideMixedConnectorsForSectionPlan,
  DEFAULT_CONNECTOR_BARB_DEPTH_MM,
  DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
  DEFAULT_CONNECTOR_PROUD_MM,
  DEFAULT_CONNECTOR_STYLE,
  DEFAULT_SLIDE_SEAM_ORIENTATION,
  estimateConnectorFilamentImpact,
  estimateSeamGapAndClamping,
  exportPerPanelMultiPlateZip,
  generate3mfBlob,
  generateAllPanelsZip,
  generateMultiMaterial3mfBlob,
  getConnectorPocketDepthLayers,
  getPocketPositionsAlongSeam,
  getRegistrationPositionsAlongSeam,
  getSlidePositionsAlongSeam,
  getSlideRailCenterOffsetMm,
  isConnectorEnabled,
  isSlideMixedStyle,
  isTabConnectorStyle,
  meshToBinaryStl,
  resolveConnectorGeometry,
  resolvePocketUndercutProfile,
  resolveSeamConnectorKind,
  SLIDE_COUPON_CLEARANCE_STEPS_MM,
  SLIDE_COUPON_VARIANTS,
  SLIDE_DETENT_BAY_U0_MM,
  SLIDE_DETENT_BAY_U1_MM,
  SLIDE_ENTRY_CLEARANCE_MM,
  SLIDE_RAIL_HEIGHT_MM,
  SLIDE_RAIL_LEG_IN_BASE_U_MM,
  SLIDE_RAIL_LEG_OUT_BASE_U_MM,
  SLIDE_RAIL_LEN_MM,
  SLIDE_RIB_TOP_H_MM,
  SLIDE_SLOT_DEPTH_MM,
  sweepConnectorSeamPerformance,
  TAB_COUPON_CLEARANCE_STEPS_MM,
  TAB_COUPON_VARIANTS,
  TAB_DOVETAIL_LATCH_CAVITY_H_MM,
  TAB_DOVETAIL_LATCH_STEP_Z_MM,
  TAB_HOOK_BRIDGE_HALF_LEN_MM,
  TAB_HOOK_CAVITY_H_MM,
  TAB_HOOK_HEIGHT_MM,
  TAB_HOOK_SHAFT_HALF_W_MM,
  TAB_HOOK_THROAT_LEN_MM,
  TAB_PLATE_SHRINKAGE_PER_SIDE_MM,
  TAB_SLOT_DEPTH_MM,
} from '../mesh3mf';
import {
  buildDualBackingPalette,
  buildPaletteJson,
  computeTheoreticalCurve,
  computeTheoreticalPairCurve,
  getLayerHeightSchedule,
  linearToSrgb,
  luminanceToContinuousLayer,
  luminanceToLayer,
  luminanceToPaletteEntry,
  normalizeCurveMonotonic,
  parsePaletteJson,
  resampleCurve,
  samplePhotoWithA4Reference,
} from '../calibration';
import { adjustCropBoxAspect } from '../imageProcessor';
import { parseProjectConfig } from '../projectConfig';
import { buildLayeredSvgString, extractContoursAtThreshold } from '../vectorize';
import type { FilamentConfig, LayoutConfig, MeshData, ProcessedPanel } from '../../types';

function computeSignedVolume(mesh: MeshData): number {
  const { vertices, triangles } = mesh;
  let signedVol = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t];
    const b = triangles[t + 1];
    const c = triangles[t + 2];
    const ax = vertices[a * 3], ay = vertices[a * 3 + 1], az = vertices[a * 3 + 2];
    const bx = vertices[b * 3], by = vertices[b * 3 + 1], bz = vertices[b * 3 + 2];
    const cx = vertices[c * 3], cy = vertices[c * 3 + 1], cz = vertices[c * 3 + 2];
    signedVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return signedVol;
}

function assertWatertightAndPositiveVolume(mesh: MeshData) {
  const { triangles } = mesh;
  const edgeCounts = new Map<string, number>();

  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t];
    const b = triangles[t + 1];
    const c = triangles[t + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const key = `${u}->${v}`;
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
    }
  }

  let nonManifold = 0;
  let boundary = 0;
  for (const [key, count] of edgeCounts.entries()) {
    if (count !== 1) nonManifold++;
    const [u, v] = key.split('->');
    if (!edgeCounts.has(`${v}->${u}`)) boundary++;
  }

  expect(nonManifold).toBe(0);
  expect(boundary).toBe(0);
  expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
}

describe('buildHeightmapMesh', () => {
  it('produces a strictly watertight 2-manifold mesh with positive volume', () => {
    const cols = 6;
    const rows = 8;
    const zValues = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        zValues[r * cols + c] = 0.6 + ((r + c) % 5) * 0.12;
      }
    }
    assertWatertightAndPositiveVolume(buildHeightmapMesh(80, 120, cols, rows, zValues));
  });
});

describe('buildVoxelColumnMesh & multi-material volume partition', () => {
  const filament: FilamentConfig = {
    orientation: 'face-down',
    layerHeightMm: 0.08,
    initialLayerHeightMm: 0.08,
    variableLayerHeights: false,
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
    resolutionMm: 1.0,
    curveSmoothing: 2,
    dithering: 'none',
    profileName: 'Test',
  };

  const makeMockPanel = (
    cols: number,
    rows: number,
    widthMm: number,
    heightMm: number,
    grid: Uint8Array,
    floatGrid?: Float32Array
  ): ProcessedPanel => ({
    id: 1,
    widthMm,
    heightMm,
    yOffsetMm: 0,
    cols,
    rows,
    layerGrid: grid,
    floatLayerGrid: floatGrid ?? Float32Array.from(grid),
    simulatedData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
    sourceData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
    layerMapData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
    maxZMm: (filament.baseLayers + filament.whiteLayers) * filament.layerHeightMm,
    baseZMm: filament.baseLayers * filament.layerHeightMm,
    triangleCount: 0,
  });

  it('produces smooth non-axis-aligned diagonal edges on the z=0 front face', () => {
    const cols = 6;
    const rows = 6;
    const fGrid = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        // Smooth diagonal ramp across the panel
        fGrid[r * cols + c] = Math.max(0, Math.min(10, (c + r - 3.3) * 2.1));
      }
    }
    const uGrid = Uint8Array.from(fGrid, (v) => Math.round(v));
    const panel = makeMockPanel(cols, rows, 30, 30, uGrid, fGrid);
    const built = buildPanelMultiMaterialParts(panel, filament, {
      segCols: 1,
      segRows: 1,
      connectorStyle: 'none',
    });
    const white = built.parts.find((p) => p.name === 'White')!;
    const { vertices, triangles } = white.mesh;

    // Count diagonal (neither dx=0 nor dy=0) edges on the z=0 front face
    let diagonalEdges = 0;
    for (let t = 0; t < triangles.length; t += 3) {
      const ids = [triangles[t], triangles[t + 1], triangles[t + 2]];
      for (let e = 0; e < 3; e++) {
        const a = ids[e];
        const b = ids[(e + 1) % 3];
        if (Math.abs(vertices[a * 3 + 2]) < 1e-4 && Math.abs(vertices[b * 3 + 2]) < 1e-4) {
          const dx = Math.abs(vertices[a * 3] - vertices[b * 3]);
          const dy = Math.abs(vertices[a * 3 + 1] - vertices[b * 3 + 1]);
          if (dx > 0.05 && dy > 0.05) diagonalEdges++;
        }
      }
    }
    expect(diagonalEdges).toBeGreaterThan(0);
  });

  it('produces closed positive-volume Black and White solids with ZERO overlap and exact total volume', () => {
    const cols = 12;
    const rows = 10;
    const w = 24;
    const h = 20;
    const grid = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        grid[r * cols + c] = (r + c) % 11; // 0..10 white steps
      }
    }

    const panel = makeMockPanel(cols, rows, w, h, grid);
    const built = buildPanelMultiMaterialParts(panel, filament, {
      sectionIndex: 0,
      sectionCount: 1,
      connectorStyle: 'none',
    });

    const black = built.parts.find((p) => p.name === 'Black')!;
    const white = built.parts.find((p) => p.name === 'White')!;
    expect(black).toBeDefined();
    expect(white).toBeDefined();
    expect(black.extruder).toBe(1);
    expect(white.extruder).toBe(2);

    const volBlack = computeSignedVolume(black.mesh);
    const volWhite = computeSignedVolume(white.mesh);
    const expectedTotalVol = w * h * (filament.baseLayers + filament.whiteLayers) * filament.layerHeightMm;

    expect(volBlack).toBeGreaterThan(0);
    expect(volWhite).toBeGreaterThan(0);
    // Zero-overlap exact volume partition proof
    expect(volBlack + volWhite).toBeCloseTo(expectedTotalVol, 1);
  });

  it('mirrors X horizontally in face-down mode so flipping face-up restores correct art', () => {
    const cols = 4;
    const rows = 2;
    const w = 40;
    const h = 20;
    const grid = new Uint8Array(cols * rows).fill(0);
    // Put white feature on LEFT edge (col 0) of source artwork
    grid[0] = 8;
    grid[1] = 8;
    grid[cols] = 8;
    grid[cols + 1] = 8;

    const panel = makeMockPanel(cols, rows, w, h, grid);
    const built = buildPanelMultiMaterialParts(panel, filament, {
      sectionIndex: 0,
      sectionCount: 1,
      connectorStyle: 'none',
    });
    const white = built.parts.find((p) => p.name === 'White')!;
    // In face-down print space, left-side feature maps to the RIGHT side
    let maxX = -Infinity;
    for (let i = 0; i < white.mesh.vertices.length; i += 3) {
      maxX = Math.max(maxX, white.mesh.vertices[i]);
    }
    expect(maxX).toBeCloseTo(40, 2);
  });

  it('carves back-recessed connector pockets when split into sections', () => {
    const cols = 20;
    const rows = 24;
    const w = 80;
    const h = 120;
    const grid = new Uint8Array(cols * rows).fill(5);
    const panel = makeMockPanel(cols, rows, w, h, grid);

    const noKeys = buildPanelMultiMaterialParts(panel, filament, {
      sectionIndex: 0,
      sectionCount: 2,
      connectorStyle: 'none',
    });
    const withKeys = buildPanelMultiMaterialParts(panel, filament, {
      sectionIndex: 0,
      sectionCount: 2,
      connectorStyle: 'back-keys',
    });

    expect(withKeys.pocketCount).toBeGreaterThanOrEqual(2);
    expect(withKeys.pocketDepthMm).toBeGreaterThanOrEqual(2.0);
    expect(withKeys.pocketFloorZMm).toBeGreaterThanOrEqual(
      filament.whiteLayers * filament.layerHeightMm + CONNECTOR_MIN_BLACK_FLOOR_MM - 1e-4
    );
    const blackWith = withKeys.parts.find((p) => p.name === 'Black')!;
    assertWatertightAndPositiveVolume(blackWith.mesh);
    const volNo = computeSignedVolume(noKeys.parts[0].mesh);
    const volYes = computeSignedVolume(blackWith.mesh);
    expect(volYes).toBeGreaterThan(volNo);
    let pocketFloorVerts = 0;
    for (let i = 2; i < blackWith.mesh.vertices.length; i += 3) {
      if (Math.abs(blackWith.mesh.vertices[i] - withKeys.pocketFloorZMm) < 1e-3) {
        pocketFloorVerts++;
      }
    }
    expect(pocketFloorVerts).toBeGreaterThan(0);
  });

  it('builds a strictly watertight bowtie connector key that fits inside the pocket depth', () => {
    const pocketLayers = getConnectorPocketDepthLayers(filament);
    const keyMesh = buildConnectorKeyMesh(pocketLayers * filament.layerHeightMm, 0.1);
    assertWatertightAndPositiveVolume(keyMesh);
  });

  it('computes 2D segment auto-tiling for oversized final wall sizes', () => {
    const plan = computePanelSections(660, 256, 256, 320, 0);
    expect(plan.segCols).toBe(2);
    expect(plan.segRows).toBe(3);
    expect(plan.sectionCount).toBe(6);
    expect(plan.sectionWidthMm).toBeLessThanOrEqual(240);
    expect(plan.sectionHeightMm).toBeLessThanOrEqual(240);
  });

  it('builds watertight simple voxel block', () => {
    const mesh = buildVoxelColumnMesh(
      10,
      10,
      2,
      2,
      0.2,
      new Uint8Array([0, 0, 0, 0]),
      new Uint8Array([2, 3, 1, 2])
    );
    expect(computeSignedVolume(mesh)).toBeCloseTo(5 * 5 * 0.2 * (2 + 3 + 1 + 2), 3);
  });
});

describe('Bambu Studio multi-material .3mf export', () => {
  it('writes externalized 3D/Objects, rels, UUIDs, slice_info, and Metadata/model_settings.config', async () => {
    const blackMesh = buildVoxelColumnMesh(10, 10, 2, 2, 0.2, new Uint8Array([2, 2, 0, 0]), new Uint8Array([5, 5, 5, 5]));
    const whiteMesh = buildVoxelColumnMesh(10, 10, 2, 2, 0.2, new Uint8Array([0, 0, 0, 0]), new Uint8Array([2, 2, 0, 0]));

    const blob = await generateMultiMaterial3mfBlob(
      [
        {
          name: 'panel_01',
          parts: [
            { name: 'Black', mesh: blackMesh, extruder: 1, colorHex: '#18181BFF' },
            { name: 'White', mesh: whiteMesh, extruder: 2, colorHex: '#F8F8FAFF' },
          ],
        },
      ],
      {
        title: 'Multi-Color Test',
        orientation: 'face-down',
        layerHeightMm: 0.2,
        baseLayers: 3,
        whiteLayers: 2,
        useGrayFilament: false,
        grayLayers: 0,
        profileName: 'Test',
      }
    );

    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(zip.file('[Content_Types].xml')).not.toBeNull();
    expect(zip.file('_rels/.rels')).not.toBeNull();
    expect(zip.file('3D/3dmodel.model')).not.toBeNull();
    expect(zip.file('3D/_rels/3dmodel.model.rels')).not.toBeNull();
    expect(zip.file('3D/Objects/object_1.model')).not.toBeNull();
    expect(zip.file('Metadata/model_settings.config')).not.toBeNull();
    expect(zip.file('Metadata/slice_info.config')).not.toBeNull();

    const modelXml = await zip.file('3D/3dmodel.model')!.async('string');
    expect(modelXml).toContain('requiredextensions="p"');
    expect(modelXml).toContain('xmlns:BambuStudio="http://schemas.bambulab.com/package/2021"');
    expect(modelXml).toContain('p:path="/3D/Objects/object_1.model"');
    expect(modelXml).toContain('<components>');

    const objXml = await zip.file('3D/Objects/object_1.model')!.async('string');
    expect(objXml).toContain('<mesh>');

    const configXml = await zip.file('Metadata/model_settings.config')!.async('string');
    expect(configXml).toContain('key="extruder" value="1"');
    expect(configXml).toContain('key="extruder" value="2"');
    expect(configXml).toContain('key="matrix"');
    expect(configXml).toContain('<assemble>');
  });

  it('keeps legacy generate3mfBlob working with model_settings.config', async () => {
    const mesh = buildHeightmapMesh(10, 10, 3, 3, new Float32Array(9).fill(1.2));
    const blob = await generate3mfBlob([{ name: 'test_panel', mesh }], {
      title: 'Legacy Test',
      layerHeightMm: 0.08,
      baseLayers: 6,
      whiteLayers: 10,
      useGrayFilament: false,
      grayLayers: 0,
      profileName: 'Test',
    });
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(zip.file('3D/3dmodel.model')).not.toBeNull();
    expect(zip.file('Metadata/model_settings.config')).not.toBeNull();
  });
});

describe('calibration swatch & math', () => {
  it('builds a multi-material calibration swatch', () => {
    const result = buildCalibrationSwatchMesh({
      layerHeightMm: 0.08,
      baseLayers: 6,
      whiteLayers: 10,
      useGrayFilament: false,
      grayLayers: 0,
    });
    expect(result.stepCount).toBe(11);
    expect(computeSignedVolume(result.mesh)).toBeGreaterThan(0);
  });

  it('computes monotonic Beer-Lambert curve and normalizes measured steps', () => {
    const curve = computeTheoreticalCurve({
      layerHeightMm: 0.08,
      whiteLayers: 10,
      whiteTDMm: 4.5,
      useGrayFilament: false,
      grayLayers: 0,
      grayTDMm: 2.5,
    });
    expect(curve.length).toBe(11);
    expect(luminanceToLayer(0, curve)).toBe(0);
    expect(luminanceToLayer(1, curve)).toBe(10);

    const resampled = resampleCurve(normalizeCurveMonotonic([0.05, 0.35, 0.32, 0.8, 0.96]), 9);
    expect(resampled.length).toBe(9);
  });

  it('preserves physical aspect ratio and center point in adjustCropBoxAspect', () => {
    const adjusted = adjustCropBoxAspect({ x: 0.2, y: 0.1, w: 0.25, h: 0.8 }, 1800, 780, 80, 240);
    expect((adjusted.w * 1800) / (adjusted.h * 780)).toBeCloseTo(80 / 240, 4);
    expect(adjusted.x + adjusted.w / 2).toBeCloseTo(0.325, 5);
  });

  it('compensates a strong 40% desk-lamp gradient using the white A4 paper reference', () => {
    const w = 240;
    const h = 120;
    const data = new Uint8ClampedArray(w * h * 4);
    const trueLinearSteps = [0.04, 0.16, 0.34, 0.56, 0.78, 0.92];
    const stepCount = trueLinearSteps.length;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Strong 40% left-to-right lamp gradient across the whole A4 sheet
        const lightFactor = 0.6 + 0.4 * (x / (w - 1));
        let baseLinear = 1.0; // White A4 paper background
        if (y >= 46 && y <= 74 && x >= 20 && x <= 220) {
          const sIdx = Math.min(stepCount - 1, Math.floor(((x - 20) / 200) * stepCount));
          baseLinear = trueLinearSteps[sIdx];
        }
        const srgb = Math.round(Math.max(0, Math.min(1, linearToSrgb(baseLinear * lightFactor))) * 255);
        const o = (y * w + x) * 4;
        data[o] = srgb;
        data[o + 1] = srgb;
        data[o + 2] = srgb;
        data[o + 3] = 255;
      }
    }

    const imgData = { width: w, height: h, data } as ImageData;
    const res = samplePhotoWithA4Reference(imgData, 36, 60, 204, 60, stepCount, 0.22);

    expect(res.lightingDriftPct).toBeGreaterThan(20);
    expect(res.curve.length).toBe(stepCount);
    for (let i = 0; i < stepCount; i++) {
      const expectedSrgb = linearToSrgb(trueLinearSteps[i]);
      expect(Math.abs(res.curve[i] - expectedSrgb)).toBeLessThan(0.05);
      if (i > 0) expect(res.curve[i]).toBeGreaterThanOrEqual(res.curve[i - 1]);
    }
  });
});

describe('project config JSON round-trip', () => {
  it('parses valid config with embedded image and custom character boxes', () => {
    const raw = JSON.stringify({
      version: 1,
      savedAt: '2026-12-28T00:00:00.000Z',
      imageDataUrl: 'data:image/png;base64,AAAA',
      layout: {
        panelCount: 2,
        panelWidthMm: 80,
        panelHeightMm: 240,
        gapMm: 10,
        plateWidthMm: 256,
        plateHeightMm: 256,
        sectionsPerPanel: 2,
        connectorStyle: 'back-keys',
        connectorClearanceMm: 0.15,
        mappingMode: 'boxes',
        imageScale: 1,
        imagePanX: 0,
        imagePanY: 0,
      },
      panels: [
        { id: 1, yOffsetMm: 15, heightMmOverride: null, cropBox: { x: 0.1, y: 0.05, w: 0.2, h: 0.8 } },
        { id: 2, yOffsetMm: -20, heightMmOverride: null, cropBox: { x: 0.4, y: 0.1, w: 0.2, h: 0.8 } },
      ],
      filament: {
        orientation: 'face-down',
        layerHeightMm: 0.08,
        baseLayers: 6,
        whiteLayers: 10,
        whiteTDMm: 4.5,
        useGrayFilament: false,
        grayLayers: 0,
        grayTDMm: 2.5,
        calibrationMode: 'td',
        measuredSteps: [],
        resolutionMm: 0.4,
        curveSmoothing: 2,
        dithering: 'none',
        profileName: 'Standard White PLA',
      },
      tone: {
        brightness: 0,
        contrast: 10,
        gamma: 1,
        blackCrush: 0,
        whiteClip: 0,
        smoothing: 0,
        invert: false,
      },
    });

    const parsed = parseProjectConfig(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.imageDataUrl).toBe('data:image/png;base64,AAAA');
    expect(parsed.panels[0].cropBox).toEqual({ x: 0.1, y: 0.05, w: 0.2, h: 0.8 });
    expect(parsed.layout.mappingMode).toBe('boxes');
    expect(parsed.filament.resolutionMm).toBe(0.4);
  });

  it('rejects malformed or incomplete config JSON', () => {
    expect(() => parseProjectConfig('{not-json')).toThrow();
    expect(() => parseProjectConfig(JSON.stringify({ version: 1 }))).toThrow();
  });
});

describe('SVG vectorization & smoothing', () => {
  it('extracts closed smoothed loops and outputs valid layered SVG', () => {
    const cols = 12;
    const rows = 12;
    const field = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const dist = Math.hypot(c - 5.5, r - 5.5);
        field[r * cols + c] = Math.max(0, Math.min(6, (4.2 - dist) * 2.5));
      }
    }

    const contours = extractContoursAtThreshold(field, cols, rows, 40, 40, 0.5, {
      smoothIterations: 2,
      simplifyToleranceMm: 0.08,
    });
    expect(contours.whitePolys.length).toBe(1);
    expect(contours.blackPolys.length).toBe(1);
    expect(contours.blackPolys[0].holes.length).toBe(1);

    const mockPanel: ProcessedPanel = {
      id: 1,
      widthMm: 40,
      heightMm: 40,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid: Uint8Array.from(field, (v) => Math.round(v)),
      floatLayerGrid: field,
      simulatedData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      sourceData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      layerMapData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      maxZMm: 1.0,
      baseZMm: 0.48,
      triangleCount: 0,
    };

    const svg = buildLayeredSvgString(mockPanel, {
      orientation: 'face-down',
      layerHeightMm: 0.08,
      initialLayerHeightMm: 0.08,
      variableLayerHeights: false,
      earlyLayerHeightMm: 0.06,
      backingLayerHeightMm: 0.2,
      baseLayers: 6,
      whiteLayers: 6,
      whiteTDMm: 4.5,
      useGrayFilament: false,
      grayLayers: 0,
      grayTDMm: 2.5,
      calibrationMode: 'td',
      measuredSteps: [],
      measuredGraySteps: [],
      resolutionMm: 0.4,
      curveSmoothing: 2,
      dithering: 'none',
      profileName: 'Test',
    });

    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('<path d="M');
    expect(svg).toContain('fill-rule="evenodd"');
  });
});

describe('Bambu Studio multi-plate .3mf export', () => {
  it('places each panel on its own dedicated plate plus connector keys plate', async () => {
    const bm = buildVoxelColumnMesh(20, 20, 2, 2, 0.2, new Uint8Array([2, 2, 0, 0]), new Uint8Array([5, 5, 5, 5]));
    const wm = buildVoxelColumnMesh(20, 20, 2, 2, 0.2, new Uint8Array([0, 0, 0, 0]), new Uint8Array([2, 2, 0, 0]));

    const { blob, plateCount } = await buildMultiPlateProject3mf(
      [
        {
          name: 'panel_01',
          widthMm: 20,
          heightMm: 20,
          parts: [
            { name: 'Black', mesh: bm, extruder: 1, colorHex: '#18181BFF' },
            { name: 'White', mesh: wm, extruder: 2, colorHex: '#F8F8FAFF' },
          ],
        },
        {
          name: 'panel_02',
          widthMm: 20,
          heightMm: 20,
          parts: [
            { name: 'Black', mesh: bm, extruder: 1, colorHex: '#18181BFF' },
            { name: 'White', mesh: wm, extruder: 2, colorHex: '#F8F8FAFF' },
          ],
        },
      ],
      {
        panelCount: 2,
        panelWidthMm: 80,
        panelHeightMm: 240,
        gapMm: 10,
        plateWidthMm: 256,
        plateHeightMm: 256,
        sectionsPerPanel: 0,
        connectorStyle: 'back-keys',
        connectorClearanceMm: 0.1,
        mappingMode: 'wall',
        imageScale: 1,
        imagePanX: 0,
        imagePanY: 0,
      },
      {
        orientation: 'face-down',
        layerHeightMm: 0.08,
        initialLayerHeightMm: 0.08,
        variableLayerHeights: false,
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
        curveSmoothing: 2,
        dithering: 'none',
        profileName: 'Test',
      },
      4
    );

    expect(plateCount).toBe(3);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const modelXml = await zip.file('3D/3dmodel.model')!.async('string');
    const configXml = await zip.file('Metadata/model_settings.config')!.async('string');

    // Verify Bambu Studio project namespace, version header, and printable flag
    expect(modelXml).toContain('xmlns:BambuStudio="http://schemas.bambulab.com/package/2021"');
    expect(modelXml).toContain('<metadata name="BambuStudio:3mfVersion">1</metadata>');
    expect(modelXml).toContain('printable="1"');

    // Verify project_settings.config has current Bambu Studio version & synchronized filament arrays
    const projRaw = await zip.file('Metadata/project_settings.config')!.async('string');
    const proj = JSON.parse(projRaw);
    expect(proj.version).toBe('02.09.02.65');
    expect(proj.from).toBe('project');
    expect(proj.filament_colour).toEqual(['#18181B', '#F8F8FA']);
    expect(proj.filament_type.length).toBe(2);
    expect(proj.filament_flow_ratio.length).toBe(2);
    expect(proj.sparse_infill_pattern).toBe('zig-zag');
    expect(proj.sparse_infill_density).toBe('100%');
    expect(Object.keys(proj).length).toBeGreaterThan(500);

    // Verify model_settings.config includes face_count & mesh_stat matching Bambu Studio 02.09
    expect(configXml).toContain('face_count=');
    expect(configXml).toContain('<mesh_stat face_count=');

    // Verify filament_sequence.json contains entries for all 3 plates
    const seq = JSON.parse(await zip.file('Metadata/filament_sequence.json')!.async('string'));
    expect(Object.keys(seq)).toEqual(['plate_1', 'plate_2', 'plate_3']);

    // Verify 3 distinct <plate> definitions
    expect((configXml.match(/<plate>/g) ?? []).length).toBe(3);
    expect(configXml).toContain('key="plater_id" value="1"');
    expect(configXml).toContain('key="plater_id" value="2"');
    expect(configXml).toContain('key="plater_id" value="3"');
    expect(configXml).toContain('key="plater_name" value="Connector_Keys"');

    // Verify every object_id in plates exists as an <object id="..."> in 3dmodel.model
    // And exactly 1 object per plate (2 panels + 1 merged Connector_Keys object = 3)
    const modelObjIds = new Set(Array.from(modelXml.matchAll(/<object id="(\d+)"/g)).map((m) => m[1]));
    const plateObjIds = Array.from(configXml.matchAll(/key="object_id" value="(\d+)"/g)).map((m) => m[1]);
    expect(plateObjIds.length).toBe(3);
    for (const id of plateObjIds) {
      expect(modelObjIds.has(id)).toBe(true);
    }

    // Verify distinct plate transforms exist in <build>
    const buildSection = modelXml.slice(modelXml.indexOf('<build'));
    const transforms = Array.from(buildSection.matchAll(/transform="([^"]+)"/g)).map((m) => m[1]);
    expect(new Set(transforms).size).toBe(3);
  });

  it('exports one multi-plate .3mf per character inside a zip', async () => {
    const bm = buildVoxelColumnMesh(20, 20, 2, 2, 0.2, new Uint8Array([2, 2, 0, 0]), new Uint8Array([5, 5, 5, 5]));
    const wm = buildVoxelColumnMesh(20, 20, 2, 2, 0.2, new Uint8Array([0, 0, 0, 0]), new Uint8Array([2, 2, 0, 0]));
    const seg = (name: string) => ({
      name,
      widthMm: 20,
      heightMm: 20,
      parts: [
        { name: 'Black', mesh: bm, extruder: 1 as const, colorHex: '#18181BFF' },
        { name: 'White', mesh: wm, extruder: 2 as const, colorHex: '#F8F8FAFF' },
      ],
    });
    const layout = {
      panelCount: 2,
      panelWidthMm: 80,
      panelHeightMm: 240,
      gapMm: 10,
      plateWidthMm: 256,
      plateHeightMm: 256,
      sectionsPerPanel: 0,
      connectorStyle: 'back-keys' as const,
      connectorClearanceMm: 0.1,
      mappingMode: 'wall' as const,
      imageScale: 1,
      imagePanX: 0,
      imagePanY: 0,
    };
    const filament = {
      orientation: 'face-down' as const,
      layerHeightMm: 0.08,
      initialLayerHeightMm: 0.08,
      variableLayerHeights: false,
      earlyLayerHeightMm: 0.06,
      backingLayerHeightMm: 0.2,
      baseLayers: 6,
      whiteLayers: 10,
      whiteTDMm: 4.5,
      useGrayFilament: false,
      grayLayers: 0,
      grayTDMm: 2.5,
      calibrationMode: 'td' as const,
      measuredSteps: [],
      measuredGraySteps: [],
      resolutionMm: 0.4,
      curveSmoothing: 2,
      dithering: 'none' as const,
      profileName: 'Test',
    };

    const zipBlob = await exportPerPanelMultiPlateZip(
      [
        { name: 'panel_01', segments: [seg('p1_s1'), seg('p1_s2')], keyCount: 2 },
        { name: 'panel_02', segments: [seg('p2_s1'), seg('p2_s2')], keyCount: 2 },
      ],
      [
        { id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: null },
        { id: 2, yOffsetMm: 0, heightMmOverride: null, cropBox: null },
      ],
      layout,
      filament
    );

    const outer = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    expect(outer.file('panel_01.3mf')).not.toBeNull();
    expect(outer.file('panel_02.3mf')).not.toBeNull();
    expect(outer.file('PRINT_INSTRUCTIONS.txt')).not.toBeNull();

    for (const fname of ['panel_01.3mf', 'panel_02.3mf']) {
      const inner = await JSZip.loadAsync(await outer.file(fname)!.async('arraybuffer'));
      const proj = JSON.parse(await inner.file('Metadata/project_settings.config')!.async('string'));
      const ms = await inner.file('Metadata/model_settings.config')!.async('string');
      expect(proj.version).toBe('02.09.02.65');
      expect(proj.sparse_infill_pattern).toBe('zig-zag');
      expect((ms.match(/<plate>/g) ?? []).length).toBe(3); // 2 segments + 1 Connector_Keys plate
      expect(ms).toContain('key="plater_name" value="Connector_Keys"');
    }
  });
});

describe('First layer height, variable layer schedule, and A4 dynamic-range mapping', () => {
  const realMeasuredCurve = [0.28, 0.28, 0.55, 0.64, 0.70, 0.75, 0.78, 0.79, 0.81, 0.82, 0.82];

  it('locks initial_layer_print_height in Metadata/project_settings.config', async () => {
    const bm = buildVoxelColumnMesh(20, 20, 2, 2, 0.08, new Uint8Array([0, 0, 0, 0]), new Uint8Array([2, 2, 2, 2]));
    const blob = await generateMultiMaterial3mfBlob(
      [{ name: 'swatch', parts: [{ name: 'Black', mesh: bm, extruder: 1, colorHex: '#18181BFF' }] }],
      {
        title: 'Test Swatch',
        orientation: 'face-down',
        layerHeightMm: 0.08,
        initialLayerHeightMm: 0.06,
        variableLayerHeights: true,
        earlyLayerHeightMm: 0.06,
        backingLayerHeightMm: 0.2,
        baseLayers: 6,
        whiteLayers: 10,
        useGrayFilament: false,
        grayLayers: 0,
        profileName: 'Test',
      }
    );
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const ps = JSON.parse(await zip.file('Metadata/project_settings.config')!.async('string'));
    expect(ps.initial_layer_print_height).toBe('0.06');
    expect(ps.layer_height).toBe('0.08');
    expect(ps.min_layer_height).toEqual(['0.06']);
    expect(ps.initial_layer_speed).toEqual(['22', '22']);
    expect(ps.initial_layer_infill_speed).toEqual(['35', '35']);
    expect(ps.initial_layer_acceleration).toEqual(['300', '300']);
    expect(ps.initial_layer_flow_ratio).toBe('1.04');
    expect(ps.elefant_foot_compensation).toBe('0.05');
    expect(ps.hot_plate_temp_initial_layer).toEqual(['60', '60']);
    expect(ps.hot_plate_temp).toEqual(['55', '55']);
    expect(ps.precise_z_height).toBe('0');
    expect(ps.different_settings_to_system[0]).toContain('initial_layer_print_height');
    expect(ps.different_settings_to_system[0]).toContain('initial_layer_speed');
    expect(ps.different_settings_to_system[0]).toContain('initial_layer_infill_speed');
    expect(ps.different_settings_to_system[0]).toContain('layer_height');
    expect(ps.different_settings_to_system[ps.different_settings_to_system.length - 1]).toContain('min_layer_height');
    expect(ps.nozzle_temperature_range_high.length).toBe(2);
    expect(ps.flush_volumes_matrix.length).toBe(4);
  });

  it('maps artwork [0..1] cleanly across real A4-measured [0.28..0.82] dynamic range', () => {
    expect(luminanceToLayer(0, realMeasuredCurve)).toBe(0);
    expect(luminanceToLayer(1, realMeasuredCurve)).toBe(realMeasuredCurve.length - 1);
    // Mid-gray artwork (0.5) maps to target = 0.28 + 0.5 * (0.82 - 0.28) = 0.55 -> exact Step 2!
    expect(luminanceToLayer(0.5, realMeasuredCurve)).toBe(2);
    expect(luminanceToContinuousLayer(0.5, realMeasuredCurve)).toBeCloseTo(2, 4);
    // Dark shadow artwork (0.2) is NOT crushed to 0 (target = 0.388, between 0.28 and 0.55)
    expect(luminanceToContinuousLayer(0.2, realMeasuredCurve)).toBeGreaterThan(1.0);
    expect(luminanceToContinuousLayer(0.2, realMeasuredCurve)).toBeLessThan(2.0);
  });

  it('builds exact variable layer-height Z coordinates for panels and calibration swatches', () => {
    const varFilament: FilamentConfig = {
      orientation: 'face-down',
      layerHeightMm: 0.1,
      initialLayerHeightMm: 0.06,
      variableLayerHeights: true,
      earlyLayerHeightMm: 0.06,
      backingLayerHeightMm: 0.2,
      baseLayers: 4,
      whiteLayers: 6,
      whiteTDMm: 2.0,
      useGrayFilament: false,
      grayLayers: 0,
      grayTDMm: 2.5,
      calibrationMode: 'td',
      measuredSteps: [],
      measuredGraySteps: [],
      resolutionMm: 1.0,
      curveSmoothing: 0,
      dithering: 'none',
      profileName: 'VarTest',
    };
    const schedule = getLayerHeightSchedule(varFilament);
    // Step 0=0, L1=0.06, L2=0.12, L3=0.18, L4=0.24, L5=0.34, L6=0.44
    expect(schedule.detailZBoundaries).toEqual([0, 0.06, 0.12, 0.18, 0.24, 0.34, 0.44]);
    // Backing: 4 * 0.20 = 0.80 -> total = 1.24 mm
    expect(schedule.backingZMm).toBeCloseTo(0.8, 4);
    expect(schedule.totalZMm).toBeCloseTo(1.24, 4);

    // Swatch mesh uses exact schedule.allZLevels
    const swatch = buildCalibrationSwatchParts(varFilament);
    const whitePart = swatch.parts.find((p) => p.name === 'White')!;
    const whiteZs = new Set<number>();
    for (let i = 2; i < whitePart.mesh.vertices.length; i += 3) {
      whiteZs.add(Number(whitePart.mesh.vertices[i].toFixed(4)));
    }
    expect(whiteZs.has(0.06)).toBe(true);
    expect(whiteZs.has(0.12)).toBe(true);
    expect(whiteZs.has(0.44)).toBe(true);
    expect(Math.max(...whiteZs)).toBeCloseTo(0.44, 4);

    // Panel multi-material parts also match exact totalZMm and watertightness
    const cols = 4;
    const rows = 4;
    const grid = new Uint8Array([
      0, 0, 1, 2,
      0, 6, 6, 2,
      3, 6, 6, 4,
      0, 3, 4, 5,
    ]);
    const mockPanel: ProcessedPanel = {
      id: 1,
      widthMm: 20,
      heightMm: 20,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid: grid,
      floatLayerGrid: Float32Array.from(grid),
      simulatedData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      sourceData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      layerMapData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      maxZMm: schedule.totalZMm,
      baseZMm: schedule.backingZMm,
      triangleCount: 0,
    };
    const panelBuilt = buildPanelMultiMaterialParts(mockPanel, varFilament, { connectorStyle: 'none' });
    const blackPart = panelBuilt.parts.find((p) => p.name === 'Black')!;
    const whitePanelPart = panelBuilt.parts.find((p) => p.name === 'White')!;
    const blackZs = new Set<number>();
    const whitePanelZs = new Set<number>();
    for (let i = 2; i < blackPart.mesh.vertices.length; i += 3) {
      blackZs.add(Number(blackPart.mesh.vertices[i].toFixed(4)));
    }
    for (let i = 2; i < whitePanelPart.mesh.vertices.length; i += 3) {
      whitePanelZs.add(Number(whitePanelPart.mesh.vertices[i].toFixed(4)));
    }
    expect(Math.max(...blackZs)).toBeCloseTo(1.24, 4);
    expect(whitePanelZs.has(0.06)).toBe(true);
    expect(whitePanelZs.has(0.12)).toBe(true);
    expect(whitePanelZs.has(0.44)).toBe(true);
    expect(computeSignedVolume(blackPart.mesh)).toBeGreaterThan(0);
    expect(computeSignedVolume(whitePanelPart.mesh)).toBeGreaterThan(0);
    expect(computeSignedVolume(blackPart.mesh) + computeSignedVolume(whitePanelPart.mesh)).toBeCloseTo(20 * 20 * 1.24, 1);
  });

  it('embeds Metadata/layer_config_ranges.xml in swatches and multi-plate panels when variableLayerHeights is on', async () => {
    const varFilament: FilamentConfig = {
      orientation: 'face-down',
      layerHeightMm: 0.08,
      initialLayerHeightMm: 0.08,
      variableLayerHeights: true,
      earlyLayerHeightMm: 0.06,
      backingLayerHeightMm: 0.2,
      baseLayers: 6,
      whiteLayers: 8,
      whiteTDMm: 2.0,
      useGrayFilament: false,
      grayLayers: 0,
      grayTDMm: 2.5,
      calibrationMode: 'td',
      measuredSteps: [],
      measuredGraySteps: [],
      resolutionMm: 1.0,
      curveSmoothing: 0,
      dithering: 'none',
      profileName: 'VarTest',
    };

    // 1. Calibration swatch (1 object -> id="1")
    const swatch = buildCalibrationSwatchParts(varFilament);
    const swatchBlob = await generateMultiMaterial3mfBlob(
      [{ name: 'calibration_swatch', parts: swatch.parts }],
      {
        title: 'Calibration Swatch',
        orientation: varFilament.orientation,
        layerHeightMm: varFilament.layerHeightMm,
        initialLayerHeightMm: varFilament.initialLayerHeightMm,
        variableLayerHeights: true,
        earlyLayerHeightMm: varFilament.earlyLayerHeightMm,
        backingLayerHeightMm: varFilament.backingLayerHeightMm,
        baseLayers: varFilament.baseLayers,
        whiteLayers: varFilament.whiteLayers,
        useGrayFilament: false,
        grayLayers: 0,
        profileName: 'Test',
      }
    );
    const swatchZip = await JSZip.loadAsync(await swatchBlob.arrayBuffer());
    const swatchRanges = await swatchZip.file('Metadata/layer_config_ranges.xml')?.async('string');
    expect(swatchRanges).toBeTruthy();
    expect(swatchRanges).toContain('<object id="1">');
    expect(swatchRanges).not.toContain('<object id="2">');
    // L1=0.08 (handled by initial_layer_print_height), L2-4=0.06 -> [0.08..0.26], L5-8=0.08 -> [0.26..0.58], backing 6x0.2 -> [0.58..1.78]
    expect(swatchRanges).toContain('min_z="0.08" max_z="0.26"');
    expect(swatchRanges).toContain('<option opt_key="layer_height">0.06</option>');
    expect(swatchRanges).toContain('min_z="0.58" max_z="1.78"');
    expect(swatchRanges).toContain('<option opt_key="layer_height">0.2</option>');

    // 2. Multi-plate panel .3mf (2 panels -> id="1", id="2"; Connector_Keys -> skipped id="3")
    const bm = buildVoxelColumnMesh(20, 20, 2, 2, 0.08, new Uint8Array([2, 2, 0, 0]), new Uint8Array([5, 5, 5, 5]));
    const wm = buildVoxelColumnMesh(20, 20, 2, 2, 0.08, new Uint8Array([0, 0, 0, 0]), new Uint8Array([2, 2, 0, 0]));
    const { blob: mpBlob } = await buildMultiPlateProject3mf(
      [
        {
          name: 'panel_01_s1',
          widthMm: 20,
          heightMm: 20,
          parts: [
            { name: 'Black', mesh: bm, extruder: 1, colorHex: '#18181BFF' },
            { name: 'White', mesh: wm, extruder: 2, colorHex: '#F8F8FAFF' },
          ],
        },
        {
          name: 'panel_01_s2',
          widthMm: 20,
          heightMm: 20,
          parts: [
            { name: 'Black', mesh: bm, extruder: 1, colorHex: '#18181BFF' },
            { name: 'White', mesh: wm, extruder: 2, colorHex: '#F8F8FAFF' },
          ],
        },
      ],
      {
        panelCount: 1,
        panelWidthMm: 80,
        panelHeightMm: 240,
        gapMm: 10,
        plateWidthMm: 256,
        plateHeightMm: 256,
        sectionsPerPanel: 2,
        connectorStyle: 'back-keys',
        connectorClearanceMm: 0.1,
        mappingMode: 'wall',
        imageScale: 1,
        imagePanX: 0,
        imagePanY: 0,
      },
      varFilament,
      4
    );
    const mpZip = await JSZip.loadAsync(await mpBlob.arrayBuffer());
    const mpRanges = await mpZip.file('Metadata/layer_config_ranges.xml')?.async('string');
    expect(mpRanges).toBeTruthy();
    expect(mpRanges).toContain('<object id="1">');
    expect(mpRanges).toContain('<object id="2">');
    expect(mpRanges).not.toContain('<object id="3">');

    // 3. When variableLayerHeights is false, Metadata/layer_config_ranges.xml is omitted
    const uniformBlob = await generateMultiMaterial3mfBlob(
      [{ name: 'swatch', parts: swatch.parts }],
      {
        title: 'Uniform Swatch',
        orientation: 'face-down',
        layerHeightMm: 0.08,
        initialLayerHeightMm: 0.08,
        variableLayerHeights: false,
        baseLayers: 6,
        whiteLayers: 8,
        useGrayFilament: false,
        grayLayers: 0,
        profileName: 'Test',
      }
    );
    const uniformZip = await JSZip.loadAsync(await uniformBlob.arrayBuffer());
    expect(uniformZip.file('Metadata/layer_config_ranges.xml')).toBeNull();
  });
});

describe('White-on-Gray calibration & 3-color dual-backing .3mf export', () => {
  const realBlackCurve = [0.22, 0.39, 0.52, 0.61, 0.66, 0.73, 0.76, 0.78, 0.81, 0.83, 0.84];
  const realGrayCurve = [0.48, 0.56, 0.63, 0.69, 0.72, 0.77, 0.79, 0.80, 0.82, 0.83, 0.84];

  const dualFilament: FilamentConfig = {
    orientation: 'face-down',
    layerHeightMm: 0.08,
    initialLayerHeightMm: 0.08,
    variableLayerHeights: true,
    earlyLayerHeightMm: 0.06,
    backingLayerHeightMm: 0.2,
    baseLayers: 6,
    whiteLayers: 10,
    whiteTDMm: 2.0,
    useGrayFilament: true,
    grayLayers: 0,
    grayTDMm: 2.5,
    calibrationMode: 'measured',
    measuredSteps: realBlackCurve,
    measuredGraySteps: realGrayCurve,
    resolutionMm: 1.0,
    curveSmoothing: 0,
    dithering: 'none',
    profileName: 'DualTest',
  };

  it('merges and sorts White-on-Black and White-on-Gray ramps and picks intermediate tones', () => {
    const palette = buildDualBackingPalette(dualFilament);
    // 11 black-backed + 10 gray-backed (0..9) = 21 tones
    expect(palette.length).toBe(21);
    for (let i = 1; i < palette.length; i++) {
      expect(palette[i].brightness).toBeGreaterThanOrEqual(palette[i - 1].brightness);
    }
    expect(palette[0].backing).toBe('black');
    expect(palette[0].brightness).toBeCloseTo(0.22, 4);
    expect(palette[palette.length - 1].brightness).toBeCloseTo(0.84, 4);

    // target = 0.22 + 0.42 * (0.84 - 0.22) = 0.4804 -> exact 0W on Gray (0.48)!
    const picked = luminanceToPaletteEntry(0.42, palette);
    expect(picked.backing).toBe('gray');
    expect(picked.whiteLayers).toBe(0);
  });

  it('builds Gray+White calibration swatch and syncs 3-filament Bambu project_settings', async () => {
    const swatch = buildCalibrationSwatchParts(dualFilament, 'gray');
    expect(swatch.parts.find((p) => p.name === 'Gray')?.extruder).toBe(3);
    expect(swatch.parts.find((p) => p.name === 'White')?.extruder).toBe(2);

    const blob = await generateMultiMaterial3mfBlob(
      [
        {
          name: 'calibration_swatch_gray',
          parts: swatch.parts,
          plateIndex: 1,
          plateName: 'Calibration_White_on_Gray',
          widthMm: swatch.widthMm,
          heightMm: swatch.heightMm,
        },
      ],
      {
        title: 'White on Gray Swatch',
        orientation: 'face-down',
        layerHeightMm: 0.08,
        initialLayerHeightMm: 0.08,
        variableLayerHeights: true,
        earlyLayerHeightMm: 0.06,
        backingLayerHeightMm: 0.2,
        baseLayers: 6,
        whiteLayers: 10,
        useGrayFilament: true,
        grayLayers: 0,
        profileName: 'DualTest',
      },
      { plateWidthMm: 256, plateHeightMm: 256 }
    );
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const ps = JSON.parse(await zip.file('Metadata/project_settings.config')!.async('string'));
    expect(ps.filament_colour.length).toBe(3);
    expect(ps.flush_volumes_matrix.length).toBe(9);
    expect(ps.flush_volumes_vector.length).toBe(6);
    expect(ps.different_settings_to_system.length).toBe(5);
    expect(ps.inherits_group.length).toBe(5);
    expect(ps.nozzle_temperature_range_high.length).toBe(3);
  });

  it('builds zero-overlap 3-color (Black/White/Gray) panel solids with exact total volume', () => {
    const schedule = getLayerHeightSchedule(dualFilament);
    const cols = 4;
    const rows = 4;
    const layerGrid = new Uint8Array([
      0, 2, 4, 6,
      0, 1, 3, 5,
      8, 9, 10, 0,
      2, 4, 6, 8,
    ]);
    const backingGrid = new Uint8Array([
      0, 0, 0, 0,
      1, 1, 1, 1,
      0, 0, 0, 1,
      1, 1, 0, 0,
    ]);
    const mockPanel: ProcessedPanel = {
      id: 1,
      widthMm: 20,
      heightMm: 20,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid,
      floatLayerGrid: Float32Array.from(layerGrid),
      backingGrid,
      simulatedData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      sourceData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      layerMapData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      maxZMm: schedule.totalZMm,
      baseZMm: schedule.backingZMm,
      triangleCount: 0,
    };

    const built = buildPanelMultiMaterialParts(mockPanel, dualFilament, { connectorStyle: 'none' });
    const black = built.parts.find((p) => p.name === 'Black');
    const white = built.parts.find((p) => p.name === 'White');
    const gray = built.parts.find((p) => p.name === 'Gray');
    expect(black?.extruder).toBe(1);
    expect(white?.extruder).toBe(2);
    expect(gray?.extruder).toBe(3);

    const vol = computeSignedVolume(black!.mesh) + computeSignedVolume(white!.mesh) + computeSignedVolume(gray!.mesh);
    expect(vol).toBeCloseTo(20 * 20 * schedule.totalZMm, 1);
  });

  it('builds arbitrary (foreground, background) swatches and theoretical curves', () => {
    const swatch = buildCalibrationSwatchParts(dualFilament, { foreground: 'gray', background: 'black' });
    expect(swatch.parts.find((p) => p.name === 'Gray')?.extruder).toBe(3);
    expect(swatch.parts.find((p) => p.name === 'Black')?.extruder).toBe(1);

    const asc = computeTheoreticalPairCurve(dualFilament, 'white', 'black');
    const desc = computeTheoreticalPairCurve(dualFilament, 'black', 'white');
    expect(asc[asc.length - 1]).toBeGreaterThan(asc[0]);
    expect(desc[desc.length - 1]).toBeLessThan(desc[0]);
  });

  it('merges 3 active palettes (W/Black, W/Gray, G/Black) and builds mixed fgGrid/bgGrid 3-color solids', () => {
    const grayOnBlack = [0.22, 0.27, 0.31, 0.35, 0.38, 0.41, 0.43, 0.45, 0.46, 0.47, 0.48];
    const triFilament: FilamentConfig = {
      ...dualFilament,
      measuredGrayOnBlackSteps: grayOnBlack,
      activeRamps: ['white-on-black', 'white-on-gray', 'gray-on-black'],
      calibratedRamps: {
        'white-on-black': realBlackCurve,
        'white-on-gray': realGrayCurve,
        'gray-on-black': grayOnBlack,
      },
    };
    const palette = buildDualBackingPalette(triFilament);
    // 11 (W/Black) + 10 (W/Gray, max omitted) + 11 (G/Black) = 32 tones
    expect(palette.length).toBe(32);

    // Dark gray (~31%) -> target = 0.22 + 0.145 * 0.62 = 0.3099 -> Gray on Black!
    const darkPick = luminanceToPaletteEntry(0.145, palette);
    expect(darkPick.pairKey).toBe('gray-on-black');
    expect(darkPick.foreground).toBe('gray');
    expect(darkPick.background).toBe('black');

    // Midtone (~48%) -> Gray/White transition
    const midPick = luminanceToPaletteEntry(0.42, palette);
    expect(midPick.brightness).toBeCloseTo(0.48, 2);

    // Mixed fgGrid/bgGrid panel: white-on-black, white-on-gray, gray-on-black pixels together
    const schedule = getLayerHeightSchedule(triFilament);
    const cols = 4;
    const rows = 4;
    const layerGrid = new Uint8Array([
      0, 2, 4, 6,
      1, 2, 3, 4,
      2, 4, 6, 8,
      0, 3, 5, 7,
    ]);
    const fgGrid = new Uint8Array([
      2, 2, 2, 2, // white
      1, 1, 1, 1, // gray
      2, 2, 2, 2, // white
      1, 1, 2, 2, // gray / white
    ]);
    const bgGrid = new Uint8Array([
      0, 0, 0, 0, // black
      0, 0, 0, 0, // black
      1, 1, 1, 1, // gray
      0, 0, 1, 0, // black / gray
    ]);
    const mockPanel: ProcessedPanel = {
      id: 1,
      widthMm: 20,
      heightMm: 20,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid,
      floatLayerGrid: Float32Array.from(layerGrid),
      fgGrid,
      bgGrid,
      simulatedData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      sourceData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      layerMapData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      maxZMm: schedule.totalZMm,
      baseZMm: schedule.backingZMm,
      triangleCount: 0,
    };

    const built = buildPanelMultiMaterialParts(mockPanel, triFilament, { connectorStyle: 'none' });
    const black = built.parts.find((p) => p.name === 'Black');
    const white = built.parts.find((p) => p.name === 'White');
    const gray = built.parts.find((p) => p.name === 'Gray');
    expect(black?.extruder).toBe(1);
    expect(white?.extruder).toBe(2);
    expect(gray?.extruder).toBe(3);

    const vol = computeSignedVolume(black!.mesh) + computeSignedVolume(white!.mesh) + computeSignedVolume(gray!.mesh);
    expect(vol).toBeCloseTo(20 * 20 * schedule.totalZMm, 1);
  });

  it('round-trips saved palettes via JSON export/import and rejects invalid JSON', () => {
    const profile = {
      name: 'Matte PLA Tri-Ramp',
      layerHeightMm: 0.08,
      initialLayerHeightMm: 0.08,
      variableLayerHeights: true,
      earlyLayerHeightMm: 0.06,
      backingLayerHeightMm: 0.2,
      whiteLayers: 10,
      whiteTDMm: 2.0,
      measuredSteps: realBlackCurve,
      measuredGraySteps: realGrayCurve,
      calibratedRamps: {
        'white-on-black': realBlackCurve,
        'white-on-gray': realGrayCurve,
      },
      activeRamps: ['white-on-black' as const, 'white-on-gray' as const],
      calibrationMode: 'measured' as const,
      updatedAt: 1700000000000,
    };
    const json = buildPaletteJson(profile);
    const parsed = parsePaletteJson(json);
    expect(parsed.name).toBe('Matte PLA Tri-Ramp');
    expect(parsed.initialLayerHeightMm).toBe(0.08);
    expect(parsed.variableLayerHeights).toBe(true);
    expect(parsed.earlyLayerHeightMm).toBe(0.06);
    expect(parsed.backingLayerHeightMm).toBe(0.2);
    expect(parsed.activeRamps).toEqual(['white-on-black', 'white-on-gray']);
    expect(parsed.calibratedRamps?.['white-on-gray']).toEqual(realGrayCurve);

    expect(() => parsePaletteJson('{bad')).toThrow();
    expect(() => parsePaletteJson(JSON.stringify({ name: '' }))).toThrow();
  });

  it('exports 3-color multi-palette 2x3 multi-plate .3mf with variable layer heights and matching connector key thickness', async () => {
    const triVarFilament: FilamentConfig = {
      orientation: 'face-down',
      layerHeightMm: 0.08,
      initialLayerHeightMm: 0.08,
      variableLayerHeights: true,
      earlyLayerHeightMm: 0.06,
      backingLayerHeightMm: 0.2,
      baseLayers: 6,
      whiteLayers: 10,
      whiteTDMm: 4.5,
      useGrayFilament: true,
      grayLayers: 3,
      grayTDMm: 2.5,
      calibrationMode: 'measured',
      measuredSteps: realBlackCurve,
      measuredGraySteps: realGrayCurve,
      calibratedRamps: {
        'white-on-black': realBlackCurve,
        'white-on-gray': realGrayCurve,
      },
      activeRamps: ['white-on-black', 'white-on-gray'],
      resolutionMm: 0.4,
      curveSmoothing: 0,
      dithering: 'none',
      profileName: 'WhiteOnGray',
    };

    const schedule = getLayerHeightSchedule(triVarFilament);
    const cols = 8;
    const rows = 12;
    const layerGrid = new Uint8Array(cols * rows);
    const fgGrid = new Uint8Array(cols * rows);
    const bgGrid = new Uint8Array(cols * rows);
    for (let i = 0; i < cols * rows; i++) {
      layerGrid[i] = i % 10;
      fgGrid[i] = 2; // white
      bgGrid[i] = i % 2 === 0 ? 0 : 1; // alternate black / gray backing
    }
    const mockPanel: ProcessedPanel = {
      id: 1,
      widthMm: 283,
      heightMm: 655,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid,
      floatLayerGrid: Float32Array.from(layerGrid),
      fgGrid,
      bgGrid,
      simulatedData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      sourceData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      layerMapData: { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData,
      maxZMm: schedule.totalZMm,
      baseZMm: schedule.backingZMm,
      triangleCount: 0,
    };

    const layout: LayoutConfig = {
      panelCount: 1,
      panelWidthMm: 283,
      panelHeightMm: 655,
      gapMm: 10,
      plateWidthMm: 256,
      plateHeightMm: 256,
      sectionsPerPanel: 0,
      connectorStyle: 'back-keys',
      connectorClearanceMm: 0.1,
      mappingMode: 'boxes',
      imageScale: 1,
      imagePanX: 0,
      imagePanY: 0,
    };

    const segments = [];
    for (let sr = 0; sr < 3; sr++) {
      for (let sc = 0; sc < 2; sc++) {
        const built = buildPanelMultiMaterialParts(mockPanel, triVarFilament, {
          segCol: sc,
          segRow: sr,
          segCols: 2,
          segRows: 3,
          connectorStyle: 'back-keys',
          connectorClearanceMm: 0.1,
        });
        segments.push({
          name: `panel_01_r${sr + 1}c${sc + 1}`,
          plateName: `panel_01_r${sr + 1}c${sc + 1}`,
          widthMm: built.sectionWidthMm,
          heightMm: built.sectionHeightMm,
          parts: built.parts,
        });
      }
    }

    const { blob, plateCount } = await buildMultiPlateProject3mf(segments, layout, triVarFilament, 12);
    expect(plateCount).toBe(7);

    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const ps = JSON.parse(await zip.file('Metadata/project_settings.config')!.async('string'));
    expect(ps.filament_colour.length).toBe(3);
    expect(ps.nozzle_temperature_range_high.length).toBe(3);
    expect(ps.flush_volumes_matrix.length).toBe(9);
    expect(ps.precise_z_height).toBe('0');
    expect(ps.initial_layer_print_height).toBe('0.08');
    expect(ps.different_settings_to_system[0]).toContain('initial_layer_print_height');
    expect(ps.different_settings_to_system[0]).toContain('layer_height');

    const rangesXml = await zip.file('Metadata/layer_config_ranges.xml')!.async('string');
    for (let id = 1; id <= 6; id++) {
      expect(rangesXml).toContain(`<object id="${id}">`);
    }
    expect(rangesXml).not.toContain('<object id="7">');

    // Connector_Keys mesh max Z must match variable-backing pocketDepthMm (1.0 mm = backingZ - 1 layer), not fixed 0.40 mm
    const keysXml = await zip.file('3D/Objects/object_7.model')!.async('string');
    const zMatches = [...keysXml.matchAll(/\sz="([^"]+)"/g)].map((m) => parseFloat(m[1]));
    expect(zMatches.length).toBeGreaterThan(0);
    expect(Math.max(...zMatches)).toBeCloseTo(
      DEFAULT_CONNECTOR_POCKET_DEPTH_MM + DEFAULT_CONNECTOR_PROUD_MM,
      3
    );
  });
});

describe('Connectors v2: compliant wedge, draw, V-registration, elephant-foot & test coupon', () => {
  const baseFilament: FilamentConfig = {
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
    resolutionMm: 1.0,
    curveSmoothing: 0,
    dithering: 'none',
    profileName: 'ConnectorsV2Test',
  };

  const baseLayout: LayoutConfig = {
    panelCount: 2,
    panelWidthMm: 80,
    panelHeightMm: 120,
    gapMm: 10,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 2,
    connectorStyle: 'back-keys',
    connectorClearanceMm: 0.1,
    connectorDrawMm: 0.15,
    connectorRibHeightMm: 3.0,
    connectorElephantFootMm: 0.15,
    mappingMode: 'wall',
    imageScale: 1,
    imagePanX: 0,
    imagePanY: 0,
  };

  const makeFixturePanel = (widthMm: number, heightMm: number, withGray = false): ProcessedPanel => {
    const cols = 9;
    const rows = 13;
    const layerGrid = new Uint8Array(cols * rows);
    const floatLayerGrid = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const val = Math.max(0, Math.min(10, Math.round(((c + r) / (cols + rows - 2)) * 10)));
        layerGrid[idx] = val;
        floatLayerGrid[idx] = ((c + r) / (cols + rows - 2)) * 10;
      }
    }
    const empty = { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData;
    const schedule = getLayerHeightSchedule(baseFilament);
    const panel: ProcessedPanel = {
      id: 1,
      widthMm,
      heightMm,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid,
      floatLayerGrid,
      simulatedData: empty,
      sourceData: empty,
      layerMapData: empty,
      maxZMm: schedule.totalZMm,
      baseZMm: schedule.backingZMm,
      triangleCount: 0,
    };
    if (withGray) {
      const fgGrid = new Uint8Array(cols * rows);
      const bgGrid = new Uint8Array(cols * rows);
      for (let i = 0; i < cols * rows; i++) {
        fgGrid[i] = 2;
        bgGrid[i] = i % 2 === 0 ? 0 : 1;
      }
      panel.fgGrid = fgGrid;
      panel.bgGrid = bgGrid;
    }
    return panel;
  };

  const getMaxPocketEndDistance = (mesh: MeshData, totalZ: number, seamSide: 'bot' | 'top', sectionH: number): number => {
    const { vertices } = mesh;
    let maxDist = 0;
    for (let i = 0; i < vertices.length; i += 3) {
      const y = vertices[i + 1];
      const z = vertices[i + 2];
      if (Math.abs(z - totalZ) > 0.01) continue;
      if (seamSide === 'bot' && y > 5 && y < 20) {
        maxDist = Math.max(maxDist, y);
      } else if (seamSide === 'top' && y < sectionH - 5 && y > sectionH - 20) {
        maxDist = Math.max(maxDist, sectionH - y);
      }
    }
    return maxDist;
  };

  const getPocketHalfWidthAtMouth = (mesh: MeshData, totalZ: number, pocketCenterX: number, seamY: number, dirY: number): number => {
    const { vertices } = mesh;
    let best = 0;
    for (let i = 0; i < vertices.length; i += 3) {
      const x = vertices[i];
      const y = vertices[i + 1];
      const z = vertices[i + 2];
      if (Math.abs(z - totalZ) > 0.01) continue;
      const u = (y - seamY) * dirY;
      if (u >= 0.8 && u <= 1.6 && Math.abs(x - pocketCenterX) < 5.0) {
        best = Math.max(best, Math.abs(x - pocketCenterX));
      }
    }
    return best;
  };

  it('increases locking-flank separation between mating pockets by exact connectorDrawMm', () => {
    const panel = makeFixturePanel(80, 120);
    const schedule = getLayerHeightSchedule(baseFilament);
    const measureSpan = (drawMm: number) => {
      const topHalf = buildPanelMultiMaterialParts(panel, baseFilament, {
        segCol: 0,
        segRow: 0,
        segCols: 1,
        segRows: 2,
        connectorStyle: 'back-keys',
        connectorDrawMm: drawMm,
      });
      const botHalf = buildPanelMultiMaterialParts(panel, baseFilament, {
        segCol: 0,
        segRow: 1,
        segCols: 1,
        segRows: 2,
        connectorStyle: 'back-keys',
        connectorDrawMm: drawMm,
      });
      const blackA = topHalf.parts.find((p) => p.name === 'Black')!.mesh;
      const blackB = botHalf.parts.find((p) => p.name === 'Black')!.mesh;
      return (
        getMaxPocketEndDistance(blackA, schedule.totalZMm, 'bot', topHalf.sectionHeightMm) +
        getMaxPocketEndDistance(blackB, schedule.totalZMm, 'top', botHalf.sectionHeightMm)
      );
    };

    const span0 = measureSpan(0);
    const span15 = measureSpan(0.15);
    const span25 = measureSpan(0.25);
    expect(span15 - span0).toBeCloseTo(0.15, 3);
    expect(span25 - span0).toBeCloseTo(0.25, 3);
  });

  it('maintains positive interference, non-bottoming seating, and safe PLA strain across coupon variants', () => {
    const pocketDepthMm = DEFAULT_CONNECTOR_POCKET_DEPTH_MM;
    const keyTotalHeightMm = pocketDepthMm + DEFAULT_CONNECTOR_PROUD_MM;
    const keyMesh = buildConnectorKeyMesh(keyTotalHeightMm, 0.1, { pocketDepthMm, drawMm: 0.15 });
    let keyPadHalfWAtMouth = 0;
    for (let i = 0; i < keyMesh.vertices.length; i += 3) {
      const x = Math.abs(keyMesh.vertices[i]);
      const y = Math.abs(keyMesh.vertices[i + 1]);
      const z = keyMesh.vertices[i + 2];
      if (Math.abs(z - DEFAULT_CONNECTOR_PROUD_MM) < 0.01 && Math.abs(y - 10.8) < 0.05) {
        keyPadHalfWAtMouth = Math.max(keyPadHalfWAtMouth, x);
      }
    }
    expect(keyPadHalfWAtMouth).toBeGreaterThan(4.4);

    for (const variant of COUPON_VARIANTS) {
      const res = computeConnectorCompliance({
        clearanceMm: 0.1,
        drawMm: 0.15,
        pocketDepthMm,
        keyTotalHeightMm,
        toleranceErrorMm: variant.toleranceErrorMm,
        barbDepthMm: variant.barbDepthMm,
        armThicknessMm: variant.armThicknessMm,
      });
      expect(res.radialInterferenceAtSeatMm).toBeGreaterThan(0);
      expect(res.radialInterferenceAtSeatMm).toBeLessThanOrEqual(CONNECTOR_MAX_SEATED_INTERFERENCE_MM);
      expect(res.bottomsOutBeforeContact).toBe(false);
      expect(res.maxBendingStrain).toBeLessThan(0.02);
      expect(res.peakSnapBendingStrain).toBeLessThan(0.02);
      expect(res.geometricSeamGapMm).toBe(0);

      const coupon = buildConnectorCouponVariantMeshes(variant, baseLayout, baseFilament);
      const blackA = coupon.sideAParts.find((p) => p.name === 'Black')!.mesh;
      const pocketPositions = getPocketPositionsAlongSeam(60);
      const px = pocketPositions[0];
      const mouthW = getPocketHalfWidthAtMouth(blackA, coupon.totalZMm, px, 0, 1);
      expect(mouthW).toBeCloseTo(3.0 - variant.toleranceErrorMm, 2);
      const pocketFloorZ = coupon.totalZMm - coupon.pocketDepthMm;
      const endU = getMaxPocketEndDistance(blackA, pocketFloorZ, 'bot', coupon.sideHeightMm);
      expect(endU).toBeCloseTo(12.0 + 0.15 * 0.5, 2);
      let endW = 0;
      for (let i = 0; i < blackA.vertices.length; i += 3) {
        const x = blackA.vertices[i];
        const y = blackA.vertices[i + 1];
        const z = blackA.vertices[i + 2];
        if (Math.abs(z - coupon.totalZMm) < 0.01 && Math.abs(y - endU) < 0.02 && Math.abs(x - px) < 8.5) {
          endW = Math.max(endW, Math.abs(x - px));
        }
      }
      const neckU = 1.0 + 0.15 * 0.5;
      const pocketFlankAt108 = mouthW + ((endW - mouthW) / (endU - neckU)) * (10.8 - neckU);
      expect(keyPadHalfWAtMouth - pocketFlankAt108).toBeGreaterThan(0);
    }
  });

  it('builds watertight proud compliant keys with configured rib height', () => {
    for (const h of [1.0, 3.0, 4.0]) {
      const mesh = buildConnectorKeyMesh(h, 0.1, { pocketDepthMm: 1.0, drawMm: 0.15 });
      assertWatertightAndPositiveVolume(mesh);
      let maxZ = -Infinity;
      for (let i = 2; i < mesh.vertices.length; i += 3) {
        maxZ = Math.max(maxZ, mesh.vertices[i]);
      }
      expect(maxZ).toBeCloseTo(h, 4);
      const stl = meshToBinaryStl(mesh);
      expect(stl.byteLength).toBe(84 + (mesh.triangles.length / 3) * 50);
    }
  });

  it('places V-registration lugs and sockets only in backing slab with <= 45 deg overhang', () => {
    const panel = makeFixturePanel(80, 120);
    const schedule = getLayerHeightSchedule(baseFilament);
    const topHalf = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
    });
    const botHalf = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 1,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
    });
    const blackA = topHalf.parts.find((p) => p.name === 'Black')!.mesh;
    const blackB = botHalf.parts.find((p) => p.name === 'Black')!.mesh;

    expect(getRegistrationPositionsAlongSeam(80).length).toBeGreaterThanOrEqual(1);

    let minYA = Infinity;
    let lugMinZ = Infinity;
    for (let i = 0; i < blackA.vertices.length; i += 3) {
      const y = blackA.vertices[i + 1];
      const z = blackA.vertices[i + 2];
      if (y < minYA) minYA = y;
      if (y < -0.05) lugMinZ = Math.min(lugMinZ, z);
    }
    expect(minYA).toBeLessThan(-0.2);
    expect(lugMinZ).toBeGreaterThan(schedule.detailZMm);

    const regPos = getRegistrationPositionsAlongSeam(80)[0];
    let socketMaxDepth = 0;
    let socketMinZ = Infinity;
    for (let i = 0; i < blackB.vertices.length; i += 3) {
      const x = blackB.vertices[i];
      const y = blackB.vertices[i + 1];
      const z = blackB.vertices[i + 2];
      const u = botHalf.sectionHeightMm - y;
      if (Math.abs(x - regPos) < 2.8 && u > 0.05 && u < 1.0) {
        socketMaxDepth = Math.max(socketMaxDepth, u);
        socketMinZ = Math.min(socketMinZ, z);
      }
    }
    expect(socketMaxDepth).toBeGreaterThan(0.2);
    expect(socketMinZ).toBeGreaterThan(schedule.detailZMm);
  });

  it('applies elephant-foot compensation on seam edges only and keeps walls vertical above efZ', () => {
    for (const withGray of [false, true]) {
      const panel = makeFixturePanel(60, 80, withGray);
      const fil = withGray
        ? { ...baseFilament, useGrayFilament: true }
        : baseFilament;
      const built = buildPanelMultiMaterialParts(panel, fil, {
        segCol: 0,
        segRow: 0,
        segCols: 1,
        segRows: 2,
        connectorStyle: 'back-keys',
        connectorElephantFootMm: 0.15,
      });

      const allVerts = built.parts.flatMap((p) => {
        const arr: Array<[number, number, number]> = [];
        for (let i = 0; i < p.mesh.vertices.length; i += 3) {
          arr.push([p.mesh.vertices[i], p.mesh.vertices[i + 1], p.mesh.vertices[i + 2]]);
        }
        return arr;
      });

      const z0SeamYs = allVerts
        .filter(([, y, z]) => Math.abs(z) < 1e-4 && y < 1.0)
        .map(([, y]) => y);
      expect(Math.min(...z0SeamYs)).toBeCloseTo(0.15, 3);

      const z0OuterYs = allVerts
        .filter(([, y, z]) => Math.abs(z) < 1e-4 && y > built.sectionHeightMm - 1.0)
        .map(([, y]) => y);
      expect(Math.max(...z0OuterYs)).toBeCloseTo(built.sectionHeightMm, 3);

      const zAboveSeamYs = allVerts
        .filter(([, y, z]) => z >= 0.3 && z <= 0.5 && y < 0.5)
        .map(([, y]) => y);
      expect(Math.min(...zAboveSeamYs)).toBeCloseTo(0, 3);
    }
  });

  it('keeps sectioned 2-color, 3-color, face-up, and connector-none meshes watertight and manifold', () => {
    const panel2 = makeFixturePanel(80, 120, false);
    for (let sr = 0; sr < 2; sr++) {
      for (let sc = 0; sc < 2; sc++) {
        const built = buildPanelMultiMaterialParts(panel2, baseFilament, {
          segCol: sc,
          segRow: sr,
          segCols: 2,
          segRows: 2,
          connectorStyle: 'back-keys',
          connectorDrawMm: 0.15,
          connectorElephantFootMm: 0.15,
        });
        for (const p of built.parts) {
          assertWatertightAndPositiveVolume(p.mesh);
        }
      }
    }

    const panel3 = makeFixturePanel(80, 120, true);
    const built3 = buildPanelMultiMaterialParts(panel3, { ...baseFilament, useGrayFilament: true }, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      connectorDrawMm: 0.15,
      connectorElephantFootMm: 0.15,
    });
    for (const p of built3.parts) {
      assertWatertightAndPositiveVolume(p.mesh);
    }

    const faceUp = buildPanelMultiMaterialParts(panel2, { ...baseFilament, orientation: 'face-up' }, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
    });
    for (const p of faceUp.parts) {
      assertWatertightAndPositiveVolume(p.mesh);
    }

    const noConn = buildPanelMultiMaterialParts(panel2, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'none',
    });
    expect(noConn.pocketCount).toBe(0);
    for (const p of noConn.parts) {
      assertWatertightAndPositiveVolume(p.mesh);
    }
  });

  it('exports watertight single-color 6-variant snap-latch test coupon .3mf with embossed labels', async () => {
    for (const variant of COUPON_VARIANTS) {
      const built = buildConnectorCouponVariantMeshes(variant, baseLayout, baseFilament);
      assertWatertightAndPositiveVolume(built.keyMesh);
      expect(built.sideAParts.length).toBe(1);
      expect(built.sideBParts.length).toBe(1);
      expect(built.sideAParts[0].extruder).toBe(1);
      expect(built.sideBParts[0].extruder).toBe(1);
      let maxZA = -Infinity;
      for (const p of built.sideAParts) {
        assertWatertightAndPositiveVolume(p.mesh);
        for (let i = 2; i < p.mesh.vertices.length; i += 3) {
          maxZA = Math.max(maxZA, p.mesh.vertices[i]);
        }
      }
      for (const p of built.sideBParts) {
        assertWatertightAndPositiveVolume(p.mesh);
      }
      expect(maxZA).toBeGreaterThanOrEqual(built.totalZMm - 1e-3);
      expect(built.pocketDepthMm).toBeCloseTo(DEFAULT_CONNECTOR_POCKET_DEPTH_MM, 3);
      expect(built.keyTotalHeightMm).toBeCloseTo(
        DEFAULT_CONNECTOR_POCKET_DEPTH_MM + DEFAULT_CONNECTOR_PROUD_MM,
        3
      );
      let hasLabelAboveSlab = false;
      for (const p of built.sideAParts) {
        for (let i = 0; i < p.mesh.vertices.length; i += 3) {
          const y = p.mesh.vertices[i + 1];
          const z = p.mesh.vertices[i + 2];
          if (y >= 21 && y <= 28 && Math.abs(z - (built.slabTopZMm + 0.4)) < 0.02) {
            hasLabelAboveSlab = true;
          }
        }
      }
      expect(hasLabelAboveSlab).toBe(true);
    }

    const result = await buildConnectorTestCoupon3mf(baseLayout, baseFilament);
    expect(result.variants.length).toBe(6);
    expect(result.objectNames.length).toBe(24);
    expect(result.plateCount).toBe(1);

    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer());
    expect(zip.file('3D/3dmodel.model')).not.toBeNull();
    expect(zip.file('Metadata/model_settings.config')).not.toBeNull();
    expect(zip.file('Metadata/project_settings.config')).not.toBeNull();
    const ms = await zip.file('Metadata/model_settings.config')!.async('string');
    const ps = JSON.parse(await zip.file('Metadata/project_settings.config')!.async('string'));
    expect(ps.filament_colour.length).toBe(1);
    expect(ms).not.toContain('key="extruder" value="2"');
    expect(ms).not.toContain('key="extruder" value="3"');
    for (const name of result.objectNames) {
      expect(ms).toContain(`value="${name}"`);
    }
  });
});

describe('Deep connectors: pocket depth, proud height, black floor, bosses, pull-together & seam hiding', () => {
  const baseFilament: FilamentConfig = {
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
    resolutionMm: 1.0,
    curveSmoothing: 0,
    dithering: 'none',
    profileName: 'DeepTest',
  };

  const baseLayout: LayoutConfig = {
    panelCount: 1,
    panelWidthMm: 180,
    panelHeightMm: 360,
    gapMm: 10,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 2,
    connectorStyle: 'back-keys',
    connectorClearanceMm: 0.1,
    connectorDrawMm: 0.15,
    connectorPocketDepthMm: 2.2,
    connectorProudMm: 0.6,
    connectorRibHeightMm: 2.8,
    connectorElephantFootMm: 0.15,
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

  const makePanel = (
    widthMm: number,
    heightMm: number,
    cols: number,
    rows: number,
    fillFn: (r: number, c: number) => number,
    withGray = false
  ): ProcessedPanel => {
    const layerGrid = new Uint8Array(cols * rows);
    const floatLayerGrid = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const v = Math.max(0, Math.min(10, fillFn(r, c)));
        floatLayerGrid[idx] = v;
        layerGrid[idx] = Math.round(v);
      }
    }
    const empty = { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData;
    const schedule = getLayerHeightSchedule(baseFilament);
    const panel: ProcessedPanel = {
      id: 1,
      widthMm,
      heightMm,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid,
      floatLayerGrid,
      simulatedData: empty,
      sourceData: empty,
      layerMapData: empty,
      maxZMm: schedule.totalZMm,
      baseZMm: schedule.backingZMm,
      triangleCount: 0,
    };
    if (withGray) {
      const fgGrid = new Uint8Array(cols * rows).fill(2);
      const bgGrid = new Uint8Array(cols * rows);
      for (let i = 0; i < cols * rows; i++) {
        bgGrid[i] = i % 2 === 0 ? 0 : 1;
      }
      panel.fgGrid = fgGrid;
      panel.bgGrid = bgGrid;
    }
    return panel;
  };

  it('snaps pocket depth to whole backing layers and sets key height = pocket + proud', async () => {
    for (const backingLh of [0.2, 0.16, 0.08]) {
      const fil: FilamentConfig = {
        ...baseFilament,
        variableLayerHeights: backingLh !== 0.08,
        backingLayerHeightMm: backingLh,
      };
      const layers = getConnectorPocketDepthLayers(fil, 2.25);
      const geom = resolveConnectorGeometry(fil, {
        connectorPocketDepthMm: 2.25,
        connectorProudMm: 0.5,
      });
      expect(geom.pocketDepthLayers).toBe(layers);
      expect(geom.pocketDepthMm).toBeCloseTo(layers * backingLh, 4);
      expect(geom.keyTotalHeightMm).toBeCloseTo(geom.pocketDepthMm + 0.5, 4);
      expect(geom.engagementRatio).toBeGreaterThan(0.7);
    }

    for (const proud of [0.4, 0.6, 1.0]) {
      const geom = resolveConnectorGeometry(baseFilament, {
        connectorPocketDepthMm: 2.2,
        connectorProudMm: proud,
      });
      expect(geom.keyTotalHeightMm).toBeCloseTo(2.2 + proud, 4);
      const key = buildConnectorKeyMesh(geom.keyTotalHeightMm, 0.1, { pocketDepthMm: geom.pocketDepthMm });
      assertWatertightAndPositiveVolume(key);
      let maxZ = -Infinity;
      for (let i = 2; i < key.vertices.length; i += 3) {
        maxZ = Math.max(maxZ, key.vertices[i]);
      }
      expect(maxZ).toBeCloseTo(2.2 + proud, 4);
    }

    const panel = makePanel(80, 120, 9, 13, (r, c) => ((r + c) / 20) * 10);
    const built = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      connectorPocketDepthMm: 2.2,
      connectorProudMm: 0.4,
    });
    const { blob } = await buildMultiPlateProject3mf(
      [{ name: 's1', widthMm: built.sectionWidthMm, heightMm: built.sectionHeightMm, parts: built.parts }],
      { ...baseLayout, connectorProudMm: 0.4, connectorRibHeightMm: 2.6 },
      baseFilament,
      2
    );
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const keysXml = await zip.file('3D/Objects/object_2.model')!.async('string');
    const keyZs = [...keysXml.matchAll(/\sz="([^"]+)"/g)].map((m) => parseFloat(m[1]));
    expect(Math.max(...keyZs)).toBeCloseTo(2.6, 3);
  });

  it('enforces minimum solid black floor and watertight raised bosses across all z regimes', () => {
    const cases: Array<{ name: string; baseLayers: number; withGray: boolean; pocketMm: number }> = [
      { name: 'floor-above-slab', baseLayers: 3, withGray: false, pocketMm: 2.2 },
      { name: 'floor-at-slab', baseLayers: 3, withGray: false, pocketMm: 2.4 },
      { name: 'floor-in-slab-2color', baseLayers: 6, withGray: false, pocketMm: 2.2 },
      { name: 'floor-in-slab-3color', baseLayers: 6, withGray: true, pocketMm: 2.2 },
      { name: 'flush-no-boss', baseLayers: 16, withGray: false, pocketMm: 2.2 },
    ];

    for (const tc of cases) {
      const fil = { ...baseFilament, baseLayers: tc.baseLayers, useGrayFilament: tc.withGray };
      const panel = makePanel(80, 120, 9, 13, (r, c) => ((r + c) / 20) * 10, tc.withGray);
      const geom = resolveConnectorGeometry(fil, {
        connectorPocketDepthMm: tc.pocketMm,
        connectorProudMm: 0.6,
        isThreeColor: tc.withGray,
      });
      expect(geom.pocketFloorZMm).toBeGreaterThanOrEqual(
        geom.artTopZMm + CONNECTOR_MIN_BLACK_FLOOR_MM - 1e-4
      );
      const built = buildPanelMultiMaterialParts(panel, fil, {
        segCol: 0,
        segRow: 0,
        segCols: 1,
        segRows: 2,
        connectorStyle: 'back-keys',
        connectorPocketDepthMm: tc.pocketMm,
        connectorProudMm: 0.6,
      });
      expect(built.pocketFloorZMm).toBeCloseTo(geom.pocketFloorZMm, 4);
      expect(built.bossTopZMm).toBeCloseTo(geom.bossTopZMm, 4);
      if (tc.name === 'flush-no-boss') {
        expect(built.bossExtraHeightMm).toBe(0);
      } else {
        expect(built.bossExtraHeightMm).toBeGreaterThan(0);
      }
      for (const p of built.parts) {
        assertWatertightAndPositiveVolume(p.mesh);
      }
    }

    const impact = estimateConnectorFilamentImpact(
      [{ heightMmOverride: null }],
      baseLayout,
      baseFilament
    );
    expect(impact.localBossExtraGrams).toBeGreaterThan(0);
    expect(impact.localBossExtraGrams).toBeLessThan(impact.wholeBackingExtraGrams * 0.15);
    expect(impact.filamentSavingsGrams).toBeGreaterThan(0);
  });

  it('keeps layer_config_ranges.xml consistent with boss top Z on panels and coupons', async () => {
    const panel = makePanel(180, 360, 19, 37, (r, c) => ((r + c) / 54) * 10);
    const built = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      connectorPocketDepthMm: 2.2,
      connectorProudMm: 0.6,
    });
    const { blob } = await buildMultiPlateProject3mf(
      [{ name: 's1', widthMm: built.sectionWidthMm, heightMm: built.sectionHeightMm, parts: built.parts }],
      baseLayout,
      baseFilament,
      3
    );
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const rangesXml = await zip.file('Metadata/layer_config_ranges.xml')!.async('string');
    const maxZMatches = [...rangesXml.matchAll(/max_z="([^"]+)"/g)].map((m) => parseFloat(m[1]));
    expect(Math.max(...maxZMatches)).toBeCloseTo(built.bossTopZMm, 3);

    const coupon = await buildConnectorTestCoupon3mf(baseLayout, baseFilament);
    const cZip = await JSZip.loadAsync(await coupon.blob.arrayBuffer());
    const cRanges = await cZip.file('Metadata/layer_config_ranges.xml')!.async('string');
    const cMaxZs = [...cRanges.matchAll(/max_z="([^"]+)"/g)].map((m) => parseFloat(m[1]));
    expect(Math.max(...cMaxZs)).toBeCloseTo(built.bossTopZMm, 3);
  });

  it('enforces self-locking angles, capped interference, latch retention forces, and honest geometric gap across coupon variants', () => {
    const sweep = sweepConnectorSeamPerformance({
      clearanceMm: 0.1,
      drawMm: 0.15,
      pocketDepthMm: 2.2,
      keyTotalHeightMm: 2.8,
      keysOnSeam: 3,
    });
    expect(sweep.length).toBe(6);
    const frictionAngleDeg = (Math.atan(CONNECTOR_PLA_FRICTION) * 180) / Math.PI;
    for (const pt of sweep) {
      expect(pt.dovetailAngleDeg).toBeLessThanOrEqual(9);
      expect(pt.zTaperAngleDeg).toBeLessThanOrEqual(9);
      expect(pt.compoundEngagementAngleDeg).toBeLessThanOrEqual(9);
      expect(pt.dovetailAngleDeg).toBeLessThan(frictionAngleDeg);
      expect(pt.zTaperAngleDeg).toBeLessThan(frictionAngleDeg);
      expect(pt.compoundEngagementAngleDeg).toBeLessThan(frictionAngleDeg);
      expect(pt.isSelfLocking).toBe(true);
      expect(pt.bottomsOutBeforeContact).toBe(false);
      expect(pt.radialInterferenceAtSeatMm).toBeGreaterThan(0);
      expect(pt.radialInterferenceAtSeatMm).toBeLessThanOrEqual(CONNECTOR_MAX_SEATED_INTERFERENCE_MM);
      expect(pt.withinInterferenceCap).toBe(true);
      expect(pt.maxBendingStrain).toBeLessThan(0.02);
      expect(pt.peakSnapBendingStrain).toBeLessThan(0.02);
      expect(pt.clampingForcePerKeyN).toBeGreaterThan(0);
      expect(pt.totalSeamClampingForceN).toBeCloseTo(pt.clampingForcePerKeyN * 3, 4);
      expect(pt.latchSeatingPreloadN).toBeGreaterThan(0);
      expect(pt.insertionForceN).toBeGreaterThan(0);
      expect(pt.pullOutForceN).toBeGreaterThan(pt.insertionForceN);
      expect(pt.geometricSeamGapMm).toBe(0);
      expect('estimatedResidualSeamGapMm' in pt).toBe(false);
    }

    const loose = estimateSeamGapAndClamping({ toleranceErrorMm: -0.2, keysOnSeam: 2 });
    expect(loose.bottomsOutBeforeContact).toBe(true);
    expect(loose.geometricSeamGapMm).toBeCloseTo(
      (-2 * loose.radialInterferenceAtSeatMm) / CONNECTOR_DOVETAIL_SLOPE,
      6
    );
    expect(loose.geometricSeamGapMm).toBeGreaterThan(0.5);
  });

  it('shifts content-aware seam lines into dark valleys and reports measurable darkness improvement', () => {
    const cols = 37;
    const rows = 73;
    const panel = makePanel(180, 360, cols, rows, (r) => {
      if (r >= 34 && r <= 35) return 0.5;
      if (r >= 36 && r <= 38) return 9.0;
      return 6.0;
    });
    const plan = computeContentAwareSeamCuts(
      panel,
      { segCols: 1, segRows: 2 },
      { enabled: true, searchWindowMm: 10, maxStep: 10, plateWidthMm: 256, plateHeightMm: 256 }
    );
    expect(plan.seams.length).toBe(1);
    const s = plan.seams[0];
    expect(Math.abs(s.shiftMm)).toBeLessThanOrEqual(10 + 1e-4);
    expect(s.chosenMeanLuminance).toBeLessThan(s.nominalMeanLuminance);
    expect(s.darknessImprovementPct).toBeGreaterThan(30);

    const top = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      seamRowCuts: plan.rowCuts,
      seamColCuts: plan.colCuts,
      connectorStyle: 'back-keys',
    });
    const bot = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 1,
      segCols: 1,
      segRows: 2,
      seamRowCuts: plan.rowCuts,
      seamColCuts: plan.colCuts,
      connectorStyle: 'back-keys',
    });
    expect(top.sectionHeightMm + bot.sectionHeightMm).toBeCloseTo(360, 3);
    for (const p of [...top.parts, ...bot.parts]) {
      assertWatertightAndPositiveVolume(p.mesh);
    }
  });

  it('adds printable clearance-matched backing shiplap without colliding with pockets or V-regs', () => {
    const panel = makePanel(180, 240, 19, 25, (r, c) => ((r + c) / 42) * 10);
    const schedule = getLayerHeightSchedule(baseFilament);

    const withLapA = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamShiplap: true,
    });
    const withLapB = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 1,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamShiplap: true,
    });
    const noLapA = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamShiplap: false,
    });

    const blackA = withLapA.parts.find((p) => p.name === 'Black')!.mesh;
    const blackB = withLapB.parts.find((p) => p.name === 'Black')!.mesh;
    const blackNoA = noLapA.parts.find((p) => p.name === 'Black')!.mesh;
    assertWatertightAndPositiveVolume(blackA);
    assertWatertightAndPositiveVolume(blackB);
    assertWatertightAndPositiveVolume(blackNoA);

    let minYA = Infinity;
    let lapMinZA = Infinity;
    for (let i = 0; i < blackA.vertices.length; i += 3) {
      const y = blackA.vertices[i + 1];
      const z = blackA.vertices[i + 2];
      if (y < minYA) minYA = y;
      if (y < -0.5) lapMinZA = Math.min(lapMinZA, z);
    }
    expect(minYA).toBeLessThan(-0.55);
    expect(lapMinZA).toBeGreaterThan(schedule.detailZMm);

    let maxNoLapMinY = Infinity;
    for (let i = 0; i < blackNoA.vertices.length; i += 3) {
      maxNoLapMinY = Math.min(maxNoLapMinY, blackNoA.vertices[i + 1]);
    }
    expect(maxNoLapMinY).toBeGreaterThan(-0.5);

    const panel3 = makePanel(180, 240, 19, 25, (r, c) => ((r + c) / 42) * 10, true);
    const built3 = buildPanelMultiMaterialParts(panel3, { ...baseFilament, useGrayFilament: true }, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamShiplap: true,
    });
    for (const p of built3.parts) {
      assertWatertightAndPositiveVolume(p.mesh);
    }
  });

  it('darkens only dark-ish seam-edge bands while preserving bright pixels and outer edges', () => {
    const sCols = 21;
    const sRows = 21;
    const widthMm = 10;
    const heightMm = 10;
    const field = new Float32Array(sCols * sRows);
    for (let r = 0; r < sRows; r++) {
      for (let c = 0; c < sCols; c++) {
        field[r * sCols + c] = c < 10 ? 2.5 : 8.0;
      }
    }
    const count = applySeamDarkEdgeToField(
      field,
      sCols,
      sRows,
      widthMm,
      heightMm,
      10,
      { top: false, bot: true, left: false, right: false },
      0.5,
      0.35
    );
    expect(count).toBe(20);
    expect(field[(sRows - 1) * sCols + 2]).toBe(0);
    expect(field[(sRows - 1) * sCols + 15]).toBe(8.0);
    expect(field[0 * sCols + 2]).toBe(2.5);

    const panel = makePanel(20, 40, 21, 41, (_r, c) => (c < 10 ? 2.0 : 9.0));
    const darkOn = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'none',
      seamDarkEdgeEnabled: true,
      seamDarkEdgeWidthMm: 1.0,
      seamDarkEdgeThreshold: 0.35,
    });
    const darkOff = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'none',
      seamDarkEdgeEnabled: false,
      seamDarkEdgeWidthMm: 1.0,
      seamDarkEdgeThreshold: 0.35,
    });
    const volWhiteOn = computeSignedVolume(darkOn.parts.find((p) => p.name === 'White')!.mesh);
    const volWhiteOff = computeSignedVolume(darkOff.parts.find((p) => p.name === 'White')!.mesh);
    expect(volWhiteOn).toBeLessThan(volWhiteOff);
  });

  const sliceMeshHorizontal = (
    mesh: MeshData,
    z: number
  ): Array<[number, number, number, number]> => {
    const { vertices, triangles } = mesh;
    const segs: Array<[number, number, number, number]> = [];
    const eps = 1e-6;
    for (let t = 0; t < triangles.length; t += 3) {
      const ids = [triangles[t], triangles[t + 1], triangles[t + 2]];
      const pts: Array<[number, number]> = [];
      for (let e = 0; e < 3; e++) {
        const a = ids[e] * 3;
        const b = ids[(e + 1) % 3] * 3;
        const za = vertices[a + 2] - z;
        const zb = vertices[b + 2] - z;
        if (Math.abs(za) <= eps && Math.abs(zb) <= eps) {
          pts.push([vertices[a], vertices[a + 1]]);
          pts.push([vertices[b], vertices[b + 1]]);
        } else if (Math.abs(za) <= eps) {
          pts.push([vertices[a], vertices[a + 1]]);
        } else if ((za < 0 && zb > 0) || (za > 0 && zb < 0)) {
          const f = za / (za - zb);
          pts.push([
            vertices[a] + (vertices[b] - vertices[a]) * f,
            vertices[a + 1] + (vertices[b + 1] - vertices[a + 1]) * f,
          ]);
        }
      }
      const unique: Array<[number, number]> = [];
      for (const p of pts) {
        if (unique.every((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-5)) {
          unique.push(p);
        }
      }
      if (unique.length === 2) {
        segs.push([unique[0][0], unique[0][1], unique[1][0], unique[1][1]]);
      }
    }
    return segs;
  };

  const sampleBoundaryYAtX = (
    segs: Array<[number, number, number, number]>,
    x: number,
    wantMin: boolean
  ): number | null => {
    let best: number | null = null;
    const consider = (y: number) => {
      if (best === null || (wantMin ? y < best : y > best)) {
        best = y;
      }
    };
    for (const [x0, y0, x1, y1] of segs) {
      const minX = Math.min(x0, x1);
      const maxX = Math.max(x0, x1);
      if (x < minX - 1e-6 || x > maxX + 1e-6) continue;
      if (Math.abs(x1 - x0) < 1e-6) {
        consider(y0);
        consider(y1);
      } else {
        const f = Math.max(0, Math.min(1, (x - x0) / (x1 - x0)));
        consider(y0 + (y1 - y0) * f);
      }
    }
    return best;
  };

  it('maintains continuous backing shiplap and clearance across every non-pocket seam span', () => {
    const checkSeamPair = (
      blackMale: MeshData,
      blackFemale: MeshData,
      femaleH: number,
      seamW: number,
      z: number,
      pocketFloorZ: number,
      pocketDepthMm: number,
      minMaleProtrusion: number,
      minFemaleRecess: number,
      checkMaxClearance: boolean
    ) => {
      const segsM = sliceMeshHorizontal(blackMale, z);
      const segsF = sliceMeshHorizontal(blackFemale, z);
      const pockets = getPocketPositionsAlongSeam(seamW);
      const dz = Math.max(0, Math.min(pocketDepthMm, z - pocketFloorZ));
      const wMouthAtZ = Math.max(
        1.2,
        CONNECTOR_THROAT_HALF_W_MM + CONNECTOR_Z_TAPER_SLOPE * (dz - pocketDepthMm)
      );

      for (let x = 1; x < seamW; x++) {
        const inPocketMouth = pockets.some((p) => Math.abs(x - p) <= wMouthAtZ + 0.15);
        if (inPocketMouth) continue;
        const minY = sampleBoundaryYAtX(segsM, x, true);
        const maxY = sampleBoundaryYAtX(segsF, x, false);
        expect(minY).not.toBeNull();
        expect(maxY).not.toBeNull();
        const recess = femaleH - maxY!;
        expect(minY!).toBeLessThanOrEqual(-minMaleProtrusion);
        expect(recess).toBeGreaterThanOrEqual(minFemaleRecess);
        const clearance = recess + minY!;
        expect(clearance).toBeGreaterThanOrEqual(0.15);
        if (checkMaxClearance) {
          expect(clearance).toBeLessThanOrEqual(0.25);
        }
      }
    };

    const panel2 = makePanel(180, 360, 19, 37, (r, c) => ((r + c) / 54) * 10);
    const s0 = buildPanelMultiMaterialParts(panel2, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamShiplap: true,
    });
    const s1 = buildPanelMultiMaterialParts(panel2, baseFilament, {
      segCol: 0,
      segRow: 1,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamShiplap: true,
    });
    const black0 = s0.parts.find((p) => p.name === 'Black')!.mesh;
    const black1 = s1.parts.find((p) => p.name === 'Black')!.mesh;
    assertWatertightAndPositiveVolume(black0);
    assertWatertightAndPositiveVolume(black1);

    checkSeamPair(black0, black1, s1.sectionHeightMm, 180, 1.7, s0.pocketFloorZMm, s0.pocketDepthMm, 0.55, 0.75, true);
    for (const z of [1.0, 1.3, 1.54, 1.7, 1.9]) {
      checkSeamPair(black0, black1, s1.sectionHeightMm, 180, z, s0.pocketFloorZMm, s0.pocketDepthMm, 0.0, 0.0, false);
    }

    const panel3 = makePanel(180, 360, 19, 37, (r, c) => ((r + c) / 54) * 10, true);
    const fil3 = { ...baseFilament, useGrayFilament: true };
    const t0 = buildPanelMultiMaterialParts(panel3, fil3, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamShiplap: true,
    });
    const t1 = buildPanelMultiMaterialParts(panel3, fil3, {
      segCol: 0,
      segRow: 1,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamShiplap: true,
    });
    const black30 = t0.parts.find((p) => p.name === 'Black')!.mesh;
    const black31 = t1.parts.find((p) => p.name === 'Black')!.mesh;
    assertWatertightAndPositiveVolume(black30);
    assertWatertightAndPositiveVolume(black31);
    checkSeamPair(black30, black31, t1.sectionHeightMm, 180, 1.8, t0.pocketFloorZMm, t0.pocketDepthMm, 0.32, 0.52, true);

    const gridPanel = makePanel(180, 240, 19, 25, (r, c) => ((r + c) / 42) * 10);
    for (let sr = 0; sr < 2; sr++) {
      for (let sc = 0; sc < 2; sc++) {
        const g = buildPanelMultiMaterialParts(gridPanel, baseFilament, {
          segCol: sc,
          segRow: sr,
          segCols: 2,
          segRows: 2,
          connectorStyle: 'back-keys',
          seamShiplap: true,
        });
        for (const p of g.parts) {
          assertWatertightAndPositiveVolume(p.mesh);
        }
      }
    }

    const nominal = COUPON_VARIANTS.find((v) => v.toleranceErrorMm === 0 && v.latchStrength === 'M')!;
    const coupon = buildConnectorCouponVariantMeshes(nominal, baseLayout, baseFilament);
    const cBlackA = coupon.sideAParts.find((p) => p.name === 'Black')!.mesh;
    const cBlackB = coupon.sideBParts.find((p) => p.name === 'Black')!.mesh;
    assertWatertightAndPositiveVolume(cBlackA);
    assertWatertightAndPositiveVolume(cBlackB);
    const cFloorZ = coupon.totalZMm - coupon.pocketDepthMm;
    checkSeamPair(cBlackA, cBlackB, coupon.sideHeightMm, 60, 1.7, cFloorZ, coupon.pocketDepthMm, 0.55, 0.75, true);
  });

  it('keeps dark-edge band within 0.30-0.60 mm on both sides while preserving light areas', () => {
    const measureMinWhiteDist = (
      mesh: MeshData,
      z: number,
      sectionH: number,
      seamSide: 'bot' | 'top',
      xMin: number,
      xMax: number
    ): number => {
      const segs = sliceMeshHorizontal(mesh, z);
      let best = Infinity;
      for (let x = xMin; x <= xMax; x += 1) {
        const y = sampleBoundaryYAtX(segs, x, seamSide === 'bot');
        if (y === null) continue;
        const d = seamSide === 'bot' ? y : sectionH - y;
        if (d < best) best = d;
      }
      return best;
    };

    const sampleCols = 37;
    const sampleRows = 73;
    const samplePanel = makePanel(180, 360, sampleCols, sampleRows, (r, c) => {
      const nx = c / (sampleCols - 1);
      const ny = r / (sampleRows - 1);
      const band = Math.sin(nx * Math.PI * 2 + ny * Math.PI * 3) * 0.5 + 0.5;
      const radial = Math.max(0, 1 - Math.hypot(nx - 0.5, (ny - 0.5) * 1.4) * 1.6);
      const shadowCrease = r === 34 ? 0.12 : r === 35 ? 0.25 : 1.0;
      return (band * 0.55 + radial * 0.45) * 10 * shadowCrease;
    });
    const smoothFil = { ...baseFilament, curveSmoothing: 1 };
    const seamPlan = computeContentAwareSeamCuts(samplePanel, { segCols: 1, segRows: 2 }, {
      enabled: true,
      searchWindowMm: 10,
      maxStep: 10,
      orientation: 'face-down',
      plateWidthMm: 256,
      plateHeightMm: 256,
    });

    for (const enabled of [true, false]) {
      const s1 = buildPanelMultiMaterialParts(samplePanel, smoothFil, {
        segCol: 0,
        segRow: 0,
        segCols: 1,
        segRows: 2,
        seamRowCuts: seamPlan.rowCuts,
        seamColCuts: seamPlan.colCuts,
        connectorStyle: 'back-keys',
        seamShiplap: true,
        seamDarkEdgeEnabled: enabled,
        seamDarkEdgeWidthMm: 0.45,
        seamDarkEdgeThreshold: 0.35,
      });
      const s2 = buildPanelMultiMaterialParts(samplePanel, smoothFil, {
        segCol: 0,
        segRow: 1,
        segCols: 1,
        segRows: 2,
        seamRowCuts: seamPlan.rowCuts,
        seamColCuts: seamPlan.colCuts,
        connectorStyle: 'back-keys',
        seamShiplap: true,
        seamDarkEdgeEnabled: enabled,
        seamDarkEdgeWidthMm: 0.45,
        seamDarkEdgeThreshold: 0.35,
      });
      const w1 = s1.parts.find((p) => p.name === 'White')!.mesh;
      const w2 = s2.parts.find((p) => p.name === 'White')!.mesh;
      for (const z of [0.04, 0.08]) {
        const d1 = measureMinWhiteDist(w1, z, s1.sectionHeightMm, 'bot', 60, 120);
        const d2 = measureMinWhiteDist(w2, z, s2.sectionHeightMm, 'top', 60, 120);
        if (enabled) {
          expect(d1).toBeGreaterThanOrEqual(0.3);
          expect(d1).toBeLessThanOrEqual(0.6);
          expect(d2).toBeGreaterThanOrEqual(0.3);
          expect(d2).toBeLessThanOrEqual(0.6);
        } else {
          expect(d1).toBeLessThanOrEqual(0.18);
          expect(d2).toBeLessThanOrEqual(0.18);
        }
      }
    }

    const splitPanel = makePanel(100, 120, 21, 25, (_r, c) => (c >= 11 ? 2.0 : 8.0));
    const sp1 = buildPanelMultiMaterialParts(splitPanel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamDarkEdgeEnabled: true,
      seamDarkEdgeWidthMm: 0.45,
      seamDarkEdgeThreshold: 0.35,
    });
    const sp2 = buildPanelMultiMaterialParts(splitPanel, baseFilament, {
      segCol: 0,
      segRow: 1,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      seamDarkEdgeEnabled: true,
      seamDarkEdgeWidthMm: 0.45,
      seamDarkEdgeThreshold: 0.35,
    });
    const sw1 = sp1.parts.find((p) => p.name === 'White')!.mesh;
    const sw2 = sp2.parts.find((p) => p.name === 'White')!.mesh;
    const dark1 = measureMinWhiteDist(sw1, 0.04, sp1.sectionHeightMm, 'bot', 5, 40);
    const dark2 = measureMinWhiteDist(sw2, 0.04, sp2.sectionHeightMm, 'top', 5, 40);
    const light1 = measureMinWhiteDist(sw1, 0.04, sp1.sectionHeightMm, 'bot', 60, 95);
    const light2 = measureMinWhiteDist(sw2, 0.04, sp2.sectionHeightMm, 'top', 60, 95);
    expect(dark1).toBeGreaterThanOrEqual(0.3);
    expect(dark1).toBeLessThanOrEqual(0.6);
    expect(dark2).toBeGreaterThanOrEqual(0.3);
    expect(dark2).toBeLessThanOrEqual(0.6);
    expect(light1).toBeLessThanOrEqual(0.18);
    expect(light2).toBeLessThanOrEqual(0.18);

    const sp1NoEf = buildPanelMultiMaterialParts(splitPanel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      connectorElephantFootMm: 0,
      seamDarkEdgeEnabled: true,
      seamDarkEdgeWidthMm: 0.45,
      seamDarkEdgeThreshold: 0.35,
    });
    const lightNoEf = measureMinWhiteDist(
      sp1NoEf.parts.find((p) => p.name === 'White')!.mesh,
      0.04,
      sp1NoEf.sectionHeightMm,
      'bot',
      60,
      95
    );
    expect(lightNoEf).toBeLessThanOrEqual(0.02);

    const sample3 = makePanel(180, 360, sampleCols, sampleRows, (r, c) => {
      const nx = c / (sampleCols - 1);
      const ny = r / (sampleRows - 1);
      const band = Math.sin(nx * Math.PI * 2 + ny * Math.PI * 3) * 0.5 + 0.5;
      const radial = Math.max(0, 1 - Math.hypot(nx - 0.5, (ny - 0.5) * 1.4) * 1.6);
      const shadowCrease = r === 34 ? 0.12 : r === 35 ? 0.25 : 1.0;
      return (band * 0.55 + radial * 0.45) * 10 * shadowCrease;
    }, true);
    const fil3 = { ...baseFilament, useGrayFilament: true, curveSmoothing: 1 };
    const t1 = buildPanelMultiMaterialParts(sample3, fil3, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      seamRowCuts: seamPlan.rowCuts,
      seamColCuts: seamPlan.colCuts,
      connectorStyle: 'back-keys',
      seamShiplap: true,
      seamDarkEdgeEnabled: true,
      seamDarkEdgeWidthMm: 0.45,
      seamDarkEdgeThreshold: 0.35,
    });
    const t2 = buildPanelMultiMaterialParts(sample3, fil3, {
      segCol: 0,
      segRow: 1,
      segCols: 1,
      segRows: 2,
      seamRowCuts: seamPlan.rowCuts,
      seamColCuts: seamPlan.colCuts,
      connectorStyle: 'back-keys',
      seamShiplap: true,
      seamDarkEdgeEnabled: true,
      seamDarkEdgeWidthMm: 0.45,
      seamDarkEdgeThreshold: 0.35,
    });
    const td1 = measureMinWhiteDist(t1.parts.find((p) => p.name === 'White')!.mesh, 0.04, t1.sectionHeightMm, 'bot', 60, 120);
    const td2 = measureMinWhiteDist(t2.parts.find((p) => p.name === 'White')!.mesh, 0.04, t2.sectionHeightMm, 'top', 60, 120);
    expect(td1).toBeGreaterThanOrEqual(0.3);
    expect(td1).toBeLessThanOrEqual(0.6);
    expect(td2).toBeGreaterThanOrEqual(0.3);
    expect(td2).toBeLessThanOrEqual(0.6);
  });

  it('adds snap-latch barbs on the key and a 45 deg printable undercut bay in the pocket', () => {
    const uc = resolvePocketUndercutProfile(DEFAULT_CONNECTOR_POCKET_DEPTH_MM);
    expect(uc.undercutDepthMm).toBeCloseTo(CONNECTOR_POCKET_UNDERCUT_MM, 4);
    expect(uc.undercutBottomDzMm).toBeCloseTo(0.8, 4);
    expect(uc.undercutTopDzMm).toBeCloseTo(1.4, 4);
    expect(uc.overhangAngleDeg).toBeCloseTo(45, 2);

    const keyH = DEFAULT_CONNECTOR_POCKET_DEPTH_MM + DEFAULT_CONNECTOR_PROUD_MM;
    const keyMesh = buildConnectorKeyMesh(keyH, 0.1, {
      pocketDepthMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
      drawMm: 0.15,
      barbDepthMm: DEFAULT_CONNECTOR_BARB_DEPTH_MM,
    });
    assertWatertightAndPositiveVolume(keyMesh);

    const maxKeyXAtZ = (zTarget: number): number => {
      let best = 0;
      for (let i = 0; i < keyMesh.vertices.length; i += 3) {
        const x = Math.abs(keyMesh.vertices[i]);
        const y = Math.abs(keyMesh.vertices[i + 1]);
        const z = keyMesh.vertices[i + 2];
        if (Math.abs(z - zTarget) < 0.02 && Math.abs(y - 10.8) < 0.05) {
          best = Math.max(best, x);
        }
      }
      return best;
    };

    const shaftX = maxKeyXAtZ(1.5);
    const barbPeakX = maxKeyXAtZ(1.85);
    const barbLandX = maxKeyXAtZ(1.95);
    const tipX = maxKeyXAtZ(2.8);
    expect(barbPeakX - shaftX).toBeCloseTo(DEFAULT_CONNECTOR_BARB_DEPTH_MM, 3);
    expect(barbLandX).toBeCloseTo(barbPeakX, 3);
    expect(tipX).toBeLessThan(shaftX);

    const panel = makePanel(80, 120, 9, 13, (r, c) => ((r + c) / 20) * 10);
    const built = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'back-keys',
      connectorPocketDepthMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
      connectorProudMm: DEFAULT_CONNECTOR_PROUD_MM,
    });
    const black = built.parts.find((p) => p.name === 'Black')!.mesh;
    assertWatertightAndPositiveVolume(black);

    const pocketPositions = getPocketPositionsAlongSeam(80);
    const px = pocketPositions[0];
    const maxPocketPadHalfW = (zTarget: number): number => {
      let best = 0;
      for (let i = 0; i < black.vertices.length; i += 3) {
        const x = black.vertices[i];
        const y = black.vertices[i + 1];
        const z = black.vertices[i + 2];
        if (Math.abs(z - zTarget) < 0.02 && y > 11.9 && y < 12.2 && Math.abs(x - px) < 7.0) {
          best = Math.max(best, Math.abs(x - px));
        }
      }
      return best;
    };

    const wFloor = maxPocketPadHalfW(built.pocketFloorZMm);
    const wUcBot = maxPocketPadHalfW(built.pocketFloorZMm + uc.undercutBottomDzMm);
    const wUcTop = maxPocketPadHalfW(built.pocketFloorZMm + uc.undercutTopDzMm);
    const wTop = maxPocketPadHalfW(built.bossTopZMm);
    expect(wFloor - wUcTop).toBeGreaterThan(0.55);
    expect(wUcBot - wUcTop).toBeGreaterThan(0.55);
    expect(wTop).toBeGreaterThan(wUcTop);
  });

  it('caps nominal and +0.05 lateral interference well below 0.33 mm', () => {
    const nominal = computeConnectorCompliance({
      clearanceMm: 0.1,
      drawMm: 0.15,
      pocketDepthMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
      keyTotalHeightMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM + DEFAULT_CONNECTOR_PROUD_MM,
      toleranceErrorMm: 0,
    });
    const tight = computeConnectorCompliance({
      clearanceMm: 0.1,
      drawMm: 0.15,
      pocketDepthMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
      keyTotalHeightMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM + DEFAULT_CONNECTOR_PROUD_MM,
      toleranceErrorMm: 0.05,
    });
    expect(nominal.radialInterferenceAtSeatMm).toBeGreaterThan(0.08);
    expect(nominal.radialInterferenceAtSeatMm).toBeLessThan(0.15);
    expect(tight.radialInterferenceAtSeatMm).toBeLessThanOrEqual(CONNECTOR_MAX_SEATED_INTERFERENCE_MM);
    expect(CONNECTOR_MAX_SEATED_INTERFERENCE_MM).toBeLessThan(0.2);
    expect(CONNECTOR_MAX_SEATED_INTERFERENCE_MM).toBeLessThan(0.33);
    expect(nominal.withinInterferenceCap).toBe(true);
    expect(tight.withinInterferenceCap).toBe(true);
  });

  it('computes self-locking flank, taper, and compound angles <= 9 deg and removes fake residual gap', () => {
    const res = computeConnectorCompliance({
      clearanceMm: 0.1,
      drawMm: 0.15,
      pocketDepthMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
      keyTotalHeightMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM + DEFAULT_CONNECTOR_PROUD_MM,
      toleranceErrorMm: 0,
    });
    expect(res.dovetailAngleDeg).toBeLessThanOrEqual(9);
    expect(res.zTaperAngleDeg).toBeLessThanOrEqual(9);
    expect(res.compoundEngagementAngleDeg).toBeLessThanOrEqual(9);
    expect(res.isSelfLocking).toBe(true);
    expect('estimatedResidualSeamGapMm' in res).toBe(false);

    const loose = computeConnectorCompliance({
      clearanceMm: 0.1,
      drawMm: 0.15,
      pocketDepthMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
      keyTotalHeightMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM + DEFAULT_CONNECTOR_PROUD_MM,
      toleranceErrorMm: -0.2,
    });
    expect(loose.geometricSeamGapMm).toBeGreaterThan(0.5);
    expect(loose.geometricSeamGapMm).toBeCloseTo(
      (-2 * loose.radialInterferenceAtSeatMm) / CONNECTOR_DOVETAIL_SLOPE,
      6
    );
  });

  it('orders pull-out above insertion force monotonically across latch strengths and pocket errors', () => {
    expect(CONNECTOR_COUPON_TOLERANCE_SWEEP_MM).toEqual([0, 0.05]);
    const sweep = sweepConnectorSeamPerformance({
      clearanceMm: 0.1,
      drawMm: 0.15,
      pocketDepthMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
      keyTotalHeightMm: DEFAULT_CONNECTOR_POCKET_DEPTH_MM + DEFAULT_CONNECTOR_PROUD_MM,
    });
    const byKey = new Map(sweep.map((s) => [`${s.toleranceErrorMm}_${s.latchStrength}`, s]));
    for (const tol of [0, 0.05]) {
      const l = byKey.get(`${tol}_L`)!;
      const m = byKey.get(`${tol}_M`)!;
      const h = byKey.get(`${tol}_H`)!;
      expect(l.pullOutForceN).toBeGreaterThan(l.insertionForceN);
      expect(m.pullOutForceN).toBeGreaterThan(m.insertionForceN);
      expect(h.pullOutForceN).toBeGreaterThan(h.insertionForceN);
      expect(m.insertionForceN).toBeGreaterThan(l.insertionForceN);
      expect(h.insertionForceN).toBeGreaterThan(m.insertionForceN);
      expect(m.pullOutForceN).toBeGreaterThan(l.pullOutForceN);
      expect(h.pullOutForceN).toBeGreaterThan(m.pullOutForceN);
    }
    for (const s of ['L', 'M', 'H']) {
      const p0 = byKey.get(`0_${s}`)!;
      const p05 = byKey.get(`0.05_${s}`)!;
      expect(p05.pullOutForceN).toBeGreaterThan(p0.pullOutForceN);
      expect(p05.insertionForceN).toBeGreaterThan(p0.insertionForceN);
    }
  });
});

describe('Separate double-ended tab connectors (tab-hook & tab-dovetail)', () => {
  const baseFilament: FilamentConfig = {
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
    resolutionMm: 1.0,
    curveSmoothing: 0,
    dithering: 'none',
    profileName: 'TabTest',
  };

  const baseLayout: LayoutConfig = {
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
    connectorElephantFootMm: 0.15,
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

  const makePanel = (
    widthMm: number,
    heightMm: number,
    cols: number,
    rows: number,
    withGray = false
  ): ProcessedPanel => {
    const layerGrid = new Uint8Array(cols * rows);
    const floatLayerGrid = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const v = ((r + c) / Math.max(1, cols + rows - 2)) * 10;
        floatLayerGrid[idx] = v;
        layerGrid[idx] = Math.round(v);
      }
    }
    const empty = { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) } as ImageData;
    const schedule = getLayerHeightSchedule(baseFilament);
    const panel: ProcessedPanel = {
      id: 1,
      widthMm,
      heightMm,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid,
      floatLayerGrid,
      simulatedData: empty,
      sourceData: empty,
      layerMapData: empty,
      maxZMm: schedule.totalZMm,
      baseZMm: schedule.backingZMm,
      triangleCount: 0,
    };
    if (withGray) {
      const fgGrid = new Uint8Array(cols * rows).fill(2);
      const bgGrid = new Uint8Array(cols * rows);
      for (let i = 0; i < cols * rows; i++) {
        bgGrid[i] = i % 2 === 0 ? 0 : 1;
      }
      panel.fgGrid = fgGrid;
      panel.bgGrid = bgGrid;
    }
    return panel;
  };

  const getMinMax = (mesh: MeshData, axis: 0 | 1 | 2): [number, number] => {
    let mn = Infinity;
    let mx = -Infinity;
    for (let i = axis; i < mesh.vertices.length; i += 3) {
      mn = Math.min(mn, mesh.vertices[i]);
      mx = Math.max(mx, mesh.vertices[i]);
    }
    return [mn, mx];
  };

  it('exposes both tab-hook and tab-dovetail styles with tab-hook as default', () => {
    expect(DEFAULT_CONNECTOR_STYLE).toBe('tab-hook');
    expect(isTabConnectorStyle('tab-hook')).toBe(true);
    expect(isTabConnectorStyle('tab-dovetail')).toBe(true);
    expect(isTabConnectorStyle('back-keys')).toBe(false);
    expect(isTabConnectorStyle('none')).toBe(false);
    expect(isConnectorEnabled('tab-hook')).toBe(true);
    expect(isConnectorEnabled('tab-dovetail')).toBe(true);
    expect(isConnectorEnabled('back-keys')).toBe(true);
    expect(isConnectorEnabled('none')).toBe(false);
  });

  it('builds watertight flat-printed connectors and exports them as separate parts', async () => {
    const hook = buildTabHookConnectorMesh();
    const wedge = buildTabHookWedgeMesh();
    const dove = buildTabDovetailConnectorMesh();

    for (const m of [hook, wedge, dove]) {
      assertWatertightAndPositiveVolume(m);
      const [minZ] = getMinMax(m, 2);
      expect(minZ).toBeCloseTo(0, 4);
    }

    const panel = makePanel(180, 360, 19, 37);
    const s0 = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'tab-hook',
    });

    const mpHook = await buildMultiPlateProject3mf(
      [{ name: 's1', widthMm: s0.sectionWidthMm, heightMm: s0.sectionHeightMm, parts: s0.parts }],
      { ...baseLayout, connectorStyle: 'tab-hook' },
      baseFilament,
      3
    );
    expect(mpHook.plateCount).toBe(2);
    const zipHook = await JSZip.loadAsync(await mpHook.blob.arrayBuffer());
    const msHook = await zipHook.file('Metadata/model_settings.config')!.async('string');
    expect(msHook).toContain('key="plater_name" value="Connector_Tabs"');
    expect(msHook).toContain('value="Connector_Tabs_Hooks"');
    expect(msHook).toContain('value="Connector_Tabs_Wedges"');

    const mpDove = await buildMultiPlateProject3mf(
      [{ name: 's1', widthMm: s0.sectionWidthMm, heightMm: s0.sectionHeightMm, parts: s0.parts }],
      { ...baseLayout, connectorStyle: 'tab-dovetail' },
      baseFilament,
      3
    );
    expect(mpDove.plateCount).toBe(2);
    const zipDove = await JSZip.loadAsync(await mpDove.blob.arrayBuffer());
    const msDove = await zipDove.file('Metadata/model_settings.config')!.async('string');
    expect(msDove).toContain('key="plater_name" value="Connector_Tabs"');

    const flatZipBlob = await generateAllPanelsZip(
      [{ filename: 'panel_01.3mf', group: { name: 'panel_01', parts: s0.parts } }],
      [{ id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: null }],
      { ...baseLayout, connectorStyle: 'tab-hook' },
      baseFilament,
      3
    );
    const flatZip = await JSZip.loadAsync(await flatZipBlob.arrayBuffer());
    expect(flatZip.file('connector_tabs.3mf')).not.toBeNull();
  });

  it('enforces >= 0.60 mm solid black floor and stays watertight across Z regimes and 2x2 grids', () => {
    const regimes: Array<{ baseLayers: number; withGray: boolean; varLh: boolean }> = [
      { baseLayers: 3, withGray: false, varLh: true },
      { baseLayers: 6, withGray: false, varLh: true },
      { baseLayers: 6, withGray: true, varLh: true },
      { baseLayers: 16, withGray: false, varLh: true },
      { baseLayers: 6, withGray: false, varLh: false },
    ];

    for (const style of ['tab-hook', 'tab-dovetail'] as const) {
      for (const r of regimes) {
        const fil: FilamentConfig = {
          ...baseFilament,
          baseLayers: r.baseLayers,
          useGrayFilament: r.withGray,
          variableLayerHeights: r.varLh,
        };
        const geom = resolveConnectorGeometry(fil, {
          connectorStyle: style,
          isThreeColor: r.withGray,
        });
        expect(geom.pocketFloorZMm).toBeGreaterThanOrEqual(
          geom.artTopZMm + CONNECTOR_MIN_BLACK_FLOOR_MM - 1e-4
        );
        const panel = makePanel(180, 240, 19, 25, r.withGray);
        const built = buildPanelMultiMaterialParts(panel, fil, {
          segCol: 0,
          segRow: 0,
          segCols: 1,
          segRows: 2,
          connectorStyle: style,
          seamShiplap: true,
          seamDarkEdgeEnabled: true,
        });
        expect(built.pocketFloorZMm).toBeCloseTo(geom.pocketFloorZMm, 4);
        for (const p of built.parts) {
          assertWatertightAndPositiveVolume(p.mesh);
        }
      }

      const gridPanel = makePanel(240, 240, 25, 25, false);
      for (let sr = 0; sr < 2; sr++) {
        for (let sc = 0; sc < 2; sc++) {
          const g = buildPanelMultiMaterialParts(gridPanel, baseFilament, {
            segCol: sc,
            segRow: sr,
            segCols: 2,
            segRows: 2,
            connectorStyle: style,
            seamShiplap: true,
            seamDarkEdgeEnabled: true,
          });
          expect(g.pocketCount).toBeGreaterThan(0);
          for (const p of g.parts) {
            assertWatertightAndPositiveVolume(p.mesh);
          }
        }
      }
    }
  });

  it('uses flat 90-degree retention faces, flat bridged lips, and ~1 mm hook engagement', () => {
    const panel = makePanel(120, 120, 13, 13);
    const builtHook = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'tab-hook',
      connectorClearanceMm: 0.1,
      seamShiplap: false,
      connectorElephantFootMm: 0,
    });
    const blackHook = builtHook.parts.find((p) => p.name === 'Black')!.mesh;
    const slotCenterX = getPocketPositionsAlongSeam(120)[0];
    const zLipHook = builtHook.pocketFloorZMm + TAB_HOOK_CAVITY_H_MM;

    const throatHalfWidths: number[] = [];
    const ledgeYs: number[] = [];
    let hasFlatCeiling = false;
    for (let i = 0; i < blackHook.vertices.length; i += 3) {
      const x = blackHook.vertices[i];
      const y = blackHook.vertices[i + 1];
      const z = blackHook.vertices[i + 2];
      const dx = Math.abs(x - slotCenterX);
      if (Math.abs(y - TAB_HOOK_THROAT_LEN_MM) < 0.01 && Math.abs(z - builtHook.pocketFloorZMm) < 0.02 && dx < 6.0) {
        ledgeYs.push(y);
        if (dx < 3.6) throatHalfWidths.push(dx);
      }
      if (Math.abs(z - zLipHook) < 0.01 && y >= TAB_HOOK_THROAT_LEN_MM - 0.01 && y <= 18.6 && dx > 3.5 && dx < 5.0) {
        hasFlatCeiling = true;
      }
    }
    expect(ledgeYs.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...ledgeYs) - Math.min(...ledgeYs)).toBeLessThan(1e-4);
    expect(hasFlatCeiling).toBe(true);

    const measuredThroatHalfW = Math.min(...throatHalfWidths);
    const hookMesh = buildTabHookConnectorMesh();
    const [, hookMaxX] = getMinMax(hookMesh, 0);
    const engagementPerSide = hookMaxX - measuredThroatHalfW;
    expect(engagementPerSide).toBeGreaterThanOrEqual(0.9);
    expect(engagementPerSide).toBeLessThanOrEqual(1.15);

    const flatRetYs: number[] = [];
    let hasFlatHookTop = false;
    for (let i = 0; i < hookMesh.vertices.length; i += 3) {
      const x = hookMesh.vertices[i];
      const y = hookMesh.vertices[i + 1];
      const z = hookMesh.vertices[i + 2];
      if (Math.abs(z) < 0.01 && y > 12.4 && y < 12.6 && x >= 2.99 && x <= 3.86) {
        flatRetYs.push(y);
      }
      if (Math.abs(z - TAB_HOOK_HEIGHT_MM) < 0.01 && x > 4.0 && y > 12.4) {
        hasFlatHookTop = true;
      }
    }
    expect(flatRetYs.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...flatRetYs) - Math.min(...flatRetYs)).toBeLessThan(1e-4);
    expect(hasFlatHookTop).toBe(true);

    const doveMesh = buildTabDovetailConnectorMesh();
    let hasFlatDoveStep = false;
    for (let i = 0; i < doveMesh.vertices.length; i += 3) {
      const y = doveMesh.vertices[i + 1];
      const z = doveMesh.vertices[i + 2];
      if (Math.abs(z - TAB_DOVETAIL_LATCH_STEP_Z_MM) < 0.01 && y > 16.5) {
        hasFlatDoveStep = true;
      }
    }
    expect(hasFlatDoveStep).toBe(true);

    const builtDove = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: 'tab-dovetail',
      seamShiplap: false,
      connectorElephantFootMm: 0,
    });
    const blackDove = builtDove.parts.find((p) => p.name === 'Black')!.mesh;
    const zLipDove = builtDove.pocketFloorZMm + TAB_DOVETAIL_LATCH_CAVITY_H_MM;
    let hasDoveCeiling = false;
    for (let i = 0; i < blackDove.vertices.length; i += 3) {
      const x = blackDove.vertices[i];
      const y = blackDove.vertices[i + 1];
      const z = blackDove.vertices[i + 2];
      if (Math.abs(z - zLipDove) < 0.01 && y > 16.5 && Math.abs(x - slotCenterX) < 3.0) {
        hasDoveCeiling = true;
      }
    }
    expect(hasDoveCeiling).toBe(true);
  });

  it('keeps PLA bending strain < 2%, seated strain 0, and interference well below 0.33 mm', () => {
    for (const clr of [...TAB_COUPON_CLEARANCE_STEPS_MM, 0.1 + TAB_PLATE_SHRINKAGE_PER_SIDE_MM]) {
      const h = computeTabHookMetrics(clr);
      expect(h.peakInsertionStrain).toBeLessThan(0.02);
      expect(h.seatedBendingStrain).toBe(0);
      expect(h.crushRibSeatedInterferenceMm).toBeLessThan(0.16);
      expect(h.retentionFaceAngleDeg).toBe(90);
      expect(h.withinStrainLimit).toBe(true);

      const d = computeTabDovetailMetrics(clr);
      expect(d.peakInsertionStrain).toBeLessThan(0.02);
      expect(d.seatedBendingStrain).toBe(0);
      expect(d.dovetailAngleDeg).toBeLessThan(11.31);
      expect(d.crushRibSeatedInterferenceMm).toBeLessThan(0.16);
      expect(d.retentionFaceAngleDeg).toBe(90);
      expect(d.withinStrainLimit).toBe(true);
    }
  });

  it('exports a single-color dual-variant tab test coupon with 3 clearance steps on 1 plate', async () => {
    const throatByHookClr: number[] = [];
    for (const variant of TAB_COUPON_VARIANTS) {
      const built = buildTabCouponVariantMeshes(variant, baseLayout, baseFilament);
      assertWatertightAndPositiveVolume(built.connectorMesh);
      if (built.wedgeMesh) assertWatertightAndPositiveVolume(built.wedgeMesh);
      expect(built.sideAParts.length).toBe(1);
      expect(built.sideBParts.length).toBe(1);
      expect(built.sideAParts[0].extruder).toBe(1);
      expect(built.sideBParts[0].extruder).toBe(1);
      assertWatertightAndPositiveVolume(built.sideAParts[0].mesh);
      assertWatertightAndPositiveVolume(built.sideBParts[0].mesh);
      expect(built.minBlackFloorMm).toBeGreaterThanOrEqual(CONNECTOR_MIN_BLACK_FLOOR_MM);

      let hasLabel = false;
      for (let i = 2; i < built.sideAParts[0].mesh.vertices.length; i += 3) {
        if (Math.abs(built.sideAParts[0].mesh.vertices[i] - (built.slabTopZMm + 0.4)) < 0.02) {
          hasLabel = true;
        }
      }
      expect(hasLabel).toBe(true);

      if (variant.style === 'tab-hook') {
        const px = getPocketPositionsAlongSeam(built.sideWidthMm)[0];
        const floorZ = built.totalZMm - built.slotDepthMm;
        let minHalfW = Infinity;
        for (let i = 0; i < built.sideAParts[0].mesh.vertices.length; i += 3) {
          const x = built.sideAParts[0].mesh.vertices[i];
          const y = built.sideAParts[0].mesh.vertices[i + 1];
          const z = built.sideAParts[0].mesh.vertices[i + 2];
          if (Math.abs(y - TAB_HOOK_THROAT_LEN_MM) < 0.02 && Math.abs(z - floorZ) < 0.02) {
            const dx = Math.abs(x - px);
            if (dx > 1.0 && dx < 4.0) minHalfW = Math.min(minHalfW, dx);
          }
        }
        throatByHookClr.push(minHalfW);
      }
    }
    expect(throatByHookClr.length).toBe(3);
    expect(throatByHookClr[1]).toBeGreaterThan(throatByHookClr[0]);
    expect(throatByHookClr[2]).toBeGreaterThan(throatByHookClr[1]);

    const res = await buildTabConnectorTestCoupon3mf(baseLayout, baseFilament);
    expect(res.plateCount).toBe(1);
    expect(res.variants.length).toBe(6);
    expect(new Set(res.variants.map((v) => v.style)).size).toBe(2);
    expect(new Set(res.variants.map((v) => v.slotWallClearanceMm)).size).toBe(3);

    const zip = await JSZip.loadAsync(await res.blob.arrayBuffer());
    const ms = await zip.file('Metadata/model_settings.config')!.async('string');
    const ps = JSON.parse(await zip.file('Metadata/project_settings.config')!.async('string'));
    expect(ps.filament_colour.length).toBe(1);
    expect(ms).not.toContain('key="extruder" value="2"');
    expect(ms).not.toContain('key="extruder" value="3"');
    for (const name of res.objectNames) {
      expect(ms).toContain(`value="${name}"`);
    }

    const delegated = await buildConnectorTestCoupon3mf(baseLayout, baseFilament);
    expect(delegated.filename).toBe('panelforge_tab_connector_test_coupon.3mf');
    expect(delegated.tabVariants?.length).toBe(6);
  });

  it('builds a watertight seated joint cutaway section mesh', () => {
    const section = buildSeatedJointSectionMesh(baseLayout, baseFilament);
    expect(section.triangles.length).toBeGreaterThan(0);
    assertWatertightAndPositiveVolume(section);
    const [minZ, maxZ] = getMinMax(section, 2);
    expect(minZ).toBeCloseTo(0, 3);
    expect(maxZ).toBeGreaterThan(4.0);
  });
});

describe('slide-mixed connectors', () => {
  const baseFilament: FilamentConfig = {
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
    grayLayers: 3,
    grayTDMm: 2.5,
    calibrationMode: 'td',
    measuredSteps: [],
    measuredGraySteps: [],
    resolutionMm: 10,
    curveSmoothing: 0,
    dithering: 'none',
    profileName: 'test',
  };

  const baseLayout: LayoutConfig = {
    panelCount: 1,
    panelWidthMm: 240,
    panelHeightMm: 240,
    gapMm: 10,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 2,
    connectorStyle: 'slide-mixed',
    slideSeamOrientation: 'vertical',
    connectorClearanceMm: 0.1,
    connectorElephantFootMm: 0,
    seamShiplap: true,
    seamDarkEdgeEnabled: false,
    seamContentAware: false,
    mappingMode: 'panel',
    imageScale: 1,
    imagePanX: 0,
    imagePanY: 0,
  };

  const makePanel = (
    widthMm: number,
    heightMm: number,
    cols: number,
    rows: number,
    withGray = false
  ): ProcessedPanel => {
    const layerGrid = new Uint8Array(cols * rows);
    const floatLayerGrid = new Float32Array(cols * rows);
    const backingGrid = withGray ? new Uint8Array(cols * rows) : undefined;
    for (let i = 0; i < cols * rows; i++) {
      layerGrid[i] = i % 5 === 0 ? 4 : 0;
      floatLayerGrid[i] = layerGrid[i];
      if (backingGrid) backingGrid[i] = i % 7 === 0 ? 1 : 0;
    }
    const img = {
      width: cols,
      height: rows,
      data: new Uint8ClampedArray(cols * rows * 4),
    } as ImageData;
    const sched = getLayerHeightSchedule({ ...baseFilament, useGrayFilament: withGray });
    return {
      id: 1,
      widthMm,
      heightMm,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid,
      floatLayerGrid,
      backingGrid,
      simulatedData: img,
      sourceData: img,
      layerMapData: img,
      maxZMm: sched.totalZMm,
      baseZMm: sched.backingZMm,
      triangleCount: 0,
    };
  };

  const parseBinaryStlToMesh = (stl: Uint8Array): MeshData => {
    const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    const triCount = view.getUint32(80, true);
    const verts: number[] = [];
    const tris: number[] = [];
    const map = new Map<string, number>();
    const addV = (x: number, y: number, z: number) => {
      const k = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
      const ex = map.get(k);
      if (ex !== undefined) return ex;
      const id = verts.length / 3;
      map.set(k, id);
      verts.push(x, y, z);
      return id;
    };
    let offset = 84;
    for (let i = 0; i < triCount; i++) {
      const a = addV(view.getFloat32(offset + 12, true), view.getFloat32(offset + 16, true), view.getFloat32(offset + 20, true));
      const b = addV(view.getFloat32(offset + 24, true), view.getFloat32(offset + 28, true), view.getFloat32(offset + 32, true));
      const c = addV(view.getFloat32(offset + 36, true), view.getFloat32(offset + 40, true), view.getFloat32(offset + 44, true));
      tris.push(a, b, c);
      offset += 50;
    }
    return { vertices: new Float32Array(verts), triangles: new Uint32Array(tris) };
  };

  const transformMesh = (
    mesh: MeshData,
    fn: (x: number, y: number, z: number) => [number, number, number]
  ): MeshData => {
    const out = new Float32Array(mesh.vertices.length);
    for (let i = 0; i < mesh.vertices.length; i += 3) {
      const [nx, ny, nz] = fn(mesh.vertices[i], mesh.vertices[i + 1], mesh.vertices[i + 2]);
      out[i] = nx;
      out[i + 1] = ny;
      out[i + 2] = nz;
    }
    return { vertices: out, triangles: mesh.triangles.slice() };
  };

  const getBounds = (mesh: MeshData): [number, number, number, number, number, number] => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < mesh.vertices.length; i += 3) {
      const x = mesh.vertices[i], y = mesh.vertices[i + 1], z = mesh.vertices[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    return [minX, minY, minZ, maxX, maxY, maxZ];
  };

  type Vec3 = [number, number, number];
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  const getTri = (mesh: MeshData, ti: number): [Vec3, Vec3, Vec3] => {
    const a = mesh.triangles[ti] * 3;
    const b = mesh.triangles[ti + 1] * 3;
    const c = mesh.triangles[ti + 2] * 3;
    const v = mesh.vertices;
    return [
      [v[a], v[a + 1], v[a + 2]],
      [v[b], v[b + 1], v[b + 2]],
      [v[c], v[c + 1], v[c + 2]],
    ];
  };

  const triAabb = (t: [Vec3, Vec3, Vec3]): [number, number, number, number, number, number] => [
    Math.min(t[0][0], t[1][0], t[2][0]),
    Math.min(t[0][1], t[1][1], t[2][1]),
    Math.min(t[0][2], t[1][2], t[2][2]),
    Math.max(t[0][0], t[1][0], t[2][0]),
    Math.max(t[0][1], t[1][1], t[2][1]),
    Math.max(t[0][2], t[1][2], t[2][2]),
  ];

  const aabbOverlap = (
    a: [number, number, number, number, number, number],
    b: [number, number, number, number, number, number],
    eps = 1e-4
  ): boolean =>
    a[3] > b[0] + eps && b[3] > a[0] + eps &&
    a[4] > b[1] + eps && b[4] > a[1] + eps &&
    a[5] > b[2] + eps && b[5] > a[2] + eps;

  const projectTri = (t: [Vec3, Vec3, Vec3], axis: Vec3): [number, number] => {
    const d0 = dot(t[0], axis);
    const d1 = dot(t[1], axis);
    const d2 = dot(t[2], axis);
    return [Math.min(d0, d1, d2), Math.max(d0, d1, d2)];
  };

  const trisIntersectStrict = (t1: [Vec3, Vec3, Vec3], t2: [Vec3, Vec3, Vec3], eps = 1e-4): boolean => {
    const e1: Vec3[] = [sub(t1[1], t1[0]), sub(t1[2], t1[1]), sub(t1[0], t1[2])];
    const e2: Vec3[] = [sub(t2[1], t2[0]), sub(t2[2], t2[1]), sub(t2[0], t2[2])];
    const n1 = cross(e1[0], sub(t1[2], t1[0]));
    const n2 = cross(e2[0], sub(t2[2], t2[0]));
    const testAxis = (axis: Vec3): boolean => {
      const lenSq = dot(axis, axis);
      if (lenSq < 1e-12) return true;
      const len = Math.sqrt(lenSq);
      const u: Vec3 = [axis[0] / len, axis[1] / len, axis[2] / len];
      const [mn1, mx1] = projectTri(t1, u);
      const [mn2, mx2] = projectTri(t2, u);
      return mx1 > mn2 + eps && mx2 > mn1 + eps;
    };
    if (!testAxis(n1) || !testAxis(n2)) return false;
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if (!testAxis(cross(e1[i], e2[j]))) return false;
      }
    }
    return true;
  };

  const pointInClosedMesh = (p: Vec3, mesh: MeshData): boolean => {
    let hits = 0;
    const dir: Vec3 = [1, 0.1371, 0.0731];
    for (let ti = 0; ti < mesh.triangles.length; ti += 3) {
      const [v0, v1, v2] = getTri(mesh, ti);
      const e1 = sub(v1, v0);
      const e2 = sub(v2, v0);
      const h = cross(dir, e2);
      const a = dot(e1, h);
      if (Math.abs(a) < 1e-9) continue;
      const f = 1 / a;
      const s = sub(p, v0);
      const u = f * dot(s, h);
      if (u < 0 || u > 1) continue;
      const q = cross(s, e1);
      const v = f * dot(dir, q);
      if (v < 0 || u + v > 1) continue;
      const t = f * dot(e2, q);
      if (t > 1e-6) hits++;
    }
    return hits % 2 === 1;
  };

  const meshesCollide = (a: MeshData, b: MeshData, eps = 1e-4): boolean => {
    const ba = getBounds(a);
    const bb = getBounds(b);
    if (!aabbOverlap(ba, bb, eps)) return false;
    const trisA: Array<{ t: [Vec3, Vec3, Vec3]; box: [number, number, number, number, number, number] }> = [];
    for (let i = 0; i < a.triangles.length; i += 3) {
      const t = getTri(a, i);
      const box = triAabb(t);
      if (aabbOverlap(box, bb, eps)) trisA.push({ t, box });
    }
    if (trisA.length === 0) return false;
    for (let j = 0; j < b.triangles.length; j += 3) {
      const t2 = getTri(b, j);
      const box2 = triAabb(t2);
      if (!aabbOverlap(box2, ba, eps)) continue;
      for (const item of trisA) {
        if (aabbOverlap(item.box, box2, eps) && trisIntersectStrict(item.t, t2, eps)) {
          return true;
        }
      }
    }
    const [va0, va1, va2] = getTri(a, 0);
    const ca: Vec3 = [(va0[0] + va1[0] + va2[0]) / 3, (va0[1] + va1[1] + va2[1]) / 3, (va0[2] + va1[2] + va2[2]) / 3];
    if (pointInClosedMesh(ca, b)) return true;
    const [vb0, vb1, vb2] = getTri(b, 0);
    const cb: Vec3 = [(vb0[0] + vb1[0] + vb2[0]) / 3, (vb0[1] + vb1[1] + vb2[1]) / 3, (vb0[2] + vb1[2] + vb2[2]) / 3];
    if (pointInClosedMesh(cb, a)) return true;
    return false;
  };

  it('exposes slide-mixed mode and swaps slide vs tab-hook seams accurately', () => {
    expect(DEFAULT_SLIDE_SEAM_ORIENTATION).toBe('vertical');
    expect(isSlideMixedStyle('slide-mixed')).toBe(true);
    expect(isConnectorEnabled('slide-mixed')).toBe(true);
    expect(resolveSeamConnectorKind('slide-mixed', 'vertical', 'vertical')).toBe('slide');
    expect(resolveSeamConnectorKind('slide-mixed', 'horizontal', 'vertical')).toBe('tab-hook');
    expect(resolveSeamConnectorKind('slide-mixed', 'horizontal', 'horizontal')).toBe('slide');
    expect(resolveSeamConnectorKind('slide-mixed', 'vertical', 'horizontal')).toBe('tab-hook');

    const parsedDefault = parseProjectConfig(
      JSON.stringify({
        layout: baseLayout,
        panels: [{ id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: null }],
        filament: baseFilament,
        tone: { brightness: 0, contrast: 0, gamma: 1, blackCrush: 0, whiteClip: 0, smoothing: 0, invert: false },
      })
    );
    expect(parsedDefault.layout.connectorStyle).toBe('slide-mixed');
    expect(parsedDefault.layout.slideSeamOrientation).toBe('vertical');

    const parsedSwapped = parseProjectConfig(
      JSON.stringify({
        layout: { ...baseLayout, slideSeamOrientation: 'horizontal' },
        panels: [{ id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: null }],
        filament: baseFilament,
        tone: { brightness: 0, contrast: 0, gamma: 1, blackCrush: 0, whiteClip: 0, smoothing: 0, invert: false },
      })
    );
    expect(parsedSwapped.layout.slideSeamOrientation).toBe('horizontal');

    const panel = makePanel(240, 240, 25, 25);
    const vertR1C1 = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 2,
      segRows: 2,
      connectorStyle: 'slide-mixed',
      slideSeamOrientation: 'vertical',
      seamShiplap: false,
      connectorElephantFootMm: 0,
    });
    const vertBlack = vertR1C1.parts.find((p) => p.name === 'Black')!.mesh;
    let vertHasDeepRight = false;
    let vertHasDeepBot = false;
    for (let i = 0; i < vertBlack.vertices.length; i += 3) {
      const x = vertBlack.vertices[i], y = vertBlack.vertices[i + 1], z = vertBlack.vertices[i + 2];
      if (Math.abs(z - vertR1C1.pocketFloorZMm) < 0.02) {
        if (x > 110 && x < 119 && y > 6) vertHasDeepRight = true;
        if (y > 1 && y < 20 && x < 105) vertHasDeepBot = true;
      }
    }
    expect(vertHasDeepRight).toBe(true);
    expect(vertHasDeepBot).toBe(false);

    const horizR1C1 = buildPanelMultiMaterialParts(panel, baseFilament, {
      segCol: 0,
      segRow: 0,
      segCols: 2,
      segRows: 2,
      connectorStyle: 'slide-mixed',
      slideSeamOrientation: 'horizontal',
      seamShiplap: false,
      connectorElephantFootMm: 0,
    });
    const horizBlack = horizR1C1.parts.find((p) => p.name === 'Black')!.mesh;
    let horizHasDeepRight = false;
    let horizHasDeepBot = false;
    for (let i = 0; i < horizBlack.vertices.length; i += 3) {
      const x = horizBlack.vertices[i], y = horizBlack.vertices[i + 1], z = horizBlack.vertices[i + 2];
      if (Math.abs(z - horizR1C1.pocketFloorZMm) < 0.02) {
        if (x > 100 && x < 119 && y > 20) horizHasDeepRight = true;
        if (y > 1 && y < 12) horizHasDeepBot = true;
      }
    }
    expect(horizHasDeepRight).toBe(false);
    expect(horizHasDeepBot).toBe(true);
  });

  it('builds manifold STLs, preserves >=0.60 mm floor across regimes, and satisfies mechanics checks', () => {
    for (const raw of [
      buildSlideRailMesh(),
      buildSlideRetainerMesh(),
      buildTabHookConnectorMesh(),
      buildTabHookWedgeMesh(),
    ]) {
      assertWatertightAndPositiveVolume(raw);
      const [, , minZ] = getBounds(raw);
      expect(minZ).toBeCloseTo(0, 4);
      const stl = meshToBinaryStl(raw);
      const parsed = parseBinaryStlToMesh(stl);
      assertWatertightAndPositiveVolume(parsed);
    }

    for (const clr of [...SLIDE_COUPON_CLEARANCE_STEPS_MM, 0.1 + TAB_PLATE_SHRINKAGE_PER_SIDE_MM]) {
      const m = computeSlideConnectorMetrics(clr);
      expect(m.dovetailAngleDeg).toBe(45);
      expect(m.retainerPeakStrain).toBeLessThan(0.02);
      expect(m.retainerSeatedStrain).toBe(0);
      expect(m.withinStrainLimit).toBe(true);
    }

    const regimes = [
      { baseLayers: 3, withGray: false, varLh: true },
      { baseLayers: 6, withGray: false, varLh: true },
      { baseLayers: 6, withGray: true, varLh: true },
      { baseLayers: 22, withGray: false, varLh: true },
      { baseLayers: 6, withGray: false, varLh: false },
    ];
    for (const r of regimes) {
      const fil: FilamentConfig = {
        ...baseFilament,
        baseLayers: r.baseLayers,
        useGrayFilament: r.withGray,
        variableLayerHeights: r.varLh,
      };
      const geom = resolveConnectorGeometry(fil, {
        connectorStyle: 'slide-mixed',
        isThreeColor: r.withGray,
      });
      expect(geom.pocketDepthMm).toBeCloseTo(SLIDE_SLOT_DEPTH_MM, 3);
      expect(geom.pocketFloorZMm).toBeGreaterThanOrEqual(
        geom.artTopZMm + CONNECTOR_MIN_BLACK_FLOOR_MM - 1e-4
      );
      expect(geom.bossTopZMm - TAB_SLOT_DEPTH_MM).toBeGreaterThanOrEqual(
        geom.artTopZMm + CONNECTOR_MIN_BLACK_FLOOR_MM - 1e-4
      );
      const panel = makePanel(240, 240, 25, 25, r.withGray);
      for (const orient of ['vertical', 'horizontal'] as const) {
        for (let sr = 0; sr < 2; sr++) {
          for (let sc = 0; sc < 2; sc++) {
            const built = buildPanelMultiMaterialParts(panel, fil, {
              segCol: sc,
              segRow: sr,
              segCols: 2,
              segRows: 2,
              connectorStyle: 'slide-mixed',
              slideSeamOrientation: orient,
              seamShiplap: true,
              seamDarkEdgeEnabled: true,
            });
            expect(built.pocketCount).toBeGreaterThan(0);
            for (const p of built.parts) {
              assertWatertightAndPositiveVolume(p.mesh);
            }
          }
        }
      }
    }
  });

  it('produces exact clearances per fit, facing vertical+horizontal seams, and a single-color non-overlapping coupon', async () => {
    const measuredRibClearances: number[] = [];
    const measuredOuterClearances: number[] = [];
    const measuredTabClearances: number[] = [];
    const railPrint = buildSlideRailMesh();
    const hookPrint = buildTabHookConnectorMesh();
    const wedgePrint = buildTabHookWedgeMesh();
    const shift = (m: MeshData, dx: number, dy: number, dz: number) =>
      transformMesh(m, (x, y, z) => [x + dx, y + dy, z + dz]);

    for (const v of SLIDE_COUPON_VARIANTS) {
      const built = buildSlideCouponVariantMeshes(v, baseLayout, baseFilament);
      expect(built.sideAParts.length).toBe(1);
      expect(built.sideBParts.length).toBe(1);
      expect(built.sideCParts.length).toBe(1);
      expect(built.sideAParts[0].extruder).toBe(1);
      expect(built.sideBParts[0].extruder).toBe(1);
      expect(built.sideCParts[0].extruder).toBe(1);
      const meshA = built.sideAParts[0].mesh;
      const meshB = built.sideBParts[0].mesh;
      const meshC = built.sideCParts[0].mesh;
      assertWatertightAndPositiveVolume(meshA);
      assertWatertightAndPositiveVolume(meshB);
      assertWatertightAndPositiveVolume(meshC);
      assertWatertightAndPositiveVolume(built.railMesh);
      assertWatertightAndPositiveVolume(built.retainerMesh);
      assertWatertightAndPositiveVolume(built.hookMesh);
      assertWatertightAndPositiveVolume(built.wedgeMesh);

      const floorZ = built.totalZMm - built.slideSlotDepthMm;
      const tabFloorZ = built.totalZMm - built.tabSlotDepthMm;
      const pos = getSlidePositionsAlongSeam(built.sideHeightMm, true, false)[0];
      const sRail = pos + getSlideRailCenterOffsetMm();
      const sBay = sRail + SLIDE_RAIL_LEN_MM + SLIDE_ENTRY_CLEARANCE_MM * 0.5;

      let ribUA = Infinity;
      let outerUA = -Infinity;
      for (let i = 0; i < meshA.vertices.length; i += 3) {
        const x = meshA.vertices[i], y = meshA.vertices[i + 1], z = meshA.vertices[i + 2];
        if (Math.abs(z - floorZ) < 0.02 && y > sRail - 11.2 && y < sRail + 10.99) {
          const u = built.sideAWidthMm - x;
          if (u > 1.5 && u < 4.5) ribUA = Math.min(ribUA, u);
          if (u > 7.5 && u < 9.0) outerUA = Math.max(outerUA, u);
        }
      }
      let ribUB = Infinity;
      let outerUB = -Infinity;
      for (let i = 0; i < meshB.vertices.length; i += 3) {
        const x = meshB.vertices[i], y = meshB.vertices[i + 1], z = meshB.vertices[i + 2];
        if (Math.abs(z - floorZ) < 0.02 && y > sRail - 11.2 && y < sRail + 10.99) {
          if (x > 1.5 && x < 4.5) ribUB = Math.min(ribUB, x);
          if (x > 7.5 && x < 9.0) outerUB = Math.max(outerUB, x);
        }
      }
      expect(SLIDE_RAIL_LEG_IN_BASE_U_MM - ribUA).toBeCloseTo(v.slotWallClearanceMm, 3);
      expect(outerUA - SLIDE_RAIL_LEG_OUT_BASE_U_MM).toBeCloseTo(v.slotWallClearanceMm, 3);
      expect(SLIDE_RAIL_LEG_IN_BASE_U_MM - ribUB).toBeCloseTo(v.slotWallClearanceMm, 3);
      expect(outerUB - SLIDE_RAIL_LEG_OUT_BASE_U_MM).toBeCloseTo(v.slotWallClearanceMm, 3);
      measuredRibClearances.push(SLIDE_RAIL_LEG_IN_BASE_U_MM - ribUA);
      measuredOuterClearances.push(outerUA - SLIDE_RAIL_LEG_OUT_BASE_U_MM);

      const meshBPlaced = shift(meshB, built.sideAWidthMm, 0, 0);
      expect(meshesCollide(meshA, meshBPlaced)).toBe(false);
      const seatedRail = transformMesh(railPrint, (x, y, z) => [
        built.sideAWidthMm + x,
        sRail + y,
        floorZ + 0.05 + (SLIDE_RAIL_HEIGHT_MM - z),
      ]);
      expect(meshesCollide(seatedRail, meshA)).toBe(false);
      expect(meshesCollide(seatedRail, meshBPlaced)).toBe(false);
      const railAtBay = transformMesh(railPrint, (x, y, z) => [
        built.sideAWidthMm + x,
        sBay + y,
        floorZ + 0.05 + (SLIDE_RAIL_HEIGHT_MM - z),
      ]);
      expect(meshesCollide(railAtBay, meshA)).toBe(false);
      expect(meshesCollide(railAtBay, meshBPlaced)).toBe(false);

      let tabHalfWA = Infinity;
      for (let i = 0; i < meshA.vertices.length; i += 3) {
        const x = meshA.vertices[i], y = meshA.vertices[i + 1], z = meshA.vertices[i + 2];
        if (Math.abs(z - tabFloorZ) < 0.02 && Math.abs(y - TAB_HOOK_THROAT_LEN_MM) < 0.05) {
          const dx = Math.abs(x - built.tabSlotXMm);
          if (dx > 2.0 && dx < 4.5) tabHalfWA = Math.min(tabHalfWA, dx);
        }
      }
      let tabHalfWC = Infinity;
      for (let i = 0; i < meshC.vertices.length; i += 3) {
        const x = meshC.vertices[i], y = meshC.vertices[i + 1], z = meshC.vertices[i + 2];
        if (Math.abs(z - tabFloorZ) < 0.02 && Math.abs(y - (built.sideCHeightMm - TAB_HOOK_THROAT_LEN_MM)) < 0.05) {
          const dx = Math.abs(x - built.tabSlotXMm);
          if (dx > 2.0 && dx < 4.5) tabHalfWC = Math.min(tabHalfWC, dx);
        }
      }
      expect(tabHalfWA - TAB_HOOK_SHAFT_HALF_W_MM).toBeCloseTo(v.slotWallClearanceMm, 3);
      expect(tabHalfWC - TAB_HOOK_SHAFT_HALF_W_MM).toBeCloseTo(v.slotWallClearanceMm, 3);
      measuredTabClearances.push(tabHalfWA - TAB_HOOK_SHAFT_HALF_W_MM);

      const meshCPlaced = shift(meshC, 0, -built.sideCHeightMm, 0);
      expect(meshesCollide(meshA, meshCPlaced)).toBe(false);
      const compressHookPreload = (mesh: MeshData, maxShaftHalfW: number): MeshData =>
        transformMesh(mesh, (x, y, z) => {
          const ay = Math.abs(y);
          let nx = x;
          let ny = y;
          if (ay >= 4.49 && ay <= 9.61 && Math.abs(x) > maxShaftHalfW) {
            nx = Math.sign(x) * maxShaftHalfW;
          }
          if (Math.abs(x) > 3.8 && ay > 12.4 && ay < 12.51) {
            ny = Math.sign(y) * 12.52;
          }
          return [nx, ny, z];
        });
      const seatedHook = transformMesh(
        compressHookPreload(hookPrint, TAB_HOOK_SHAFT_HALF_W_MM + v.slotWallClearanceMm - 0.02),
        (x, y, z) => [built.tabSlotXMm + x, y, tabFloorZ + 0.02 + z]
      );
      const seatedWedge = transformMesh(wedgePrint, (x, y, z) => [built.tabSlotXMm + x, y, tabFloorZ + 0.04 + TAB_SLOT_DEPTH_MM - z]);
      expect(meshesCollide(seatedHook, meshA)).toBe(false);
      expect(meshesCollide(seatedHook, meshCPlaced)).toBe(false);
      expect(meshesCollide(seatedWedge, meshA)).toBe(false);
      expect(meshesCollide(seatedWedge, meshCPlaced)).toBe(false);
      expect(meshesCollide(seatedWedge, seatedHook)).toBe(false);
    }

    expect(measuredRibClearances[1]).toBeGreaterThan(measuredRibClearances[0]);
    expect(measuredRibClearances[2]).toBeGreaterThan(measuredRibClearances[1]);
    expect(measuredOuterClearances[1]).toBeGreaterThan(measuredOuterClearances[0]);
    expect(measuredOuterClearances[2]).toBeGreaterThan(measuredOuterClearances[1]);
    expect(measuredTabClearances[1]).toBeGreaterThan(measuredTabClearances[0]);
    expect(measuredTabClearances[2]).toBeGreaterThan(measuredTabClearances[1]);

    const res = await buildSlideConnectorTestCoupon3mf(baseLayout, baseFilament);
    expect(res.plateCount).toBe(1);
    expect(res.variants.length).toBe(3);
    expect(res.objectNames.length).toBe(21);
    const zip = await JSZip.loadAsync(await res.blob.arrayBuffer());
    const ms = await zip.file('Metadata/model_settings.config')!.async('string');
    const ps = JSON.parse(await zip.file('Metadata/project_settings.config')!.async('string'));
    expect(ps.filament_colour.length).toBe(1);
    expect(ms).not.toContain('key="extruder" value="2"');
    expect(ms).not.toContain('key="extruder" value="3"');
    for (const name of res.objectNames) {
      expect(ms).toContain(`value="${name}"`);
    }

    const modelXml = await zip.file('3D/3dmodel.model')!.async('string');
    const objBoxes: Array<{ id: string; box: [number, number, number, number, number, number] }> = [];
    const meshMap = new Map<string, [number, number, number, number, number, number]>();
    const loadBoxesFromXml = (xml: string, prefix: string) => {
      const objRegex = /<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g;
      let om: RegExpExecArray | null;
      while ((om = objRegex.exec(xml)) !== null) {
        const body = om[2];
        const vRegex = /<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g;
        let vm: RegExpExecArray | null;
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        let hasV = false;
        while ((vm = vRegex.exec(body)) !== null) {
          hasV = true;
          const x = Number(vm[1]), y = Number(vm[2]), z = Number(vm[3]);
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
        if (hasV) meshMap.set(`${prefix}:${om[1]}`, [minX, minY, minZ, maxX, maxY, maxZ]);
      }
    };
    loadBoxesFromXml(modelXml, '');
    for (const filePath of Object.keys(zip.files)) {
      if (filePath.startsWith('3D/Objects/') && filePath.endsWith('.model')) {
        const subXml = await zip.file(filePath)!.async('string');
        loadBoxesFromXml(subXml, `/${filePath}`);
      }
    }
    const buildRegex = /<item\s+objectid="(\d+)"[^>]*transform="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = buildRegex.exec(modelXml)) !== null) {
      const nums = m[2].split(/\s+/).map(Number);
      const tx = nums[9], ty = nums[10], tz = nums[11];
      const compRegex = new RegExp(`<object id="${m[1]}"[^>]*>([\\s\\S]*?)</object>`);
      const cm = compRegex.exec(modelXml);
      if (!cm) continue;
      const cMatches = [...cm[1].matchAll(/<component\b([^>]*)\/>/g)];
      for (const c of cMatches) {
        const pMatch = /p:path="([^"]+)"/.exec(c[1]);
        const idMatch = /objectid="(\d+)"/.exec(c[1]);
        if (!idMatch) continue;
        const key = `${pMatch ? pMatch[1] : ''}:${idMatch[1]}`;
        const b = meshMap.get(key);
        if (!b) continue;
        objBoxes.push({
          id: `${m[1]}_${key}`,
          box: [b[0] + tx, b[1] + ty, b[2] + tz, b[3] + tx, b[4] + ty, b[5] + tz],
        });
      }
    }
    expect(objBoxes.length).toBe(21);
    for (const ob of objBoxes) {
      expect(ob.box[0]).toBeGreaterThanOrEqual(0);
      expect(ob.box[1]).toBeGreaterThanOrEqual(0);
      expect(ob.box[3]).toBeLessThanOrEqual(256);
      expect(ob.box[4]).toBeLessThanOrEqual(256);
    }
    for (let i = 0; i < objBoxes.length; i++) {
      for (let j = i + 1; j < objBoxes.length; j++) {
        if (objBoxes[i].id.split('_')[0] === objBoxes[j].id.split('_')[0]) continue;
        expect(aabbOverlap(objBoxes[i].box, objBoxes[j].box, 0.05)).toBe(false);
      }
    }

    const delegated = await buildConnectorTestCoupon3mf(baseLayout, baseFilament);
    expect(delegated.filename).toBe('panelforge_slide_connector_test_coupon.3mf');
    expect(delegated.slideVariants?.length).toBe(3);

    const plan2x2 = {
      segCols: 2,
      segRows: 2,
      sectionCount: 4,
      sectionWidthMm: 120,
      sectionHeightMm: 120,
      maxPlateSpanMm: 240,
    };
    const counts = countSlideMixedConnectorsForSectionPlan(plan2x2, 'vertical');
    expect(counts.slideCount).toBeGreaterThan(0);
    expect(counts.tabHookCount).toBeGreaterThan(0);
    const panel240 = makePanel(240, 240, 25, 25);
    const s0 = buildPanelMultiMaterialParts(panel240, baseFilament, {
      segCol: 0, segRow: 0, segCols: 2, segRows: 2, connectorStyle: 'slide-mixed',
    });
    const mp = await buildMultiPlateProject3mf(
      [{ name: 'r1c1', widthMm: s0.sectionWidthMm, heightMm: s0.sectionHeightMm, parts: s0.parts }],
      baseLayout,
      baseFilament,
      counts.totalCount,
      counts
    );
    expect(mp.plateCount).toBe(2);
    const mpZip = await JSZip.loadAsync(await mp.blob.arrayBuffer());
    const mpMs = await mpZip.file('Metadata/model_settings.config')!.async('string');
    expect(mpMs).toContain('value="Connector_Slide_Rails"');
    expect(mpMs).toContain('value="Connector_Slide_Retainers"');
    expect(mpMs).toContain('value="Connector_Tabs_Hooks"');
    expect(mpMs).toContain('value="Connector_Tabs_Wedges"');
  });

  it('locks the seated slide rail in 5 of 6 directions leaving only disengage free', () => {
    const railPrint = buildSlideRailMesh();
    const retPrint = buildSlideRetainerMesh();
    const panel = makePanel(160, 160, 17, 17);
    const zClear = 0.05;

    for (const orientation of ['vertical', 'horizontal'] as const) {
      for (const clr of SLIDE_COUPON_CLEARANCE_STEPS_MM) {
        const plateA = buildPanelMultiMaterialParts(panel, baseFilament, {
          segCol: 0,
          segRow: 0,
          segCols: orientation === 'vertical' ? 2 : 1,
          segRows: orientation === 'horizontal' ? 2 : 1,
          connectorStyle: 'slide-mixed',
          slideSeamOrientation: orientation,
          tabSlotWallClearanceMm: clr,
          seamShiplap: false,
          connectorElephantFootMm: 0,
        });
        const plateB = buildPanelMultiMaterialParts(panel, baseFilament, {
          segCol: orientation === 'vertical' ? 1 : 0,
          segRow: orientation === 'horizontal' ? 1 : 0,
          segCols: orientation === 'vertical' ? 2 : 1,
          segRows: orientation === 'horizontal' ? 2 : 1,
          connectorStyle: 'slide-mixed',
          slideSeamOrientation: orientation,
          tabSlotWallClearanceMm: clr,
          seamShiplap: false,
          connectorElephantFootMm: 0,
        });
        const rawA = plateA.parts.find((p) => p.name === 'Black')!.mesh;
        const rawB = plateB.parts.find((p) => p.name === 'Black')!.mesh;
        const meshA =
          orientation === 'vertical'
            ? rawA
            : transformMesh(rawA, (x, y, z) => [x, y + plateB.sectionHeightMm, z]);
        const meshB =
          orientation === 'vertical'
            ? transformMesh(rawB, (x, y, z) => [x + plateA.sectionWidthMm, y, z])
            : rawB;
        const floorZ = plateA.pocketFloorZMm;
        const seamLen = orientation === 'vertical' ? plateA.sectionHeightMm : plateA.sectionWidthMm;
        const sitePos = getSlidePositionsAlongSeam(seamLen, false, false)[0];
        const sRail = sitePos + getSlideRailCenterOffsetMm();
        const seamCoord = orientation === 'vertical' ? plateA.sectionWidthMm : plateB.sectionHeightMm;

        const seatedRail =
          orientation === 'vertical'
            ? transformMesh(railPrint, (x, y, z) => [
                seamCoord + x,
                sRail + y,
                floorZ + zClear + (SLIDE_RAIL_HEIGHT_MM - z),
              ])
            : transformMesh(railPrint, (x, y, z) => [
                sRail + y,
                seamCoord + x,
                floorZ + zClear + (SLIDE_RAIL_HEIGHT_MM - z),
              ]);

        const collidesAny = (m: MeshData) => meshesCollide(m, meshA) || meshesCollide(m, meshB);
        expect(collidesAny(seatedRail)).toBe(false);

        const shift = (m: MeshData, dx: number, dy: number, dz: number) =>
          transformMesh(m, (x, y, z) => [x + dx, y + dy, z + dz]);
        const vec = (dSlide: number, dPerp: number, dLift: number): [number, number, number] =>
          orientation === 'vertical' ? [dPerp, dSlide, dLift] : [dSlide, dPerp, dLift];

        const maxDisengage = SLIDE_RAIL_LEN_MM + SLIDE_ENTRY_CLEARANCE_MM * 0.5;
        for (let d = 0; d <= maxDisengage + 1e-6; d += 0.5) {
          const [dx, dy, dz] = vec(d, 0, 0);
          expect(collidesAny(shift(seatedRail, dx, dy, dz))).toBe(false);
        }
        const [ex, ey, ez] = vec(maxDisengage, 0, 0);
        const atBay = shift(seatedRail, ex, ey, ez);
        for (let dz = 0; dz <= 10.0; dz += 1.0) {
          expect(collidesAny(shift(atBay, 0, 0, dz))).toBe(false);
        }

        const firstCollision = (dSlideDir: number, dPerpDir: number, dLiftDir: number, maxDist: number) => {
          for (let d = 0.02; d <= maxDist + 1e-6; d += 0.02) {
            const [dx, dy, dz] = vec(dSlideDir * d, dPerpDir * d, dLiftDir * d);
            if (collidesAny(shift(seatedRail, dx, dy, dz))) return d;
          }
          return Infinity;
        };

        expect(firstCollision(-1, 0, 0, 0.4)).toBeLessThanOrEqual(0.3);
        expect(firstCollision(0, 1, 0, clr + 0.15)).toBeLessThanOrEqual(clr + 0.1);
        expect(firstCollision(0, -1, 0, clr + 0.15)).toBeLessThanOrEqual(clr + 0.1);
        expect(firstCollision(0, 0, 1, clr + 0.15)).toBeLessThanOrEqual(clr + 0.1);
        expect(firstCollision(0, 0, -1, 0.15)).toBeLessThanOrEqual(0.1);

        const sRet = sRail + SLIDE_RAIL_LEN_MM + SLIDE_ENTRY_CLEARANCE_MM * 0.5;
        const seatedRet =
          orientation === 'vertical'
            ? transformMesh(retPrint, (x, y, z) => [seamCoord + x, sRet + y, floorZ + zClear + z])
            : transformMesh(retPrint, (x, y, z) => [sRet + y, seamCoord + x, floorZ + zClear + z]);
        expect(collidesAny(seatedRet)).toBe(false);
        expect(meshesCollide(seatedRet, seatedRail)).toBe(false);
        const [bx, by, bz] = vec(0.5, 0, 0);
        expect(meshesCollide(shift(seatedRail, bx, by, bz), seatedRet)).toBe(true);
        expect(collidesAny(shift(seatedRet, 0, 0, 0.12))).toBe(true);

        const zCeiling = floorZ + SLIDE_RIB_TOP_H_MM;
        let hasFlatCeiling = false;
        for (let i = 0; i < meshA.vertices.length; i += 3) {
          const x = meshA.vertices[i], y = meshA.vertices[i + 1], z = meshA.vertices[i + 2];
          if (Math.abs(z - zCeiling) < 0.01) {
            const u = orientation === 'vertical' ? seamCoord - x : y - seamCoord;
            if (u >= SLIDE_DETENT_BAY_U0_MM - 0.01 && u <= SLIDE_DETENT_BAY_U1_MM + 0.01) {
              hasFlatCeiling = true;
            }
          }
        }
        expect(hasFlatCeiling).toBe(true);
      }
    }
  });

  it('proves collision-free 2x2 grid assembly order including last panel, rails, retainers, hook tabs, and wedges', () => {
    const panel = makePanel(240, 240, 25, 25);
    const railPrint = buildSlideRailMesh();
    const retPrint = buildSlideRetainerMesh();
    const hookPrint = buildTabHookConnectorMesh();
    const wedgePrint = buildTabHookWedgeMesh();
    const zClear = 0.05;

    const flexRetainer = (mesh: MeshData, deflectMm: number): MeshData =>
      transformMesh(mesh, (x, y, z) => {
        if (y > 10.1 && x < 7.3 && x > -5.3) {
          const t = Math.max(0, Math.min(1, (7.3 - x) / (7.3 - -3.6)));
          return [x, y - deflectMm * t, z];
        }
        return [x, y, z];
      });

    const squeezeHook = (mesh: MeshData, hookDeflectMm: number): MeshData =>
      transformMesh(mesh, (x, y, z) => {
        const ay = Math.abs(y);
        if (ay > TAB_HOOK_BRIDGE_HALF_LEN_MM && Math.abs(x) > 1.7) {
          const t = Math.max(0, Math.min(1, (ay - TAB_HOOK_BRIDGE_HALF_LEN_MM) / (12.44 - TAB_HOOK_BRIDGE_HALF_LEN_MM)));
          return [x - Math.sign(x) * hookDeflectMm * t, y, z];
        }
        return [x, y, z];
      });

    const hookPreloadRelaxed = transformMesh(hookPrint, (x, y, z) => {
      const ay = Math.abs(y);
      let ny = y;
      if (Math.abs(x) > 3.8 && ay > 12.4 && ay < 12.51) ny = Math.sign(y) * 12.52;
      return [x, ny, z];
    });
    const retFlexed = flexRetainer(retPrint, 0.65);
    const hookSqueezed = squeezeHook(hookPrint, 1.15);

    for (const orientation of ['vertical', 'horizontal'] as const) {
      const shift = (m: MeshData, dx: number, dy: number, dz: number) =>
        transformMesh(m, (x, y, z) => [x + dx, y + dy, z + dz]);

      const partsByKey = new Map<string, ReturnType<typeof buildPanelMultiMaterialParts>>();
      const meshByKey = new Map<string, MeshData>();
      for (let sr = 0; sr < 2; sr++) {
        for (let sc = 0; sc < 2; sc++) {
          const built = buildPanelMultiMaterialParts(panel, baseFilament, {
            segCol: sc,
            segRow: sr,
            segCols: 2,
            segRows: 2,
            connectorStyle: 'slide-mixed',
            slideSeamOrientation: orientation,
            tabSlotWallClearanceMm: 0.18,
            seamShiplap: true,
            connectorElephantFootMm: 0,
          });
          const key = `R${sr + 1}C${sc + 1}`;
          partsByKey.set(key, built);
          const ox = sc * 120;
          const oy = sr === 0 ? 120 : 0;
          meshByKey.set(key, shift(built.parts.find((p) => p.name === 'Black')!.mesh, ox, oy, 0));
        }
      }

      const floorZ = partsByKey.get('R1C1')!.pocketFloorZMm;
      const tabFloorZ = partsByKey.get('R1C1')!.bossTopZMm - TAB_SLOT_DEPTH_MM;
      const placedObjects: MeshData[] = [meshByKey.get('R2C2')!];

      const assertClearOfAll = (m: MeshData) => {
        for (const obj of placedObjects) {
          expect(meshesCollide(m, obj)).toBe(false);
        }
      };

      const insertSlideSeam = (seamOriginX: number, seamOriginY: number, adjStart: boolean, adjEnd: boolean) => {
        const positions = getSlidePositionsAlongSeam(120, adjStart, adjEnd);
        expect(positions.length).toBe(2);
        for (const sitePos of positions) {
          const sRail = sitePos + getSlideRailCenterOffsetMm();
          const sBay = sRail + SLIDE_RAIL_LEN_MM + SLIDE_ENTRY_CLEARANCE_MM * 0.5;
          const makeRail = (s: number, zBase: number) =>
            orientation === 'vertical'
              ? transformMesh(railPrint, (x, y, z) => [
                  seamOriginX + x,
                  seamOriginY + s + y,
                  zBase + (SLIDE_RAIL_HEIGHT_MM - z),
                ])
              : transformMesh(railPrint, (x, y, z) => [
                  seamOriginX + s + y,
                  seamOriginY + x,
                  zBase + (SLIDE_RAIL_HEIGHT_MM - z),
                ]);

          for (let z = floorZ + 12; z >= floorZ + zClear - 1e-6; z -= 0.5) {
            assertClearOfAll(makeRail(sBay, Math.max(floorZ + zClear, z)));
          }
          for (let s = sBay; s >= sRail - 1e-6; s -= 0.5) {
            assertClearOfAll(makeRail(Math.max(sRail, s), floorZ + zClear));
          }
          placedObjects.push(makeRail(sRail, floorZ + zClear));

          const makeRet = (src: MeshData, zBase: number) =>
            orientation === 'vertical'
              ? transformMesh(src, (x, y, z) => [seamOriginX + x, seamOriginY + sBay + y, zBase + z])
              : transformMesh(src, (x, y, z) => [seamOriginX + sBay + y, seamOriginY + x, zBase + z]);
          for (let z = floorZ + 12; z >= floorZ + zClear - 1e-6; z -= 0.5) {
            assertClearOfAll(makeRet(retFlexed, Math.max(floorZ + zClear, z)));
          }
          const seatedRet = makeRet(retPrint, floorZ + zClear);
          assertClearOfAll(seatedRet);
          placedObjects.push(seatedRet);
        }
      };

      const insertTabSeam = (seamOriginX: number, seamOriginY: number) => {
        const positions = getPocketPositionsAlongSeam(120);
        expect(positions.length).toBe(2);
        for (const tp of positions) {
          const makeHook = (src: MeshData, zBase: number) =>
            orientation === 'vertical'
              ? transformMesh(src, (x, y, z) => [seamOriginX + tp + x, seamOriginY + y, zBase + z])
              : transformMesh(src, (x, y, z) => [seamOriginX + y, seamOriginY + tp + x, zBase + z]);
          for (let z = tabFloorZ + 12; z >= tabFloorZ + 0.02 - 1e-6; z -= 1.0) {
            assertClearOfAll(makeHook(hookSqueezed, Math.max(tabFloorZ + 0.02, z)));
          }
          const seatedHook = makeHook(hookPreloadRelaxed, tabFloorZ + 0.02);
          assertClearOfAll(seatedHook);
          placedObjects.push(seatedHook);

          const makeWedge = (zTop: number) =>
            orientation === 'vertical'
              ? transformMesh(wedgePrint, (x, y, z) => [seamOriginX + tp + x, seamOriginY + y, zTop - z])
              : transformMesh(wedgePrint, (x, y, z) => [seamOriginX + y, seamOriginY + tp + x, zTop - z]);
          for (let zTop = tabFloorZ + 15; zTop >= tabFloorZ + TAB_SLOT_DEPTH_MM + 0.04 - 1e-6; zTop -= 1.0) {
            assertClearOfAll(makeWedge(Math.max(tabFloorZ + TAB_SLOT_DEPTH_MM + 0.04, zTop)));
          }
          placedObjects.push(makeWedge(tabFloorZ + TAB_SLOT_DEPTH_MM + 0.04));
        }
      };

      const lowerPlate = (key: string) => {
        const plateMesh = meshByKey.get(key)!;
        for (let z = 12; z >= 0; z -= 0.5) {
          assertClearOfAll(shift(plateMesh, 0, 0, z));
        }
        placedObjects.push(plateMesh);
      };

      lowerPlate('R2C1');
      if (orientation === 'vertical') {
        insertSlideSeam(120, 0, false, true);
      } else {
        insertTabSeam(120, 0);
      }

      lowerPlate('R1C2');
      if (orientation === 'vertical') {
        insertTabSeam(120, 120);
      } else {
        insertSlideSeam(120, 120, true, false);
      }

      lowerPlate('R1C1');
      if (orientation === 'vertical') {
        insertSlideSeam(120, 120, true, false);
        insertTabSeam(0, 120);
      } else {
        insertSlideSeam(0, 120, false, true);
        insertTabSeam(120, 120);
      }

      expect(placedObjects.length).toBe(20);
    }
  });
});
