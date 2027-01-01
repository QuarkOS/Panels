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

export function getPresetSectionPlan(preset: ArtworkPreset): PanelSectionPlan {
  const { panelHeightMm, plateWidthMm, plateHeightMm, panelWidthMm, sectionsPerPanel } =
    preset.layout;
  return computePanelSections(
    panelHeightMm,
    plateWidthMm,
    plateHeightMm,
    panelWidthMm,
    sectionsPerPanel
  );
}

export function applyPresetLayout(current: LayoutConfig, preset: ArtworkPreset): LayoutConfig {
  return {
    ...current,
    ...preset.layout,
  };
}

export function createPresetPanels(preset: ArtworkPreset): PanelConfig[] {
  return Array.from({ length: preset.layout.panelCount }, (_, i) => ({
    id: i + 1,
    yOffsetMm: 0,
    heightMmOverride: null,
    cropBox: null,
  }));
}
