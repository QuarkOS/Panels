import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { FilamentConfig, LayoutConfig } from '../../types';
import { getPocketPositionsAlongSeam } from '../mesh3mf';
import {
  computePreviewSeamGeometry,
  disposeObject3D,
  PREVIEW_POCKET_LENGTH_MM,
  PREVIEW_POCKET_WIDTH_MM,
} from '../previewSeams';

function makeFilament(overrides?: Partial<FilamentConfig>): FilamentConfig {
  return {
    orientation: 'face-down',
    layerHeightMm: 0.08,
    initialLayerHeightMm: 0.16,
    variableLayerHeights: true,
    earlyLayerHeightMm: 0.06,
    backingLayerHeightMm: 0.2,
    baseLayers: 6,
    whiteLayers: 10,
    whiteTDMm: 2.0,
    useGrayFilament: false,
    grayLayers: 4,
    grayTDMm: 0.8,
    calibrationMode: 'td',
    measuredSteps: Array.from({ length: 11 }, (_, i) => i / 10),
    measuredGraySteps: Array.from({ length: 11 }, (_, i) => i / 10),
    resolutionMm: 0.4,
    curveSmoothing: 1,
    dithering: 'none',
    profileName: 'Test',
    ...overrides,
  };
}

function makeLayout(overrides?: Partial<LayoutConfig>): LayoutConfig {
  return {
    panelCount: 1,
    panelWidthMm: 400,
    panelHeightMm: 400,
    gapMm: 20,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 0,
    connectorStyle: 'tab-hook',
    connectorClearanceMm: 0.1,
    seamContentAware: true,
    seamSearchWindowMm: 10,
    mappingMode: 'wall',
    imageScale: 1,
    imagePanX: 0,
    imagePanY: 0,
    ...overrides,
  };
}

function makeUniformPanel(widthMm: number, heightMm: number, cols = 101, rows = 101, step = 5) {
  const layerGrid = new Uint8Array(cols * rows).fill(step);
  const floatLayerGrid = new Float32Array(cols * rows).fill(step);
  return {
    cols,
    rows,
    widthMm,
    heightMm,
    layerGrid,
    floatLayerGrid,
  };
}

