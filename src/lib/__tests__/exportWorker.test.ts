import { describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type {
  ExportProgress,
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  ToneConfig,
} from '../../types';
import { computePanelGridSize } from '../imageProcessor';
import { runExportJob } from '../../workers/exportWorker';
import type { ExportWorkerRequest, TransferredPanelImageData } from '../../workers/exportProtocol';

function makeTestLayout(panelCount: number): LayoutConfig {
  return {
    panelCount,
    panelWidthMm: 40,
    panelHeightMm: 60,
    gapMm: 5,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 1,
    connectorStyle: 'tab-hook',
    connectorClearanceMm: 0.1,
    seamContentAware: true,
    seamSearchWindowMm: 6,
    seamShiplap: true,
    seamDarkEdgeEnabled: true,
    seamDarkEdgeWidthMm: 0.45,
    seamDarkEdgeThreshold: 0.35,
    mappingMode: 'boxes',
    imageScale: 1,
    imagePanX: 0,
    imagePanY: 0,
  };
}

function makeTestFilament(): FilamentConfig {
  return {
    orientation: 'face-down',
    layerHeightMm: 0.08,
    initialLayerHeightMm: 0.08,
    variableLayerHeights: false,
    earlyLayerHeightMm: 0.06,
    backingLayerHeightMm: 0.2,
    baseLayers: 4,
    whiteLayers: 4,
    whiteTDMm: 4.5,
    useGrayFilament: false,
    grayLayers: 3,
    grayTDMm: 2.5,
    calibrationMode: 'td',
    measuredSteps: [],
    measuredGraySteps: [],
    resolutionMm: 2.0,
    curveSmoothing: 1,
    dithering: 'none',
    profileName: 'Test White PLA',
  };
}

function makeTestTone(): ToneConfig {
  return {
    brightness: 0,
    contrast: 0,
    gamma: 1,
    blackCrush: 0,
    whiteClip: 0,
    smoothing: 0,
    invert: false,
  };
}

function makePanels(count: number): PanelConfig[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    yOffsetMm: 0,
    heightMmOverride: null,
    cropBox: { x: 0, y: 0, w: 1, h: 1 },
  }));
}

function makeTransferredImageData(
  panels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig
): TransferredPanelImageData[] {
  return panels.map((panel) => {
    const { cols, rows } = computePanelGridSize(panel, panels, layout, filament, {
      forExport: true,
    });
    const bytes = new Uint8ClampedArray(cols * rows * 4);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = (r * cols + c) * 4;
        const grad = Math.round(((r + c) / Math.max(1, rows + cols - 2)) * 255);
        bytes[idx] = grad;
        bytes[idx + 1] = grad;
        bytes[idx + 2] = grad;
        bytes[idx + 3] = 255;
      }
    }
    return {
      panelId: panel.id,
      width: cols,
      height: rows,
      buffer: bytes.buffer,
    };
  });
}

