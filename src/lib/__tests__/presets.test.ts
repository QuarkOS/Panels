import { describe, expect, it } from 'vitest';
import type { LayoutConfig } from '../../types';
import {
  computeContentAwareSeamCuts,
  computeSegmentDimensions,
  countKeysForSectionPlan,
} from '../panelPlanning';
import {
  ARTWORK_PRESETS,
  applyPresetLayout,
  createPresetPanels,
  getPresetBadgeLabel,
  getPresetGroups,
  getPresetPanelSectionPlans,
  getPresetTooltip,
  resolvePresetAssetUrl,
} from '../presets';

interface NodeFsModule {
  readFileSync(path: URL): Uint8Array;
}

function getNodeFs(): NodeFsModule {
  const proc = (globalThis as unknown as {
    process?: {
      getBuiltinModule?: (id: string) => NodeFsModule | undefined;
    };
  }).process;
  const fs = proc?.getBuiltinModule?.('node:fs');
  if (!fs) {
    throw new Error('Node builtin module "node:fs" is unavailable.');
  }
  return fs;
}

const fs = getNodeFs();
const PUBLIC_ROOT = new URL('../../../public/', import.meta.url);

function readPublicBytes(relativePath: string): Uint8Array {
  return fs.readFileSync(new URL(relativePath, PUBLIC_ROOT));
}

function hasWebpHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  return riff === 'RIFF' && webp === 'WEBP';
}

const BASE_LAYOUT: LayoutConfig = {
  panelCount: 6,
  panelWidthMm: 80,
  panelHeightMm: 240,
  gapMm: 10,
  plateWidthMm: 256,
  plateHeightMm: 256,
  sectionsPerPanel: 0,
  connectorStyle: 'tab-hook',
  connectorClearanceMm: 0.1,
  connectorDrawMm: 0.15,
  connectorPocketDepthMm: 2.2,
  connectorProudMm: 0.6,
  connectorRibHeightMm: 2.8,
  connectorElephantFootMm: 0,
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

describe('artwork presets', () => {
  it('resolves every preset full image and thumbnail in public/ assets', () => {
    expect(ARTWORK_PRESETS).toHaveLength(8);
    const ids = new Set<string>();

    for (const preset of ARTWORK_PRESETS) {
      expect(preset.name.trim().length).toBeGreaterThan(0);
      expect(ids.has(preset.id)).toBe(false);
      ids.add(preset.id);

      const fullUrl = resolvePresetAssetUrl(preset.imagePath, '/');
      const thumbUrl = resolvePresetAssetUrl(preset.thumbnailPath, '/');
      expect(fullUrl).toBe(`/${preset.imagePath}`);
      expect(thumbUrl).toBe(`/${preset.thumbnailPath}`);
      expect(resolvePresetAssetUrl(preset.imagePath, '/panels')).toBe(
        `/panels/${preset.imagePath}`
      );

      const fullBytes = readPublicBytes(preset.imagePath);
      const thumbBytes = readPublicBytes(preset.thumbnailPath);
      expect(hasWebpHeader(fullBytes)).toBe(true);
      expect(hasWebpHeader(thumbBytes)).toBe(true);
      expect(preset.widthPx).toBeLessThanOrEqual(2400);
      expect(thumbBytes.byteLength).toBeLessThan(fullBytes.byteLength);
      expect(getPresetBadgeLabel(preset).length).toBeGreaterThan(0);
      expect(getPresetTooltip(preset)).toContain(preset.name);
    }
  });

  it('fits every panel and plate segment of every preset onto a 256x256 mm bed', () => {
    for (const preset of ARTWORK_PRESETS) {
      const merged = applyPresetLayout(BASE_LAYOUT, preset);
      const panels = createPresetPanels(preset);
      const plans = getPresetPanelSectionPlans(preset);

      expect(panels).toHaveLength(merged.panelCount);
      expect(plans).toHaveLength(merged.panelCount);
      expect(merged.plateWidthMm).toBe(256);
      expect(merged.plateHeightMm).toBe(256);
      expect(merged.connectorStyle).toBe('tab-hook');
      expect(merged.seamContentAware).toBe(true);

      if (preset.group === 'scenery') {
        expect(merged.panelCount).toBe(1);
        expect(preset.filament?.useGrayFilament).toBe(true);
        expect(plans[0].segCols).toBeGreaterThanOrEqual(5);
        expect(plans[0].segRows).toBeGreaterThanOrEqual(2);
        expect(plans[0].segCols).toBeGreaterThan(plans[0].segRows);
      } else {
        expect(merged.panelCount).toBeGreaterThanOrEqual(6);
        expect(merged.panelCount).toBeLessThanOrEqual(8);
        expect(merged.gapMm).toBeGreaterThanOrEqual(10);
        expect(merged.gapMm).toBeLessThanOrEqual(15);
        expect(preset.filament?.useGrayFilament).toBe(false);
        const uniqueHeights = new Set(
          panels.map((panel) => panel.heightMmOverride ?? merged.panelHeightMm)
        );
        const uniqueOffsets = new Set(panels.map((panel) => panel.yOffsetMm));
        expect(uniqueHeights.size).toBeGreaterThanOrEqual(3);
        expect(uniqueOffsets.size).toBeGreaterThanOrEqual(3);
      }

      for (let i = 0; i < panels.length; i++) {
        const panelHeightMm = panels[i].heightMmOverride ?? merged.panelHeightMm;
        const plan = plans[i];

        expect(plan.sectionWidthMm).toBeLessThanOrEqual(240);
        expect(plan.sectionHeightMm).toBeLessThanOrEqual(240);
        if (plan.sectionCount > 1) {
          expect(
            countKeysForSectionPlan(plan, merged.panelWidthMm, panelHeightMm)
          ).toBeGreaterThan(0);
        }

        const cols = 101;
        const rows = 81;
        const field = new Float32Array(cols * rows);
        const grid = new Uint8Array(cols * rows);
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const val = (r * 7 + c * 3) % 11;
            field[r * cols + c] = val;
            grid[r * cols + c] = val;
          }
        }
        const mockProcessed = {
          cols,
          rows,
          widthMm: merged.panelWidthMm,
          heightMm: panelHeightMm,
          layerGrid: grid,
          floatLayerGrid: field,
        };
        const cuts = computeContentAwareSeamCuts(mockProcessed, plan, {
          enabled: merged.seamContentAware,
          searchWindowMm: merged.seamSearchWindowMm,
          maxStep: 10,
          orientation: 'face-down',
          plateWidthMm: merged.plateWidthMm,
          plateHeightMm: merged.plateHeightMm,
        });
        const dims = computeSegmentDimensions(
          mockProcessed,
          cuts,
          merged.plateWidthMm,
          merged.plateHeightMm
        );
        expect(dims).toHaveLength(plan.sectionCount);
        for (const seg of dims) {
          expect(seg.overflowsPlate).toBe(false);
          expect(seg.widthMm).toBeLessThanOrEqual(256);
          expect(seg.heightMm).toBeLessThanOrEqual(256);
        }
      }
    }
  });

  it('groups scenery and character presets into distinct ordered groups', () => {
    const groups = getPresetGroups();
    expect(groups.map((g) => g.id)).toEqual(['scenery', 'characters']);
    expect(groups[0].presets).toHaveLength(4);
    expect(groups[1].presets).toHaveLength(4);
  });
});
