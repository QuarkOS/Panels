import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { assembleFastZipBlob, buildFastZipBlob, prepareFastZipEntry } from '../fastZip';
import { extractContoursAtThreshold } from '../vectorize';
import { processPanelPixels, processPanelRgba } from '../imageProcessor';
import { buildDualBackingPalette, getActiveCurve, getTotalDetailLayers } from '../calibration';
import {
  buildMultiPlateProject3mf,
  buildPanelMultiMaterialParts,
  DEFAULT_CONNECTOR_STYLE,
  generateMultiMaterial3mfBlob,
} from '../mesh3mf';
import type { FilamentConfig, LayoutConfig, ProcessedPanel, ToneConfig } from '../../types';

function makeFilament(useGray: boolean): FilamentConfig {
  return {
    orientation: 'face-down',
    layerHeightMm: 0.08,
    initialLayerHeightMm: 0.08,
    variableLayerHeights: true,
    earlyLayerHeightMm: 0.06,
    backingLayerHeightMm: 0.2,
    baseLayers: 6,
    whiteLayers: 10,
    whiteTDMm: 4.5,
    useGrayFilament: useGray,
    grayLayers: 3,
    grayTDMm: 3.0,
    calibrationMode: 'td',
    measuredSteps: [],
    measuredGraySteps: [],
    resolutionMm: 0.8,
    curveSmoothing: 1,
    dithering: 'none',
    profileName: 'Bambu Lab A1 0.4 nozzle',
  };
}