describe('exportWorker runExportJob', () => {
  it('runs multi-plate-3mf for a multi-panel project and emits monotonic panel/section progress', async () => {
    const panels = makePanels(2);
    const layout = makeTestLayout(2);
    const filament = makeTestFilament();
    const tone = makeTestTone();
    const progressEvents: ExportProgress[] = [];

    const req: ExportWorkerRequest = {
      jobId: 1,
      kind: 'multi-plate-3mf',
      panels,
      layout,
      filament,
      tone,
      source: {
        kind: 'imageData',
        panels: makeTransferredImageData(panels, layout, filament),
      },
    };

    const result = await runExportJob(req, (p) => progressEvents.push(p));
    expect(result.filename).toBe('panelforge_2_characters.zip');
    expect(result.buffer.byteLength).toBeGreaterThan(100);

    const zip = await JSZip.loadAsync(result.buffer);
    const files = Object.keys(zip.files);
    expect(files.some((f) => f.includes('panel_01') && f.endsWith('.3mf'))).toBe(true);
    expect(files.some((f) => f.includes('panel_02') && f.endsWith('.3mf'))).toBe(true);

    expect(progressEvents.length).toBeGreaterThanOrEqual(4);
    expect(progressEvents.some((p) => p.panelIndex === 1 && p.totalPanels === 2)).toBe(true);
    expect(progressEvents.some((p) => p.panelIndex === 2 && p.totalPanels === 2)).toBe(true);
    expect(progressEvents.some((p) => p.sectionIndex === 1 && p.totalSections === 1)).toBe(true);
    for (let i = 1; i < progressEvents.length; i++) {
      expect(progressEvents[i].percent).toBeGreaterThanOrEqual(progressEvents[i - 1].percent);
    }
  });

  it('runs selected-panel and produces a valid .3mf archive', async () => {
    const panels = makePanels(2);
    const layout = makeTestLayout(2);
    const filament = makeTestFilament();
    const tone = makeTestTone();
    const progressEvents: ExportProgress[] = [];

    const result = await runExportJob(
      {
        jobId: 2,
        kind: 'selected-panel',
        panels,
        layout,
        filament,
        tone,
        selectedPanelIndex: 1,
        source: {
          kind: 'imageData',
          panels: makeTransferredImageData([panels[1]], layout, filament),
        },
      },
      (p) => progressEvents.push(p)
    );

    expect(result.filename).toMatch(/^panel_02_\d+plates\.3mf$/);
    const zip = await JSZip.loadAsync(result.buffer);
    expect(zip.file('3D/3dmodel.model')).toBeTruthy();
    expect(progressEvents.some((p) => p.stage.includes('P2'))).toBe(true);
  });

  it('runs all-zip and produces a valid flat zip archive', async () => {
    const panels = makePanels(2);
    const layout = makeTestLayout(2);
    const filament = makeTestFilament();
    const tone = makeTestTone();

    const result = await runExportJob(
      {
        jobId: 3,
        kind: 'all-zip',
        panels,
        layout,
        filament,
        tone,
        source: {
          kind: 'imageData',
          panels: makeTransferredImageData(panels, layout, filament),
        },
      },
      () => {}
    );

    expect(result.filename).toBe('panelforge_2_panels_face-down.zip');
    const zip = await JSZip.loadAsync(result.buffer);
    expect(zip.file('panel_01.3mf')).toBeTruthy();
    expect(zip.file('panel_02.3mf')).toBeTruthy();
  });

  it('runs selected-svg and produces valid SVG markup', async () => {
    const panels = makePanels(1);
    const layout = makeTestLayout(1);
    const filament = makeTestFilament();
    const tone = makeTestTone();
    const progressEvents: ExportProgress[] = [];

    const result = await runExportJob(
      {
        jobId: 4,
        kind: 'selected-svg',
        panels,
        layout,
        filament,
        tone,
        selectedPanelIndex: 0,
        source: {
          kind: 'imageData',
          panels: makeTransferredImageData(panels, layout, filament),
        },
      },
      (p) => progressEvents.push(p)
    );

    expect(result.filename).toBe('panel_01.svg');
    const svgText = new TextDecoder().decode(result.buffer);
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('</svg>');
    expect(progressEvents.some((p) => p.stage.includes('Vectorizing'))).toBe(true);
  });

  it('runs connector-coupon without requiring source image pixels', async () => {
    const panels = makePanels(1);
    const layout = makeTestLayout(1);
    const filament = makeTestFilament();
    const tone = makeTestTone();

    const result = await runExportJob(
      {
        jobId: 5,
        kind: 'connector-coupon',
        panels,
        layout,
        filament,
        tone,
        source: { kind: 'none' },
      },
      () => {}
    );

    expect(result.filename.endsWith('.3mf')).toBe(true);
    const zip = await JSZip.loadAsync(result.buffer);
    expect(zip.file('3D/3dmodel.model')).toBeTruthy();
  });

  it('always closes transferred ImageBitmap even if processing fails', async () => {
    const closeSpy = vi.fn();
    const fakeBitmap = { width: 10, height: 10, close: closeSpy } as unknown as ImageBitmap;

    await expect(
      runExportJob(
        {
          jobId: 6,
          kind: 'selected-svg',
          panels: makePanels(1),
          layout: makeTestLayout(1),
          filament: makeTestFilament(),
          tone: makeTestTone(),
          selectedPanelIndex: 0,
          source: { kind: 'bitmap', bitmap: fakeBitmap },
        },
        () => {}
      )
    ).rejects.toThrow();

    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
