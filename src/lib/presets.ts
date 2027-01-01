import type { ConnectorStyle, LayoutConfig, MappingMode, PanelConfig } from '../types';
import {
  DEFAULT_CONNECTOR_STYLE,
  computePanelSections,
  type PanelSectionPlan,
} from './panelPlanning';

export type PresetGroupId = 'scenery' | 'characters';

interface PresetGroupMeta {
  id: PresetGroupId;
  label: string;
}

interface PresetLayoutSpec {
  panelCount: number;
  panelWidthMm: number;
  panelHeightMm: number;
  gapMm: number;
  plateWidthMm: number;
  plateHeightMm: number;
  sectionsPerPanel: number;
  connectorStyle: ConnectorStyle;
  seamContentAware: boolean;
  seamSearchWindowMm: number;
  seamShiplap: boolean;
  seamDarkEdgeEnabled: boolean;
  mappingMode: MappingMode;
  imageScale: number;
  imagePanX: number;
  imagePanY: number;
}

interface PresetPanelSpec {
  yOffsetMm: number;
  heightMmOverride: number | null;
}

interface PresetFilamentPatch {
  useGrayFilament?: boolean;
}

export interface ArtworkPreset {
  id: string;
  name: string;
  group: PresetGroupId;
  imagePath: string;
  thumbnailPath: string;
  widthPx: number;
  heightPx: number;
  layout: PresetLayoutSpec;
  panels?: readonly PresetPanelSpec[];
  filament?: PresetFilamentPatch;
}

const PRESET_GROUPS: readonly PresetGroupMeta[] = [
  { id: 'scenery', label: 'Scenery' },
  { id: 'characters', label: 'Characters' },
];

const PANORAMA_7_3_LAYOUT: PresetLayoutSpec = {
  panelCount: 1,
  panelWidthMm: 1050,
  panelHeightMm: 450,
  gapMm: 0,
  plateWidthMm: 256,
  plateHeightMm: 256,
  sectionsPerPanel: 0,
  connectorStyle: DEFAULT_CONNECTOR_STYLE,
  seamContentAware: true,
  seamSearchWindowMm: 10,
  seamShiplap: true,
  seamDarkEdgeEnabled: true,
  mappingMode: 'wall',
  imageScale: 1.0,
  imagePanX: 0,
  imagePanY: 0,
};

const PANORAMA_3_1_LAYOUT: PresetLayoutSpec = {
  panelCount: 1,
  panelWidthMm: 1260,
  panelHeightMm: 420,
  gapMm: 0,
  plateWidthMm: 256,
  plateHeightMm: 256,
  sectionsPerPanel: 0,
  connectorStyle: DEFAULT_CONNECTOR_STYLE,
  seamContentAware: true,
  seamSearchWindowMm: 10,
  seamShiplap: true,
  seamDarkEdgeEnabled: true,
  mappingMode: 'wall',
  imageScale: 1.0,
  imagePanX: 0,
  imagePanY: 0,
};

function makeStaggeredLayout(
  panelCount: number,
  panelWidthMm: number,
  panelHeightMm: number,
  gapMm: number
): PresetLayoutSpec {
  return {
    panelCount,
    panelWidthMm,
    panelHeightMm,
    gapMm,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 0,
    connectorStyle: DEFAULT_CONNECTOR_STYLE,
    seamContentAware: true,
    seamSearchWindowMm: 10,
    seamShiplap: true,
    seamDarkEdgeEnabled: true,
    mappingMode: 'wall',
    imageScale: 1.0,
    imagePanX: 0,
    imagePanY: 0,
  };
}

function makePanelSpecs(
  offsets: readonly number[],
  heights: readonly number[]
): readonly PresetPanelSpec[] {
  return offsets.map((yOffsetMm, i) => ({
    yOffsetMm,
    heightMmOverride: heights[i] ?? null,
  }));
}

const THREE_COLOR_FILAMENT: PresetFilamentPatch = {
  useGrayFilament: true,
};

const TWO_COLOR_FILAMENT: PresetFilamentPatch = {
  useGrayFilament: false,
};

