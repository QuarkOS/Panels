export type MappingMode = 'wall' | 'boxes' | 'panel';
export type ViewMode = 'wall' | 'crop' | 'plates' | '3d';
export type WallOverlayMode = 'simulated' | 'layers' | 'source';
export type CalibrationMode = 'td' | 'measured';
export type DitheringMode = 'none' | 'bayer';
export type InspectorTab = 'panels' | 'print';
export type PrintOrientation = 'face-down' | 'face-up';
export type ConnectorStyle = 'tab-hook' | 'tab-dovetail' | 'back-keys' | 'none';
export type PreviewQuality = 'fast' | 'sharp' | 'ultra';
export type FilamentColorId = 'black' | 'gray' | 'white';
export type StatusSeverity = 'info' | 'success' | 'error';

export interface StatusNotice {
  severity: StatusSeverity;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}
export type RampPairKey =
  | 'white-on-black'
  | 'white-on-gray'
  | 'gray-on-black'
  | 'black-on-white'
  | 'black-on-gray'
  | 'gray-on-white';

export interface ProjectConfigFile {
  version: 1;
  savedAt: string;
  imageDataUrl: string | null;
  layout: LayoutConfig;
  panels: PanelConfig[];
  filament: FilamentConfig;
  tone: ToneConfig;
}

export interface CropBox {
  x: number; // Normalized image X (0 = left edge, may extend slightly outside)
  y: number; // Normalized image Y (0 = top edge, may extend slightly outside)
  w: number; // Normalized width
  h: number; // Normalized height
}

export interface PanelConfig {
  id: number;
  yOffsetMm: number;
  heightMmOverride: number | null;
  cropBox: CropBox | null;
}

export interface LayoutConfig {
  panelCount: number;
  panelWidthMm: number;
  panelHeightMm: number;
  gapMm: number;
  plateWidthMm: number;
  plateHeightMm: number;
  sectionsPerPanel: number; // 0 = Auto fit plate, 1..4 = manual vertical sections
  connectorStyle: ConnectorStyle;
  connectorClearanceMm: number; // X/Y shrink clearance for snap-in bowtie keys
  connectorDrawMm?: number;
  connectorPocketDepthMm?: number;
  connectorProudMm?: number;
  connectorRibHeightMm?: number;
  connectorElephantFootMm?: number;
  seamContentAware?: boolean;
  seamSearchWindowMm?: number;
  seamShiplap?: boolean;
  seamDarkEdgeEnabled?: boolean;
  seamDarkEdgeWidthMm?: number;
  seamDarkEdgeThreshold?: number;
  mappingMode: MappingMode;
  imageScale: number;
  imagePanX: number; // -1 to 1
  imagePanY: number; // -1 to 1
}

export interface FilamentConfig {
  orientation: PrintOrientation;
  layerHeightMm: number;
  initialLayerHeightMm: number; // Explicit Bambu Studio first-layer height (Layer 1)
  variableLayerHeights: boolean; // Enable fine early bleed layers + thicker backing layers
  earlyLayerHeightMm: number; // Layer height for early bleed layers 2..4 when variableLayerHeights is on
  backingLayerHeightMm: number; // Layer height for solid black backing when variableLayerHeights is on
  baseLayers: number; // Solid black base layers (face-up) OR backing black layers (face-down)
  whiteLayers: number;
  whiteTDMm: number;
  useGrayFilament: boolean;
  grayLayers: number;
  grayTDMm: number;
  calibrationMode: CalibrationMode;
  measuredSteps: number[]; // length whiteLayers + 1, White-on-Black 0..1 sRGB brightness
  measuredGraySteps: number[]; // length whiteLayers + 1, White-on-Gray 0..1 sRGB brightness
  measuredGrayOnBlackSteps?: number[]; // optional length whiteLayers + 1, Gray-on-Black 0..1 sRGB brightness
  calibratedRamps?: Partial<Record<RampPairKey, number[]>>;
  activeRamps?: RampPairKey[];
  resolutionMm: number;
  curveSmoothing: number; // 0..3 Chaikin smoothing passes on vector contours
  dithering: DitheringMode;
  profileName: string;
}

export interface ToneConfig {
  brightness: number; // -100 to 100
  contrast: number; // -100 to 100
  gamma: number; // 0.3 to 3.0
  blackCrush: number; // 0 to 100
  whiteClip: number; // 0 to 100
  smoothing: number; // 0 to 4 px
  invert: boolean;
}

export interface ProcessedPanel {
  id: number;
  widthMm: number;
  heightMm: number;
  yOffsetMm: number;
  cols: number;
  rows: number;
  layerGrid: Uint8Array; // discrete step index 0..maxStep
  floatLayerGrid: Float32Array; // continuous layer depth [0..maxStep] for smooth contours
  backingGrid?: Uint8Array; // optional per-pixel backing (0 = black, 1 = gray) in 3-color dual-backing mode
  fgGrid?: Uint8Array; // optional per-pixel foreground filament (0 = black, 1 = gray, 2 = white)
  bgGrid?: Uint8Array; // optional per-pixel background filament (0 = black, 1 = gray, 2 = white)
  simulatedData: ImageData;
  sourceData: ImageData;
  layerMapData: ImageData;
  maxZMm: number;
  baseZMm: number;
  triangleCount: number;
}

export interface MeshData {
  vertices: Float32Array; // [x0,y0,z0, x1,y1,z1, ...]
  triangles: Uint32Array; // [a0,b0,c0, a1,b1,c1, ...]
}

export interface MultiMaterialPart {
  name: string;
  mesh: MeshData;
  extruder: 1 | 2 | 3; // 1 = Black, 2 = White, 3 = Gray
  colorHex: string; // e.g. "#18181BFF"
}

export interface ExportObjectGroup {
  name: string;
  parts: MultiMaterialPart[];
  offsetX?: number;
  offsetY?: number;
  plateIndex?: number; // 1-based Bambu Studio plate index
  plateName?: string;
  widthMm?: number;
  heightMm?: number;
  skipLayerRanges?: boolean; // Exclude from variable height range modifiers (e.g. Connector_Keys)
}

export interface PrintMetadata {
  title: string;
  orientation: PrintOrientation;
  layerHeightMm: number;
  initialLayerHeightMm?: number;
  variableLayerHeights?: boolean;
  earlyLayerHeightMm?: number;
  backingLayerHeightMm?: number;
  baseLayers: number;
  bossExtraLayers?: number;
  whiteLayers: number;
  useGrayFilament: boolean;
  grayLayers: number;
  profileName: string;
  singleColor?: boolean;
  notes?: string;
}

export interface CalibrationProfile {
  name: string;
  layerHeightMm: number;
  initialLayerHeightMm?: number;
  variableLayerHeights?: boolean;
  earlyLayerHeightMm?: number;
  backingLayerHeightMm?: number;
  whiteLayers: number;
  whiteTDMm: number;
  measuredSteps: number[];
  measuredGraySteps?: number[];
  measuredGrayOnBlackSteps?: number[];
  calibratedRamps?: Partial<Record<RampPairKey, number[]>>;
  activeRamps?: RampPairKey[];
  calibrationMode: CalibrationMode;
  updatedAt: number;
}

export interface ExportProgress {
  panelIndex: number;
  totalPanels: number;
  sectionIndex: number;
  totalSections: number;
  stage: string;
  percent: number;
}