describe('computePreviewSeamGeometry', () => {
  it('returns no seams and no pockets when panel fits in a single section (sectionCount === 1)', () => {
    const panel = makeUniformPanel(180, 200);
    const filament = makeFilament();
    const layout = makeLayout({ plateWidthMm: 256, plateHeightMm: 256, sectionsPerPanel: 0 });

    const result = computePreviewSeamGeometry(panel, filament, layout);

    expect(result.plan.sectionCount).toBe(1);
    expect(result.seams).toHaveLength(0);
    expect(result.pockets).toHaveLength(0);
  });

  it('produces 1 horizontal seam, 1 vertical seam, and perpendicular pockets on all 4 internal edges for a 2x2 grid', () => {
    const panel = makeUniformPanel(400, 400);
    const filament = makeFilament();
    const layout = makeLayout({
      plateWidthMm: 256,
      plateHeightMm: 256,
      sectionsPerPanel: 0,
      seamContentAware: false,
    });

    const result = computePreviewSeamGeometry(panel, filament, layout);

    expect(result.plan.segCols).toBe(2);
    expect(result.plan.segRows).toBe(2);
    expect(result.plan.sectionCount).toBe(4);

    const hSeams = result.seams.filter((s) => s.axis === 'horizontal');
    const vSeams = result.seams.filter((s) => s.axis === 'vertical');
    expect(hSeams).toHaveLength(1);
    expect(vSeams).toHaveLength(1);
    expect(hSeams[0].backWorldCoord).toBeCloseTo(0, 3);
    expect(vSeams[0].backWorldCoord).toBeCloseTo(0, 3);

    // Each internal segment edge is 200 mm -> getPocketPositionsAlongSeam(200) has 3 pockets
    const expectedPerEdge = getPocketPositionsAlongSeam(200);
    expect(expectedPerEdge).toHaveLength(3);

    const hPockets = result.pockets.filter((p) => p.axis === 'horizontal');
    const vPockets = result.pockets.filter((p) => p.axis === 'vertical');
    // 2 column segments along the horizontal seam, 2 row segments along the vertical seam
    expect(hPockets).toHaveLength(expectedPerEdge.length * 2);
    expect(vPockets).toHaveLength(expectedPerEdge.length * 2);

    // Horizontal seam pockets are oriented along Z (8.4 x 18), vertical along X (18 x 8.4)
    for (const p of hPockets) {
      expect(p.sizeX).toBe(PREVIEW_POCKET_WIDTH_MM);
      expect(p.sizeZ).toBe(PREVIEW_POCKET_LENGTH_MM);
      expect(p.z).toBeCloseTo(0, 3);
    }
    for (const p of vPockets) {
      expect(p.sizeX).toBe(PREVIEW_POCKET_LENGTH_MM);
      expect(p.sizeZ).toBe(PREVIEW_POCKET_WIDTH_MM);
      expect(p.x).toBeCloseTo(0, 3);
    }
  });

  it('applies content-aware seam shifts and mirrors vertical front-view seam coordinates in face-down mode', () => {
    const cols = 101;
    const rows = 101;
    const widthMm = 400;
    const heightMm = 400;
    // Uniform bright image with a dark horizontal band at row 52 (~208mm) and dark vertical band at source col 47 (~188mm)
    const layerGrid = new Uint8Array(cols * rows).fill(10);
    const floatLayerGrid = new Float32Array(cols * rows).fill(10);
    for (let c = 0; c < cols; c++) {
      layerGrid[52 * cols + c] = 0;
      floatLayerGrid[52 * cols + c] = 0;
    }
    for (let r = 0; r < rows; r++) {
      layerGrid[r * cols + 47] = 0;
      floatLayerGrid[r * cols + 47] = 0;
    }

    const panel = { cols, rows, widthMm, heightMm, layerGrid, floatLayerGrid };
    const layout = makeLayout({
      plateWidthMm: 256,
      plateHeightMm: 256,
      sectionsPerPanel: 0,
      seamContentAware: true,
      seamSearchWindowMm: 20,
    });

    const faceDownResult = computePreviewSeamGeometry(panel, makeFilament({ orientation: 'face-down' }), layout);
    const hSeam = faceDownResult.seams.find((s) => s.axis === 'horizontal')!;
    const vSeam = faceDownResult.seams.find((s) => s.axis === 'vertical')!;

    // Horizontal seam shifts to row 52 (208mm -> world Z = +8mm)
    expect(hSeam.backPosMm).toBeCloseTo(208, 1);
    expect(hSeam.frontPosMm).toBeCloseTo(208, 1);
    expect(hSeam.shiftMm).toBeCloseTo(8, 1);

    // Vertical seam in face-down print space: srcC = 47 => localC = 100 - 47 = 53 (212mm)
    // On front view (unmirrored), it lands at 400 - 212 = 188mm (world X = -12mm), matching source col 47
    expect(vSeam.backPosMm).toBeCloseTo(212, 1);
    expect(vSeam.frontPosMm).toBeCloseTo(188, 1);
    expect(vSeam.backWorldCoord).toBeCloseTo(12, 1);
    expect(vSeam.frontWorldCoord).toBeCloseTo(-12, 1);

    // In face-up mode, vertical seam is not mirrored
    const faceUpResult = computePreviewSeamGeometry(panel, makeFilament({ orientation: 'face-up' }), layout);
    const vSeamFaceUp = faceUpResult.seams.find((s) => s.axis === 'vertical')!;
    expect(vSeamFaceUp.backPosMm).toBeCloseTo(188, 1);
    expect(vSeamFaceUp.frontPosMm).toBeCloseTo(188, 1);
    expect(vSeamFaceUp.frontWorldCoord).toBeCloseTo(-12, 1);
  });

  it('scales pocket counts dynamically with seam segment length using getPocketPositionsAlongSeam', () => {
    // 1x2 panel of width 220mm -> 1 horizontal seam of length 220mm -> round(220/70) = 3 pockets
    const widePanel = makeUniformPanel(220, 400);
    const wideResult = computePreviewSeamGeometry(
      widePanel,
      makeFilament(),
      makeLayout({ plateWidthMm: 256, plateHeightMm: 256, sectionsPerPanel: 0, seamContentAware: false })
    );
    expect(wideResult.plan.segCols).toBe(1);
    expect(wideResult.plan.segRows).toBe(2);
    expect(wideResult.pockets).toHaveLength(getPocketPositionsAlongSeam(220).length);

    // 1x2 panel of width 100mm -> 1 horizontal seam of length 100mm -> max(2, round(100/70)) = 2 pockets
    const narrowPanel = makeUniformPanel(100, 400);
    const narrowResult = computePreviewSeamGeometry(
      narrowPanel,
      makeFilament(),
      makeLayout({ plateWidthMm: 256, plateHeightMm: 256, sectionsPerPanel: 0, seamContentAware: false })
    );
    expect(narrowResult.pockets).toHaveLength(getPocketPositionsAlongSeam(100).length);
    expect(wideResult.pockets.length).toBeGreaterThan(narrowResult.pockets.length);
  });

  it('omits pockets while keeping seam lines when connectors are disabled', () => {
    const panel = makeUniformPanel(400, 400);
    const result = computePreviewSeamGeometry(
      panel,
      makeFilament(),
      makeLayout({
        plateWidthMm: 256,
        plateHeightMm: 256,
        sectionsPerPanel: 0,
        connectorStyle: 'none',
        seamContentAware: false,
      })
    );

    expect(result.seams).toHaveLength(2);
    expect(result.pockets).toHaveLength(0);
  });
});

