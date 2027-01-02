import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDualBackingPalette,
  getActiveCurve,
  getLayerHeightSchedule,
  getTotalDetailLayers,
} from '../calibration';
import { processPanelPixels } from '../imageProcessor';
import { buildPanelMultiMaterialParts, buildVoxelColumnMesh } from '../mesh3mf';
import { extractContoursAtThreshold, signedPolygonArea } from '../vectorize';
import {
  isPanelsWasmReady,
  setPanelsWasmDisabledForTest,
} from '../wasm/panelsWasm';
import type { FilamentConfig, MeshData, ProcessedPanel, ToneConfig } from '../../types';

function makeFilament(useGray: boolean): FilamentConfig {
  return {
    orientation: 'face-down',
    layerHeightMm: 0.08,
    initialLayerHeightMm: 0.08,
    variableLayerHeights: false,
    earlyLayerHeightMm: 0.06,
    backingLayerHeightMm: 0.2,
    baseLayers: 6,
    whiteLayers: 10,
    whiteTDMm: 4.5,
    useGrayFilament: useGray,
    grayLayers: useGray ? 4 : 0,
    grayTDMm: 2.5,
    calibrationMode: 'td',
    measuredSteps: [],
    measuredGraySteps: [],
    resolutionMm: 1.0,
    curveSmoothing: 2,
    dithering: 'bayer',
    profileName: 'ParityTest',
  };
}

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

function assertWatertight(mesh: MeshData): void {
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
  for (const [key, count] of edgeCounts.entries()) {
    expect(count).toBe(1);
    const [u, v] = key.split('->');
    expect(edgeCounts.has(`${v}->${u}`)).toBe(true);
  }
}

