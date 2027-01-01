import { describe, expect, it, vi } from 'vitest';
import type {
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  ProcessedPanel,
  ToneConfig,
} from '../../types';
import {
  computePanelGridSize,
  processPanelFromImageData,
  type PanelImageSource,
} from '../imageProcessor';
import { PanelPreviewCache } from '../previewCache';

function makeLayout(overrides: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    panelCount: 6,
    panelWidthMm: 80,
    panelHeightMm: 240,
    gapMm: 10,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 0,
    connectorStyle: 'tab-hook',
    connectorClearanceMm: 0.1,
    mappingMode: 'boxes',
    imageScale: 1,
    imagePanX: 0,
    imagePanY: 0,
    ...overrides,
  };
}

function makeFilament(overrides: Partial<FilamentConfig> = {}): FilamentConfig {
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
    useGrayFilament: false,
    grayLayers: 3,
    grayTDMm: 2.5,
    calibrationMode: 'td',
    measuredSteps: [],
    measuredGraySteps: [],
    resolutionMm: 0.8,
    curveSmoothing: 2,
    dithering: 'none',
    profileName: 'Test PLA',
    ...overrides,
  };
}

function makeTone(overrides: Partial<ToneConfig> = {}): ToneConfig {
  return {
    brightness: 0,
    contrast: 10,
    gamma: 1,
    blackCrush: 0,
    whiteClip: 0,
    smoothing: 0,
    invert: false,
    ...overrides,
  };
}

function makePanels(count = 6): PanelConfig[] {
  const offsets = [0, 45, -35, 15, 45, 0];
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    yOffsetMm: offsets[i % offsets.length],
    heightMmOverride: null,
    cropBox: {
      x: i / count,
      y: 0.1,
      w: 1 / count,
      h: 0.8,
    },
  }));
}

function makeFakeCompute() {
  const calls: Array<{ panelId: number; maxPreviewDim?: number }> = [];
  const fn = vi.fn(
    (
      _source: PanelImageSource,
      panel: PanelConfig,
      allPanels: PanelConfig[],
      layout: LayoutConfig,
      filament: FilamentConfig,
      tone: ToneConfig,
      options: { forExport?: boolean; maxPreviewDim?: number } = {}
    ): ProcessedPanel => {
      calls.push({ panelId: panel.id, maxPreviewDim: options.maxPreviewDim });
      const { cols, rows } = computePanelGridSize(panel, allPanels, layout, filament, options);
      const data = new Uint8ClampedArray(cols * rows * 4);
      for (let i = 0; i < cols * rows; i++) {
        const v = (i * 17) % 256;
        data[i * 4] = v;
        data[i * 4 + 1] = v;
        data[i * 4 + 2] = v;
        data[i * 4 + 3] = 255;
      }
      const sourceData = { width: cols, height: rows, data, colorSpace: 'srgb' } as ImageData;
      return processPanelFromImageData(sourceData, panel, allPanels, layout, filament, tone, options);
    }
  );
  return { fn, calls };
}

