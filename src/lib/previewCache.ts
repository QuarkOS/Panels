import type {
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  ProcessedPanel,
  ToneConfig,
} from '../types';
import {
  computeWallBounds,
  getPanelHeightMm,
  processPanel,
  type PanelImageSource,
  type WallBounds,
} from './imageProcessor';

const sourceIds = new WeakMap<object, number>();
let nextSourceId = 1;

export function getSourceCacheId(source: PanelImageSource): number {
  let id = sourceIds.get(source);
  if (id === undefined) {
    id = nextSourceId++;
    sourceIds.set(source, id);
  }
  return id;
}

function roundKeyNum(n: number): string {
  return Number.isFinite(n) ? n.toFixed(6) : '0';
}

export function buildPanelCacheKey(
  sourceId: number,
  panel: PanelConfig,
  panelIndex: number,
  bounds: WallBounds,
  layout: LayoutConfig,
  filamentKey: string,
  toneKey: string,
  maxPreviewDim: number
): string {
  const widthMm = layout.panelWidthMm;
  const heightMm = getPanelHeightMm(panel, layout);

  let cropKey: string;
  if (layout.mappingMode === 'boxes' && panel.cropBox) {
    const b = panel.cropBox;
    cropKey = `boxes:${roundKeyNum(b.x)},${roundKeyNum(b.y)},${roundKeyNum(b.w)},${roundKeyNum(b.h)}`;
  } else if (layout.mappingMode === 'wall') {
    const rect = bounds.panelRects[panelIndex] ?? bounds.panelRects.find((r) => r.id === panel.id);
    const rx = rect ? rect.x : 0;
    const ry = rect ? rect.y : 0;
    cropKey = [
      'wall',
      roundKeyNum(bounds.totalWidthMm),
      roundKeyNum(bounds.minYMm),
      roundKeyNum(bounds.totalHeightMm),
      roundKeyNum(rx),
      roundKeyNum(ry),
      roundKeyNum(layout.imageScale),
      roundKeyNum(layout.imagePanX),
      roundKeyNum(layout.imagePanY),
    ].join(':');
  } else {
    cropKey = [
      'panel',
      roundKeyNum(layout.imageScale),
      roundKeyNum(layout.imagePanX),
      roundKeyNum(layout.imagePanY),
    ].join(':');
  }

  return [
    `s=${sourceId}`,
    `p=${panel.id}`,
    `w=${roundKeyNum(widthMm)}`,
    `h=${roundKeyNum(heightMm)}`,
    `y=${roundKeyNum(panel.yOffsetMm)}`,
    `d=${maxPreviewDim}`,
    `c=${cropKey}`,
    `f=${filamentKey}`,
    `t=${toneKey}`,
  ].join('|');
}

export interface PreviewCacheComputeOptions {
  targetMaxPreviewDim: number;
  draftMaxPreviewDim: number;
  /** True when user is actively dragging a panel or sliders are settling. */
  useDraftForMisses: boolean;
  /** When set, force draft resolution for this specific panel ID during an active drag. */
  activeDragPanelId?: number | null;
  /** Custom compute function (defaults to processPanel; injectable for unit tests). */
  compute?: typeof processPanel;
}

export interface PreviewCacheStats {
  hits: number;
  misses: number;
}

export class PanelPreviewCache {
  private readonly cache = new Map<string, ProcessedPanel>();
  private readonly maxEntries: number;
  private stats: PreviewCacheStats = { hits: 0, misses: 0 };

  constructor(maxEntries = 96) {
    this.maxEntries = Math.max(12, maxEntries);
  }

  getStats(): PreviewCacheStats {
    return { ...this.stats };
  }

  resetStats(): void {
    this.stats = { hits: 0, misses: 0 };
  }

  get size(): number {
    return this.cache.size;
  }

  clear(): void {
    this.cache.clear();
  }

  private getEntry(key: string): ProcessedPanel | undefined {
    const existing = this.cache.get(key);
    if (!existing) return undefined;
    // Refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, existing);
    return existing;
  }

  private setEntry(key: string, value: ProcessedPanel): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, value);
  }

  getProcessedPanels(
    source: PanelImageSource,
    panels: PanelConfig[],
    layout: LayoutConfig,
    filament: FilamentConfig,
    tone: ToneConfig,
    options: PreviewCacheComputeOptions
  ): ProcessedPanel[] {
    const sourceId = getSourceCacheId(source);
    const bounds = computeWallBounds(panels, layout);
    const filamentKey = JSON.stringify(filament);
    const toneKey = JSON.stringify(tone);
    const computeFn = options.compute ?? processPanel;
    const targetDim = options.targetMaxPreviewDim;
    const draftDim = Math.min(targetDim, options.draftMaxPreviewDim);

    return panels.map((panel, index) => {
      const forceDraft =
        options.activeDragPanelId !== null &&
        options.activeDragPanelId !== undefined &&
        panel.id === options.activeDragPanelId;

      if (!forceDraft) {
        const fullKey = buildPanelCacheKey(
          sourceId,
          panel,
          index,
          bounds,
          layout,
          filamentKey,
          toneKey,
          targetDim
        );
        const fullHit = this.getEntry(fullKey);
        if (fullHit) {
          this.stats.hits += 1;
          return fullHit;
        }
      }

      const desiredDim = forceDraft || options.useDraftForMisses ? draftDim : targetDim;
      const desiredKey = buildPanelCacheKey(
        sourceId,
        panel,
        index,
        bounds,
        layout,
        filamentKey,
        toneKey,
        desiredDim
      );
      const hit = this.getEntry(desiredKey);
      if (hit) {
        this.stats.hits += 1;
        return hit;
      }

      this.stats.misses += 1;
      const computed = computeFn(source, panel, panels, layout, filament, tone, {
        forExport: false,
        maxPreviewDim: desiredDim,
      });
      this.setEntry(desiredKey, computed);
      return computed;
    });
  }
}
