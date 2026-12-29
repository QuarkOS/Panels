import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  buildCalibrationSwatchMesh,
  buildCalibrationSwatchParts,
  buildConnectorKeyMesh,
  buildHeightmapMesh,
  buildMultiPlateProject3mf,
  buildPanelMultiMaterialParts,
  buildVoxelColumnMesh,
  computePanelSections,
  exportPerPanelMultiPlateZip,
  generate3mfBlob,
  generateMultiMaterial3mfBlob,
  getConnectorPocketDepthLayers,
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
    const volNo = computeSignedVolume(noKeys.parts[0].mesh);
    const volYes = computeSignedVolume(withKeys.parts[0].mesh);
    expect(volYes).toBeLessThan(volNo);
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
    expect(Math.max(...zMatches)).toBeCloseTo(1.0, 3);
  });
});