export const ARTWORK_PRESETS: readonly ArtworkPreset[] = [
  {
    id: 'alpine',
    name: 'Alpine Valley',
    group: 'scenery',
    imagePath: 'presets/alpine.webp',
    thumbnailPath: 'presets/alpine-thumb.webp',
    widthPx: 2400,
    heightPx: 1028,
    layout: PANORAMA_7_3_LAYOUT,
    filament: THREE_COLOR_FILAMENT,
  },
  {
    id: 'harbor',
    name: 'Fuji Harbor',
    group: 'scenery',
    imagePath: 'presets/harbor.webp',
    thumbnailPath: 'presets/harbor-thumb.webp',
    widthPx: 2400,
    heightPx: 1028,
    layout: PANORAMA_7_3_LAYOUT,
    filament: THREE_COLOR_FILAMENT,
  },
  {
    id: 'cyber',
    name: 'Neon Skyline',
    group: 'scenery',
    imagePath: 'presets/cyber.webp',
    thumbnailPath: 'presets/cyber-thumb.webp',
    widthPx: 2400,
    heightPx: 800,
    layout: PANORAMA_3_1_LAYOUT,
    filament: THREE_COLOR_FILAMENT,
  },
  {
    id: 'aurora',
    name: 'Aurora Fjord',
    group: 'scenery',
    imagePath: 'presets/aurora.webp',
    thumbnailPath: 'presets/aurora-thumb.webp',
    widthPx: 2400,
    heightPx: 1028,
    layout: PANORAMA_7_3_LAYOUT,
    filament: THREE_COLOR_FILAMENT,
  },
  {
    id: 'char-dragon',
    name: 'Ink Dragon',
    group: 'characters',
    imagePath: 'presets/char-dragon.webp',
    thumbnailPath: 'presets/char-dragon-thumb.webp',
    widthPx: 2400,
    heightPx: 800,
    layout: makeStaggeredLayout(7, 170, 380, 12),
    panels: makePanelSpecs(
      [-15, 0, 10, 15, 10, 0, -15],
      [300, 360, 400, 440, 400, 360, 300]
    ),
    filament: TWO_COLOR_FILAMENT,
  },
  {
    id: 'char-whale',
    name: 'Star Whale',
    group: 'characters',
    imagePath: 'presets/char-whale.webp',
    thumbnailPath: 'presets/char-whale-thumb.webp',
    widthPx: 2400,
    heightPx: 800,
    layout: makeStaggeredLayout(7, 175, 380, 12),
    panels: makePanelSpecs(
      [10, 5, -10, -5, 5, 15, 20],
      [310, 380, 440, 420, 380, 350, 310]
    ),
    filament: TWO_COLOR_FILAMENT,
  },
  {
    id: 'char-fox',
    name: 'Nine-Tail Fox',
    group: 'characters',
    imagePath: 'presets/char-fox.webp',
    thumbnailPath: 'presets/char-fox-thumb.webp',
    widthPx: 2400,
    heightPx: 800,
    layout: makeStaggeredLayout(6, 190, 360, 14),
    panels: makePanelSpecs(
      [-10, 15, -10, 10, 20, 10],
      [310, 380, 420, 430, 380, 320]
    ),
    filament: TWO_COLOR_FILAMENT,
  },
  {
    id: 'char-train',
    name: 'Robot Train',
    group: 'characters',
    imagePath: 'presets/char-train.webp',
    thumbnailPath: 'presets/char-train-thumb.webp',
    widthPx: 2400,
    heightPx: 800,
    layout: makeStaggeredLayout(8, 150, 380, 12),
    panels: makePanelSpecs(
      [-10, 0, 10, 15, 20, 10, 0, 15],
      [320, 360, 400, 430, 440, 410, 360, 340]
    ),
    filament: TWO_COLOR_FILAMENT,
  },
];

export function resolvePresetAssetUrl(
  relativePath: string,
  baseUrl: string = import.meta.env?.BASE_URL ?? '/'
): string {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const cleanPath = relativePath.replace(/^\/+/, '');
  return `${normalizedBase}${cleanPath}`;
}

export function getPresetGroups(
  presets: readonly ArtworkPreset[] = ARTWORK_PRESETS
): Array<PresetGroupMeta & { presets: ArtworkPreset[] }> {
  return PRESET_GROUPS.map((group) => ({
    ...group,
    presets: presets.filter((preset) => preset.group === group.id),
  })).filter((group) => group.presets.length > 0);
}

export function createPresetPanels(preset: ArtworkPreset): PanelConfig[] {
  return Array.from({ length: preset.layout.panelCount }, (_, i) => {
    const spec = preset.panels?.[i];
    return {
      id: i + 1,
      yOffsetMm: spec?.yOffsetMm ?? 0,
      heightMmOverride: spec?.heightMmOverride ?? null,
      cropBox: null,
    };
  });
}

export function getPresetPanelSectionPlans(preset: ArtworkPreset): PanelSectionPlan[] {
  const { plateWidthMm, plateHeightMm, panelWidthMm, panelHeightMm, sectionsPerPanel } =
    preset.layout;
  return createPresetPanels(preset).map((panel) =>
    computePanelSections(
      panel.heightMmOverride ?? panelHeightMm,
      plateWidthMm,
      plateHeightMm,
      panelWidthMm,
      sectionsPerPanel
    )
  );
}

export function getPresetBadgeLabel(preset: ArtworkPreset): string {
  if (preset.layout.panelCount > 1) {
    return `${preset.layout.panelCount}P`;
  }
  const plan = getPresetPanelSectionPlans(preset)[0];
  return `${plan.segCols}×${plan.segRows}`;
}

export function getPresetTooltip(preset: ArtworkPreset): string {
  const plans = getPresetPanelSectionPlans(preset);
  if (preset.layout.panelCount > 1) {
    const heights = createPresetPanels(preset).map(
      (panel) => panel.heightMmOverride ?? preset.layout.panelHeightMm
    );
    const minH = Math.min(...heights);
    const maxH = Math.max(...heights);
    const heightText = minH === maxH ? `${minH} mm` : `${minH}–${maxH} mm`;
    return `${preset.name} · ${preset.layout.panelCount} staggered panels (${preset.layout.panelWidthMm}×${heightText}, ${preset.layout.gapMm} mm gap)`;
  }
  const plan = plans[0];
  return `${preset.name} · ${plan.segCols}×${plan.segRows} (${Math.round(plan.sectionWidthMm)}×${Math.round(plan.sectionHeightMm)} mm plates)`;
}

export function applyPresetLayout(current: LayoutConfig, preset: ArtworkPreset): LayoutConfig {
  return {
    ...current,
    ...preset.layout,
  };
}