describe('PanelPreviewCache', () => {
  const fakeSource = { width: 640, height: 480 } as unknown as HTMLCanvasElement;

  it('recomputes only the moved panel when dragging in boxes mode', () => {
    const cache = new PanelPreviewCache(64);
    const panels = makePanels(6);
    const layout = makeLayout({ mappingMode: 'boxes' });
    const filament = makeFilament();
    const tone = makeTone();
    const { fn, calls } = makeFakeCompute();

    // Initial full-res render warms all 6 panels
    const initial = cache.getProcessedPanels(fakeSource, panels, layout, filament, tone, {
      targetMaxPreviewDim: 1024,
      draftMaxPreviewDim: 180,
      useDraftForMisses: false,
      activeDragPanelId: null,
      compute: fn,
    });
    expect(initial).toHaveLength(6);
    expect(calls).toHaveLength(6);
    expect(cache.getStats()).toEqual({ hits: 0, misses: 6 });

    // Drag panel 3 while activeDragPanelId = 3
    calls.length = 0;
    cache.resetStats();
    const draggedPanels = panels.map((p) => (p.id === 3 ? { ...p, yOffsetMm: 20 } : p));
    const duringDrag = cache.getProcessedPanels(fakeSource, draggedPanels, layout, filament, tone, {
      targetMaxPreviewDim: 1024,
      draftMaxPreviewDim: 180,
      useDraftForMisses: true,
      activeDragPanelId: 3,
      compute: fn,
    });

    // Unchanged 5 panels hit cache with identical object references; only panel 3 recomputes at draft dim
    expect(calls).toEqual([{ panelId: 3, maxPreviewDim: 180 }]);
    expect(cache.getStats()).toEqual({ hits: 5, misses: 1 });
    for (let i = 0; i < 6; i++) {
      if (i !== 2) {
        expect(duringDrag[i]).toBe(initial[i]);
      } else {
        expect(duringDrag[i].yOffsetMm).toBe(20);
        expect(Math.max(duringDrag[i].cols, duringDrag[i].rows)).toBeLessThanOrEqual(180);
      }
    }

    // Release pointer -> refine only panel 3 to full resolution
    calls.length = 0;
    cache.resetStats();
    const afterDrag = cache.getProcessedPanels(fakeSource, draggedPanels, layout, filament, tone, {
      targetMaxPreviewDim: 1024,
      draftMaxPreviewDim: 180,
      useDraftForMisses: false,
      activeDragPanelId: null,
      compute: fn,
    });
    expect(calls).toEqual([{ panelId: 3, maxPreviewDim: 1024 }]);
    expect(cache.getStats()).toEqual({ hits: 5, misses: 1 });
    expect(afterDrag[2].rows).toBeGreaterThan(duringDrag[2].rows);
  });

  it('recomputes only the moved panel when dragging in panel mapping mode', () => {
    const cache = new PanelPreviewCache(64);
    const panels = makePanels(6);
    const layout = makeLayout({ mappingMode: 'panel' });
    const filament = makeFilament();
    const tone = makeTone();
    const { fn, calls } = makeFakeCompute();

    const initial = cache.getProcessedPanels(fakeSource, panels, layout, filament, tone, {
      targetMaxPreviewDim: 560,
      draftMaxPreviewDim: 180,
      useDraftForMisses: false,
      compute: fn,
    });
    expect(calls).toHaveLength(6);

    calls.length = 0;
    cache.resetStats();
    const moved = panels.map((p) => (p.id === 1 ? { ...p, yOffsetMm: 30 } : p));
    const updated = cache.getProcessedPanels(fakeSource, moved, layout, filament, tone, {
      targetMaxPreviewDim: 560,
      draftMaxPreviewDim: 180,
      useDraftForMisses: false,
      compute: fn,
    });

    expect(calls).toEqual([{ panelId: 1, maxPreviewDim: 560 }]);
    expect(cache.getStats()).toEqual({ hits: 5, misses: 1 });
    for (let i = 1; i < 6; i++) {
      expect(updated[i]).toBe(initial[i]);
    }
  });

  it('keeps unchanged panels cached in wall mode when bounds do not shift', () => {
    const cache = new PanelPreviewCache(64);
    const panels = makePanels(6);
    const layout = makeLayout({ mappingMode: 'wall' });
    const filament = makeFilament();
    const tone = makeTone();
    const { fn, calls } = makeFakeCompute();

    cache.getProcessedPanels(fakeSource, panels, layout, filament, tone, {
      targetMaxPreviewDim: 560,
      draftMaxPreviewDim: 180,
      useDraftForMisses: false,
      compute: fn,
    });
    calls.length = 0;
    cache.resetStats();

    // Panel 4 has yOffsetMm 15; moving to 25 stays within existing [-35, +45] wall bounds
    const movedInterior = panels.map((p) => (p.id === 4 ? { ...p, yOffsetMm: 25 } : p));
    cache.getProcessedPanels(fakeSource, movedInterior, layout, filament, tone, {
      targetMaxPreviewDim: 560,
      draftMaxPreviewDim: 180,
      useDraftForMisses: false,
      compute: fn,
    });

    expect(calls).toEqual([{ panelId: 4, maxPreviewDim: 560 }]);
    expect(cache.getStats()).toEqual({ hits: 5, misses: 1 });
  });

  it('uses draft resolution while tone slider is actively changing, then refines at full quality', () => {
    const cache = new PanelPreviewCache(64);
    const panels = makePanels(3);
    const layout = makeLayout({ panelCount: 3, mappingMode: 'boxes' });
    const filament = makeFilament();
    const { fn, calls } = makeFakeCompute();

    // Active tone slider update (deferred value has not settled yet)
    const brightTone = makeTone({ brightness: 35 });
    const draftPanels = cache.getProcessedPanels(fakeSource, panels, layout, filament, brightTone, {
      targetMaxPreviewDim: 1024,
      draftMaxPreviewDim: 180,
      useDraftForMisses: true,
      compute: fn,
    });
    expect(calls.every((c) => c.maxPreviewDim === 180)).toBe(true);
    expect(draftPanels.every((p) => Math.max(p.cols, p.rows) <= 180)).toBe(true);

    // Deferred refinement settles
    calls.length = 0;
    const refinedPanels = cache.getProcessedPanels(fakeSource, panels, layout, filament, brightTone, {
      targetMaxPreviewDim: 1024,
      draftMaxPreviewDim: 180,
      useDraftForMisses: false,
      compute: fn,
    });
    expect(calls.every((c) => c.maxPreviewDim === 1024)).toBe(true);
    expect(refinedPanels[0].rows).toBeGreaterThan(draftPanels[0].rows);
  });

  it('evicts oldest entries when cache exceeds maxEntries', () => {
    const cache = new PanelPreviewCache(12);
    const panels = makePanels(6);
    const layout = makeLayout({ mappingMode: 'boxes' });
    const filament = makeFilament();
    const { fn } = makeFakeCompute();

    for (let b = 0; b < 4; b++) {
      cache.getProcessedPanels(fakeSource, panels, layout, filament, makeTone({ brightness: b * 10 }), {
        targetMaxPreviewDim: 260,
        draftMaxPreviewDim: 180,
        useDraftForMisses: false,
        compute: fn,
      });
    }
    expect(cache.size).toBeLessThanOrEqual(12);
  });
});