describe('disposeObject3D', () => {
  it('disposes geometries, single materials, material arrays, textures, and GridHelper without double disposal', () => {
    const root = new THREE.Group();

    const sharedMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    const sharedMatDispose = vi.spyOn(sharedMat, 'dispose');

    const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const texDispose = vi.spyOn(tex, 'dispose');

    const texturedMat = new THREE.MeshStandardMaterial({ map: tex });
    const texturedMatDispose = vi.spyOn(texturedMat, 'dispose');

    const geom1 = new THREE.BoxGeometry(10, 2, 10);
    const geom1Dispose = vi.spyOn(geom1, 'dispose');
    const mesh1 = new THREE.Mesh(geom1, [sharedMat, texturedMat, sharedMat]);
    root.add(mesh1);

    const geom2 = new THREE.PlaneGeometry(10, 10);
    const geom2Dispose = vi.spyOn(geom2, 'dispose');
    const mesh2 = new THREE.Mesh(geom2, sharedMat);
    root.add(mesh2);

    const grid = new THREE.GridHelper(100, 10);
    const gridGeomDispose = vi.spyOn(grid.geometry, 'dispose');
    const gridMatDispose = vi.spyOn(grid.material as THREE.Material, 'dispose');
    root.add(grid);

    disposeObject3D(root);

    expect(geom1Dispose).toHaveBeenCalledTimes(1);
    expect(geom2Dispose).toHaveBeenCalledTimes(1);
    expect(sharedMatDispose).toHaveBeenCalledTimes(1);
    expect(texturedMatDispose).toHaveBeenCalledTimes(1);
    expect(texDispose).toHaveBeenCalledTimes(1);
    expect(gridGeomDispose).toHaveBeenCalledTimes(1);
    expect(gridMatDispose).toHaveBeenCalledTimes(1);
  });
});