describe('Blood WASM kernel parity', () => {
  afterEach(() => {
    setPanelsWasmDisabledForTest(false);
  });

  it('instantiates freestanding Blood WASM synchronously in Node/Vitest', () => {
    expect(isPanelsWasmReady()).toBe(true);
  });

  it('matches TypeScript fallback for processPanelPixels in single-curve mode', () => {
    const fil = makeFilament(false);
    const curve = getActiveCurve(fil);
    const totalSteps = getTotalDetailLayers(fil);
    const cols = 32;
    const rows = 24;
    const src = new Uint8ClampedArray(cols * rows * 4);
    for (let i = 0; i < cols * rows; i++) {
      src[i * 4] = (i * 37) & 255;
      src[i * 4 + 1] = (i * 73 + 19) & 255;
      src[i * 4 + 2] = (i * 113 + 53) & 255;
      src[i * 4 + 3] = 255;
    }
    const tone: ToneConfig = {
      brightness: 10,
      contrast: 15,
      gamma: 1.0,
      blackCrush: 5,
      whiteClip: 5,
      smoothing: 0,
      invert: false,
    };
    const dither = 1 / Math.max(4, totalSteps * 1.1);

    setPanelsWasmDisabledForTest(false);
    const wasmOut = processPanelPixels(src, cols, rows, tone, dither, totalSteps, curve, null);

    setPanelsWasmDisabledForTest(true);
    const tsOut = processPanelPixels(src, cols, rows, tone, dither, totalSteps, curve, null);

    expect(Array.from(wasmOut.layerGrid)).toEqual(Array.from(tsOut.layerGrid));
    expect(Array.from(wasmOut.simBytes)).toEqual(Array.from(tsOut.simBytes));
    expect(Array.from(wasmOut.mapBytes)).toEqual(Array.from(tsOut.mapBytes));
    for (let i = 0; i < wasmOut.floatLayerGrid.length; i++) {
      expect(Math.abs(wasmOut.floatLayerGrid[i] - tsOut.floatLayerGrid[i])).toBeLessThan(1e-3);
    }
  });

  it('matches TypeScript fallback for processPanelPixels in 3-color multi-palette mode with gamma', () => {
    const fil: FilamentConfig = {
      ...makeFilament(true),
      activeRamps: ['white-on-black', 'white-on-gray', 'gray-on-black'],
    };
    const curve = getActiveCurve(fil);
    const palette = buildDualBackingPalette(fil);
    const totalSteps = getTotalDetailLayers(fil);
    const cols = 40;
    const rows = 30;
    const src = new Uint8ClampedArray(cols * rows * 4);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = (r * cols + c) * 4;
        const v = Math.round(((r * cols + c) / (cols * rows - 1)) * 255);
        src[idx] = v;
        src[idx + 1] = v;
        src[idx + 2] = v;
        src[idx + 3] = 255;
      }
    }
    const tone: ToneConfig = {
      brightness: -5,
      contrast: 12,
      gamma: 1.25,
      blackCrush: 3,
      whiteClip: 4,
      smoothing: 0,
      invert: true,
    };
    const dither = 1 / Math.max(4, totalSteps * 1.1);

    setPanelsWasmDisabledForTest(false);
    const wasmOut = processPanelPixels(src, cols, rows, tone, dither, totalSteps, curve, palette);

    setPanelsWasmDisabledForTest(true);
    const tsOut = processPanelPixels(src, cols, rows, tone, dither, totalSteps, curve, palette);

    // Allow at most a tiny number of boundary pixels to differ by 1 step due to 1025-entry tone LUT
    let layerDiffs = 0;
    for (let i = 0; i < wasmOut.layerGrid.length; i++) {
      if (wasmOut.layerGrid[i] !== tsOut.layerGrid[i]) layerDiffs++;
    }
    expect(layerDiffs).toBeLessThanOrEqual(2);
    expect(wasmOut.fgGrid?.length).toBe(cols * rows);
    expect(wasmOut.bgGrid?.length).toBe(cols * rows);
  });

  it('matches TypeScript fallback for extractContoursAtThreshold on nested islands and custom coords', () => {
    const cols = 36;
    const rows = 36;
    const field = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const dx = c - 17.5;
        const dy = r - 17.5;
        const dist = Math.hypot(dx, dy);
        // Concentric rings: outer white ring, middle black hole, center white island
        let v = 0;
        if (dist < 14 && dist > 8) v = 4;
        if (dist < 4) v = 4;
        field[r * cols + c] = v;
      }
    }
    const xCoords = Array.from({ length: cols }, (_, i) => (i / (cols - 1)) * 60);
    const yCoords = Array.from({ length: rows }, (_, i) => ((rows - 1 - i) / (rows - 1)) * 60);

    setPanelsWasmDisabledForTest(false);
    const wasmContours = extractContoursAtThreshold(field, cols, rows, 60, 60, 1.5, {
      smoothIterations: 2,
      simplifyToleranceMm: 0.08,
      xCoords,
      yCoords,
    });

    setPanelsWasmDisabledForTest(true);
    const tsContours = extractContoursAtThreshold(field, cols, rows, 60, 60, 1.5, {
      smoothIterations: 2,
      simplifyToleranceMm: 0.08,
      xCoords,
      yCoords,
    });

    expect(wasmContours.loops.length).toBe(tsContours.loops.length);
    expect(wasmContours.whitePolys.length).toBe(tsContours.whitePolys.length);
    expect(wasmContours.blackPolys.length).toBe(tsContours.blackPolys.length);

    const wasmAreaSum = wasmContours.loops.reduce((s, l) => s + Math.abs(signedPolygonArea(l)), 0);
    const tsAreaSum = tsContours.loops.reduce((s, l) => s + Math.abs(signedPolygonArea(l)), 0);
    expect(Math.abs(wasmAreaSum - tsAreaSum)).toBeLessThan(1e-2);
  });

  it('matches TypeScript fallback volume & watertightness for 3-color seam-chamfered voxel meshes with massive triangle reduction', () => {
    const fil = makeFilament(true);
    const cols = 40;
    const rows = 40;
    const layerGrid = new Uint8Array(cols * rows);
    const fgGrid = new Uint8Array(cols * rows);
    const bgGrid = new Uint8Array(cols * rows);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        layerGrid[idx] = r < 14 ? 0 : r < 28 ? 5 : 10;
        fgGrid[idx] = 2;
        bgGrid[idx] = c < 20 ? 0 : 1;
      }
    }
    const schedule = getLayerHeightSchedule(fil);
    const panel: ProcessedPanel = {
      id: 1,
      widthMm: 80,
      heightMm: 80,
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

    const opts = {
      segCols: 1,
      segRows: 2,
      segCol: 0,
      segRow: 0,
      connectorStyle: 'tab-hook' as const,
      connectorElephantFootMm: 0.15,
    };

    setPanelsWasmDisabledForTest(false);
    const wasmBuilt = buildPanelMultiMaterialParts(panel, fil, opts);

    setPanelsWasmDisabledForTest(true);
    const tsBuilt = buildPanelMultiMaterialParts(panel, fil, opts);

    expect(wasmBuilt.parts.length).toBe(tsBuilt.parts.length);
    for (let i = 0; i < wasmBuilt.parts.length; i++) {
      const wp = wasmBuilt.parts[i];
      const tp = tsBuilt.parts[i];
      expect(wp.name).toBe(tp.name);
      assertWatertight(wp.mesh);
      const wVol = computeSignedVolume(wp.mesh);
      const tVol = computeSignedVolume(tp.mesh);
      expect(wVol).toBeGreaterThan(0);
      expect(Math.abs(wVol - tVol)).toBeLessThan(1e-2);
    }

    const wasmTris = wasmBuilt.parts.reduce((s, p) => s + p.mesh.triangles.length / 3, 0);
    const tsTris = tsBuilt.parts.reduce((s, p) => s + p.mesh.triangles.length / 3, 0);
    // Both Blood WASM and the updated TS fallback perform seam-aware 2D greedy merging
    // (unmerged 40x20x3-color voxel columns would exceed 19,000 triangles).
    expect(wasmTris).toBeLessThan(2000);
    expect(wasmTris).toBeLessThanOrEqual(tsTris);

    // Also verify buildVoxelColumnMesh parity directly
    const lo = new Uint8Array(16).fill(0);
    const hi = new Uint8Array(16).fill(3);
    setPanelsWasmDisabledForTest(false);
    const wSimple = buildVoxelColumnMesh(20, 20, 4, 4, 0.08, lo, hi);
    setPanelsWasmDisabledForTest(true);
    const tSimple = buildVoxelColumnMesh(20, 20, 4, 4, 0.08, lo, hi);
    expect(wSimple.triangles.length).toBe(tSimple.triangles.length);
    expect(Math.abs(computeSignedVolume(wSimple) - computeSignedVolume(tSimple))).toBeLessThan(1e-3);
  });

  it('matches TypeScript fallback byte-for-byte for 3MF XML vertex/triangle serialization', async () => {
    const { generateMultiMaterial3mfBytes } = await import('../mesh3mf');
    const vertices = new Float32Array([
      0, -0.00001, 12.5,
      -3.25, 100.0004, 0.1234,
      999.9999, 42, -0.08,
    ]);
    const triangles = new Uint32Array([0, 1, 2]);
    const groups = [
      {
        name: 'xml_parity',
        parts: [{ name: 'Black', mesh: { vertices, triangles }, extruder: 1 as const, colorHex: '#18181BFF' }],
      },
    ];
    const meta = {
      title: 'XML Parity',
      orientation: 'face-down' as const,
      layerHeightMm: 0.08,
      baseLayers: 6,
      whiteLayers: 10,
      useGrayFilament: false,
      grayLayers: 0,
      profileName: 'ParityTest',
    };

    const JSZip = (await import('jszip')).default;
    setPanelsWasmDisabledForTest(false);
    const wasmZipBytes = await generateMultiMaterial3mfBytes(groups, meta);
    const wasmXml = await (await JSZip.loadAsync(wasmZipBytes)).file('3D/Objects/object_1.model')!.async('string');

    setPanelsWasmDisabledForTest(true);
    const tsZipBytes = await generateMultiMaterial3mfBytes(groups, meta);
    const tsXml = await (await JSZip.loadAsync(tsZipBytes)).file('3D/Objects/object_1.model')!.async('string');

    expect(wasmXml).toBe(tsXml);
  });
});