function makeLayout(): LayoutConfig {
  return {
    panelCount: 1,
    panelWidthMm: 80,
    panelHeightMm: 120,
    gapMm: 10,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 2,
    connectorStyle: DEFAULT_CONNECTOR_STYLE,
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
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

describe('Performance optimization parity & correctness', () => {
  it('fastZip produces valid ZIP archives readable by JSZip for DEFLATE and STORE entries', async () => {
    const bigPayload = new Uint8Array(128 * 1024);
    for (let i = 0; i < bigPayload.length; i++) {
      bigPayload[i] = (i * 31 + (i >> 7)) & 0xff;
    }
    const textPayload = 'PanelForge fastZip UTF-8 check — 3MF & ZIP parity\n'.repeat(200);

    const blob = await buildFastZipBlob([
      { name: 'nested/large.bin', data: bigPayload, compress: true },
      { name: 'stored.3mf', data: bigPayload.slice(0, 8192), compress: false },
      { name: 'PRINT_INSTRUCTIONS.txt', data: textPayload, compress: true },
    ]);

    const loaded = await JSZip.loadAsync(await blob.arrayBuffer());
    const binOut = await loaded.file('nested/large.bin')!.async('uint8array');
    const storedOut = await loaded.file('stored.3mf')!.async('uint8array');
    const textOut = await loaded.file('PRINT_INSTRUCTIONS.txt')!.async('string');

    expect(bytesEqual(binOut, bigPayload)).toBe(true);
    expect(bytesEqual(storedOut, bigPayload.slice(0, 8192))).toBe(true);
    expect(textOut).toBe(textPayload);
  });

  it('extractContoursAtThreshold handles >60 nested and disjoint loops via spatial grid', () => {
    // 129x129 grid with an 8x8 checkerboard of circular rings (64 islands, each with a hole)
    const cols = 129;
    const rows = 129;
    const grid = new Float32Array(cols * rows);
    const cellSpan = 16;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const lx = (c % cellSpan) - cellSpan / 2;
        const ly = (r % cellSpan) - cellSpan / 2;
        const d = Math.hypot(lx, ly);
        const inRing = d >= 2.2 && d <= 5.8;
        grid[r * cols + c] = inRing ? 10 : 0;
      }
    }

    const res = extractContoursAtThreshold(grid, cols, rows, 128, 128, 5, {
      smoothIterations: 1,
      simplifyToleranceMm: 0.05,
    });

    // 8x8 = 64 rings, each ring should have 1 outer loop and 1 hole
    expect(res.whitePolys.length).toBe(64);
    const withOneHole = res.whitePolys.filter((p) => p.holes.length === 1);
    expect(withOneHole.length).toBe(64);
    for (const poly of res.whitePolys) {
      expect(poly.outer.length).toBeGreaterThanOrEqual(4);
      expect(poly.holes[0].length).toBeGreaterThanOrEqual(4);
    }
  });

  it('greedy-merged 3-color seam-chamfered mesh has valid finite geometry and produces valid 3MF', async () => {
    const cols = 41;
    const rows = 61;
    const n = cols * rows;
    const layerGrid = new Uint8Array(n);
    const floatLayerGrid = new Float32Array(n);
    const fgGrid = new Uint8Array(n);
    const bgGrid = new Uint8Array(n);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const step = Math.round(((r + c) / (cols + rows)) * 10);
        layerGrid[idx] = step;
        floatLayerGrid[idx] = step;
        const isGray = c > cols * 0.3 && c < cols * 0.7;
        fgGrid[idx] = 2;
        bgGrid[idx] = isGray ? 1 : 0;
      }
    }

    const filament = makeFilament(true);
    const layout = makeLayout();
    const panel: ProcessedPanel = {
      id: 1,
      widthMm: 80,
      heightMm: 120,
      yOffsetMm: 0,
      cols,
      rows,
      layerGrid,
      floatLayerGrid,
      fgGrid,
      bgGrid,
      simulatedData: { data: new Uint8ClampedArray(0), width: 0, height: 0 } as ImageData,
      sourceData: { data: new Uint8ClampedArray(0), width: 0, height: 0 } as ImageData,
      layerMapData: { data: new Uint8ClampedArray(0), width: 0, height: 0 } as ImageData,
      maxZMm: 2.0,
      baseZMm: 1.2,
      triangleCount: 0,
    };

    const built = buildPanelMultiMaterialParts(panel, filament, {
      segCol: 0,
      segRow: 0,
      segCols: 1,
      segRows: 2,
      connectorStyle: layout.connectorStyle,
      connectorClearanceMm: layout.connectorClearanceMm,
      connectorDrawMm: layout.connectorDrawMm,
      connectorPocketDepthMm: layout.connectorPocketDepthMm,
      connectorProudMm: layout.connectorProudMm,
      connectorElephantFootMm: layout.connectorElephantFootMm,
      seamShiplap: true,
      seamDarkEdgeEnabled: true,
      seamDarkEdgeWidthMm: 0.45,
      seamDarkEdgeThreshold: 0.35,
    });

    expect(built.parts.length).toBeGreaterThanOrEqual(2);
    for (const part of built.parts) {
      expect(part.mesh.vertices.length).toBeGreaterThan(0);
      expect(part.mesh.triangles.length).toBeGreaterThan(0);
      expect(part.mesh.triangles.length % 3).toBe(0);

      const vCount = part.mesh.vertices.length / 3;
      for (let i = 0; i < part.mesh.triangles.length; i++) {
        expect(part.mesh.triangles[i]).toBeLessThan(vCount);
      }
      for (let i = 0; i < part.mesh.vertices.length; i++) {
        expect(Number.isFinite(part.mesh.vertices[i])).toBe(true);
      }
    }

    const { blob, plateCount } = await buildMultiPlateProject3mf(
      [
        {
          name: 'panel_01_s1',
          plateName: 'panel_01_s1',
          widthMm: built.sectionWidthMm,
          heightMm: built.sectionHeightMm,
          parts: built.parts,
        },
      ],
      layout,
      filament,
      0
    );

    expect(plateCount).toBe(1);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const modelXml = await zip.file('3D/Objects/object_1.model')!.async('string');
    expect(modelXml).toContain('<vertices>');
    expect(modelXml).toContain('<triangles>');
    expect(modelXml).toContain('</model>');
  });

  it('processPanelRgba produces consistent monotonic grids in 2-color and 3-color modes', () => {
    const cols = 32;
    const rows = 16;
    const rgba = new Uint8ClampedArray(cols * rows * 4);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = Math.round((c / (cols - 1)) * 255);
        const p = (r * cols + c) * 4;
        rgba[p] = v;
        rgba[p + 1] = v;
        rgba[p + 2] = v;
        rgba[p + 3] = 255;
      }
    }
    const tone: ToneConfig = {
      brightness: 0,
      contrast: 0,
      gamma: 1,
      blackCrush: 0,
      whiteClip: 100,
      smoothing: 0,
      invert: false,
    };

    const p2 = processPanelRgba(rgba, cols, rows, cols, rows, 80, 40, 0, 1, makeFilament(false), tone, {
      forExport: true,
    });
    expect(p2.layerGrid[0]).toBe(0);
    expect(p2.layerGrid[cols - 1]).toBe(10);
    expect(p2.simulatedData.width).toBeLessThanOrEqual(1);

    const p3 = processPanelRgba(rgba, cols, rows, cols, rows, 80, 40, 0, 1, makeFilament(true), tone, {
      forExport: true,
    });
    expect(p3.fgGrid).toBeDefined();
    expect(p3.bgGrid).toBeDefined();
    expect(p3.layerGrid.length).toBe(cols * rows);
  });

  it('pipelined prepareFastZipEntry + assembleFastZipBlob matches buildFastZipBlob output', async () => {
    const rawBin = new Uint8Array(64 * 1024);
    for (let i = 0; i < rawBin.length; i++) rawBin[i] = (i * 19 + (i >> 5)) & 0xff;
    const text = 'PanelForge pipelined ZIP entry check\n'.repeat(150);

    const prepared = await Promise.all([
      prepareFastZipEntry({ name: 'a.bin', data: rawBin, compress: true }),
      prepareFastZipEntry({ name: 'b.bin', data: rawBin.subarray(0, 4096), compress: false }),
      prepareFastZipEntry({ name: 'c.txt', data: text, compress: true }),
    ]);
    const blob = await assembleFastZipBlob(prepared);
    const loaded = await JSZip.loadAsync(await blob.arrayBuffer());

    expect(bytesEqual(await loaded.file('a.bin')!.async('uint8array'), rawBin)).toBe(true);
    expect(bytesEqual(await loaded.file('b.bin')!.async('uint8array'), rawBin.subarray(0, 4096))).toBe(true);
    expect(await loaded.file('c.txt')!.async('string')).toBe(text);
  });

  it('fast LUT processPanelPixels handles 2-color, 3-color, Bayer dither, and skipPreviewBytes accurately', () => {
    const cols = 16;
    const rows = 16;
    const rgba = new Uint8ClampedArray(cols * rows * 4);
    for (let i = 0; i < cols * rows; i++) {
      const v = i;
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
    const tone: ToneConfig = {
      brightness: 5,
      contrast: 10,
      gamma: 1.1,
      blackCrush: 2,
      whiteClip: 2,
      smoothing: 0,
      invert: false,
    };

    const fil2 = makeFilament(false);
    const curve2 = getActiveCurve(fil2);
    const steps2 = getTotalDetailLayers(fil2);
    const preview2 = processPanelPixels(rgba, cols, rows, tone, 0, steps2, curve2, null, false);
    const export2 = processPanelPixels(rgba, cols, rows, tone, 0, steps2, curve2, null, true);

    expect(bytesEqual(preview2.layerGrid, export2.layerGrid)).toBe(true);
    expect(preview2.simBytes.length).toBe(cols * rows * 4);
    expect(export2.simBytes.length).toBe(0);
    expect(export2.mapBytes.length).toBe(0);
    expect(preview2.layerGrid[0]).toBe(0);
    expect(preview2.layerGrid[cols * rows - 1]).toBe(steps2);

    const fil3 = makeFilament(true);
    const pal3 = buildDualBackingPalette(fil3);
    const steps3 = getTotalDetailLayers(fil3);
    const dither3 = processPanelPixels(rgba, cols, rows, tone, 0.08, steps3, curve2, pal3, false);
    expect(dither3.fgGrid?.length).toBe(cols * rows);
    expect(dither3.bgGrid?.length).toBe(cols * rows);
    expect(dither3.simBytes.length).toBe(cols * rows * 4);
  });

  it('closure-free 3MF XML byte writer formats negative, zero, fractional, and large indices accurately', async () => {
    const vertices = new Float32Array([
      0, -0.00001, 12.5,
      -3.25, 100.0004, 0.1234,
      999.9999, 42, -0.08,
    ]);
    const triangles = new Uint32Array([0, 1, 2]);
    const blob = await generateMultiMaterial3mfBlob(
      [
        {
          name: 'xml_edge_cases',
          parts: [{ name: 'Black', mesh: { vertices, triangles }, extruder: 1, colorHex: '#18181BFF' }],
        },
      ],
      {
        title: 'XML Edge Case Test',
        orientation: 'face-down',
        layerHeightMm: 0.08,
        baseLayers: 6,
        whiteLayers: 10,
        useGrayFilament: false,
        grayLayers: 0,
        profileName: 'Test',
      }
    );

    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const xml = await zip.file('3D/Objects/object_1.model')!.async('string');
    expect(xml).toContain('<vertex x="0" y="0" z="12.5"/>');
    expect(xml).toContain('<vertex x="-3.25" y="100.0004" z="0.1234"/>');
    expect(xml).toContain('<vertex x="999.9999" y="42" z="-0.08"/>');
    expect(xml).toContain('<triangle v1="0" v2="1" v3="2"/>');
  });
});
