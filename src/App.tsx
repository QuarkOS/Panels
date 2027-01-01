import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CropBox,
  ExportObjectGroup,
  FilamentConfig,
  InspectorTab,
  LayoutConfig,
  PanelConfig,
  PreviewQuality,
  StatusNotice,
  ToneConfig,
  ViewMode,
  WallOverlayMode,
} from './types';
import {
  buildProjectConfigJson,
  loadImageFromDataUrl,
  mergeImportedFilament,
  parseProjectConfig,
} from './lib/projectConfig';
import { getTotalDetailLayers, loadCalibrationProfile } from './lib/calibration';
import { formatConnectorCount } from './lib/connectorCopy';
import {
  adjustCropBoxAspect,
  computeDefaultCropBoxes,
  getPanelHeightMm,
  processPanel,
} from './lib/imageProcessor';
import {
  buildConnectorTestCoupon3mf,
  buildMultiPlateProject3mf,
  buildPanelMultiMaterialParts,
  computeContentAwareSeamCuts,
  computePanelSections,
  countKeysForSectionPlan,
  DEFAULT_CONNECTOR_STYLE,
  downloadBlob,
  exportPerPanelMultiPlateZip,
  generateAllPanelsZip,
  isConnectorEnabled,
} from './lib/mesh3mf';
import { buildLayeredSvgString } from './lib/vectorize';
import { createSampleArtworkCanvas } from './lib/sampleArt';
import { TopBar } from './components/TopBar';
import { WallCanvas } from './components/WallCanvas';
import { Inspector, type StaggerPresetId } from './components/Inspector';
import { CalibrationModal } from './components/CalibrationModal';
import { ErrorBoundary, ErrorFallbackCard } from './components/ErrorBoundary';
import './App.css';

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

const REFERENCE_6_OFFSETS = [0, 45, -35, 15, 45, 0];

function createPanelsForCount(count: number, existing: PanelConfig[] = []): PanelConfig[] {
  const next: PanelConfig[] = [];
  for (let i = 0; i < count; i++) {
    if (existing[i]) {
      next.push(existing[i]);
    } else {
      next.push({
        id: i + 1,
        yOffsetMm: count === 6 ? REFERENCE_6_OFFSETS[i] : 0,
        heightMmOverride: null,
        cropBox: null,
      });
    }
  }
  return next;
}

function getImageDims(src: HTMLCanvasElement | HTMLImageElement): { w: number; h: number } {
  if (src instanceof HTMLCanvasElement) {
    return { w: src.width, h: src.height };
  }
  return { w: src.naturalWidth || src.width, h: src.naturalHeight || src.height };
}

function computeStaggerOffsets(count: number, preset: StaggerPresetId): number[] {
  if (preset === 'flat') return Array.from({ length: count }, () => 0);
  if (preset === 'reference6' && count === 6) return [...REFERENCE_6_OFFSETS];
  if (preset === 'alternating') {
    return Array.from({ length: count }, (_, i) => (i % 2 === 0 ? -25 : 25));
  }
  if (preset === 'wave') {
    return Array.from({ length: count }, (_, i) =>
      Math.round(Math.sin((i / Math.max(1, count - 1)) * Math.PI * 2) * 40)
    );
  }
  if (preset === 'arch') {
    const mid = (count - 1) / 2;
    return Array.from({ length: count }, (_, i) => {
      const dist = Math.abs(i - mid) / Math.max(1, mid);
      return Math.round((1 - dist * dist) * 50 - 20);
    });
  }
  if (preset === 'ascending') {
    return Array.from({ length: count }, (_, i) =>
      Math.round((i / Math.max(1, count - 1)) * 70 - 35)
    );
  }
  return Array.from({ length: count }, (_, i) => REFERENCE_6_OFFSETS[i % REFERENCE_6_OFFSETS.length]);
}

const DEFAULT_TONE: ToneConfig = {
  brightness: 0,
  contrast: 10,
  gamma: 1.0,
  blackCrush: 0,
  whiteClip: 0,
  smoothing: 0,
  invert: false,
};

export function App() {
  const savedProfile = useMemo(() => loadCalibrationProfile(), []);

  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('panels');
  const [viewMode, setViewMode] = useState<ViewMode>('wall');
  const [wallOverlay, setWallOverlay] = useState<WallOverlayMode>('simulated');
  const [previewQuality, setPreviewQuality] = useState<PreviewQuality>('sharp');
  const [calibrationOpen, setCalibrationOpen] = useState(false);

  const [layout, setLayout] = useState<LayoutConfig>({
    panelCount: 6,
    panelWidthMm: 80,
    panelHeightMm: 240,
    gapMm: 10,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 0, // Auto 2D fit build plate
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
    imageScale: 1.0,
    imagePanX: 0,
    imagePanY: 0,
  });

  const [panels, setPanels] = useState<PanelConfig[]>(() => createPanelsForCount(6));
  const [selectedPanelId, setSelectedPanelId] = useState<number>(1);

  const [filament, setFilament] = useState<FilamentConfig>(() => ({
    orientation: 'face-down',
    layerHeightMm: savedProfile?.layerHeightMm ?? 0.08,
    initialLayerHeightMm: savedProfile?.initialLayerHeightMm ?? 0.08,
    variableLayerHeights: savedProfile?.variableLayerHeights ?? false,
    earlyLayerHeightMm: savedProfile?.earlyLayerHeightMm ?? 0.06,
    backingLayerHeightMm: savedProfile?.backingLayerHeightMm ?? 0.2,
    baseLayers: 6,
    whiteLayers: savedProfile?.whiteLayers ?? 10,
    whiteTDMm: savedProfile?.whiteTDMm ?? 4.5,
    useGrayFilament: Boolean(savedProfile?.activeRamps?.some((k) => k.includes('gray'))),
    grayLayers: 3,
    grayTDMm: 2.5,
    calibrationMode: savedProfile ? 'measured' : 'td',
    measuredSteps: savedProfile?.measuredSteps ?? [],
    measuredGraySteps: savedProfile?.measuredGraySteps ?? [],
    measuredGrayOnBlackSteps: savedProfile?.measuredGrayOnBlackSteps ?? [],
    calibratedRamps: savedProfile?.calibratedRamps,
    activeRamps: savedProfile?.activeRamps,
    resolutionMm: 0.4,
    curveSmoothing: 2,
    dithering: 'none',
    profileName: savedProfile ? savedProfile.name : 'Standard White PLA',
  }));

  const [tone, setTone] = useState<ToneConfig>(DEFAULT_TONE);
  const [sourceCanvas, setSourceCanvas] = useState<HTMLCanvasElement | HTMLImageElement>(() =>
    createSampleArtworkCanvas()
  );
  const [usingSampleArt, setUsingSampleArt] = useState(true);
  const [pendingBoxesPrompt, setPendingBoxesPrompt] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [statusNotice, setStatusNotice] = useState<StatusNotice | null>(null);

  const filamentRef = useRef(filament);
  filamentRef.current = filament;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const configInputRef = useRef<HTMLInputElement>(null);

  const handleSaveConfig = useCallback(() => {
    try {
      const json = buildProjectConfigJson(sourceCanvas, layout, panels, filament, tone);
      const blob = new Blob([json], { type: 'application/json' });
      downloadBlob(blob, `panelforge_config_${panels.length}_panels.json`);
      setStatusNotice({ severity: 'success', message: 'Saved project config (.json)' });
    } catch (err) {
      setStatusNotice({
        severity: 'error',
        message: `Config save failed: ${getErrorMessage(err, 'Could not export the project config.')}`,
        onRetry: () => handleSaveConfig(),
      });
    }
  }, [sourceCanvas, layout, panels, filament, tone]);

  const handleImportConfigFile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const cfg = parseProjectConfig(text);
      const decodedImg = cfg.imageDataUrl ? await loadImageFromDataUrl(cfg.imageDataUrl) : null;
      const { nextFilament, keptPaletteName } = mergeImportedFilament(
        filamentRef.current,
        cfg.filament
      );

      if (decodedImg) {
        setSourceCanvas(decodedImg);
        setUsingSampleArt(false);
      }
      setLayout(cfg.layout);
      setPanels(cfg.panels);
      setFilament(nextFilament);
      setTone(cfg.tone);
      setSelectedPanelId(cfg.panels[0]?.id ?? 1);
      setPendingBoxesPrompt(false);
      setViewMode(cfg.layout.mappingMode === 'boxes' ? 'crop' : 'wall');
      setStatusNotice({
        severity: 'success',
        message: keptPaletteName
          ? `Imported config (${cfg.panels.length} panels) · kept active palette "${keptPaletteName}"`
          : `Imported config (${cfg.panels.length} panels)`,
      });
    } catch (err) {
      setStatusNotice({
        severity: 'error',
        message: `Import failed: ${getErrorMessage(err, 'Could not read that project config file.')}`,
      });
    }
  }, []);

  const loadImageFile = useCallback(
    (file: File, options?: { switchToWall?: boolean }) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        setSourceCanvas(img);
        setUsingSampleArt(false);
        setPanels((prev) => {
          if (layout.mappingMode === 'boxes' || viewMode === 'crop') {
            const boxes = computeDefaultCropBoxes(img, prev, layout);
            return prev.map((p, i) => ({ ...p, cropBox: boxes[i] ?? null }));
          }
          return prev.map((p) => ({ ...p, cropBox: null }));
        });
        if (options?.switchToWall) {
          setViewMode('wall');
        }
        setStatusNotice(null);
        URL.revokeObjectURL(url);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        setStatusNotice({
          severity: 'error',
          message:
            'Could not load that image. Please choose a valid PNG, JPEG, WebP, or GIF image file.',
        });
      };
      img.src = url;
    },
    [layout, viewMode]
  );

  const handleUnsupportedFile = useCallback((file: File) => {
    const ext = file.name.includes('.')
      ? `.${file.name.split('.').pop()?.toLowerCase()}`
      : 'this file type';
    setStatusNotice({
      severity: 'error',
      message: `Unsupported file (${ext}). Drop a .json project config or an image file (PNG, JPEG, WebP, GIF).`,
    });
  }, []);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            loadImageFile(file, { switchToWall: true });
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadImageFile]);

  const processedPanels = useMemo(() => {
    const isRelief3D = viewMode === '3d' && filament.orientation === 'face-up';
    const maxPreviewDim = isRelief3D
      ? previewQuality === 'ultra'
        ? 520
        : previewQuality === 'sharp'
          ? 320
          : 180
      : previewQuality === 'ultra'
        ? 1024
        : previewQuality === 'sharp'
          ? 560
          : 260;

    return panels.map((p) =>
      processPanel(sourceCanvas, p, panels, layout, filament, tone, {
        forExport: false,
        maxPreviewDim,
      })
    );
  }, [sourceCanvas, panels, layout, filament, tone, viewMode, previewQuality]);

  const ensureBoxesInitialized = useCallback(
    (currentPanels: PanelConfig[], currentLayout: LayoutConfig) => {
      const missing = currentPanels.some((p) => p.cropBox === null);
      if (!missing) return currentPanels;
      const defaults = computeDefaultCropBoxes(sourceCanvas, currentPanels, currentLayout);
      return currentPanels.map((p, i) => ({
        ...p,
        cropBox: p.cropBox ?? defaults[i] ?? null,
      }));
    },
    [sourceCanvas]
  );

  const handleViewModeChange = (mode: ViewMode) => {
    setViewMode(mode);
    if (mode === 'crop') {
      setPanels((prev) => ensureBoxesInitialized(prev, layout));
    }
  };

  const handleLayoutChange = (patch: Partial<LayoutConfig>) => {
    const nextLayout: LayoutConfig = { ...layout, ...patch };
    setLayout(nextLayout);
    if (patch.mappingMode === 'boxes') {
      setPendingBoxesPrompt(false);
      setPanels((prev) => ensureBoxesInitialized(prev, nextLayout));
    } else if (patch.panelWidthMm !== undefined || patch.panelHeightMm !== undefined) {
      const { w: srcW, h: srcH } = getImageDims(sourceCanvas);
      setPanels((prev) =>
        prev.map((p) =>
          p.cropBox
            ? {
                ...p,
                cropBox: adjustCropBoxAspect(
                  p.cropBox,
                  srcW,
                  srcH,
                  nextLayout.panelWidthMm,
                  getPanelHeightMm(p, nextLayout)
                ),
              }
            : p
        )
      );
    }
  };

  const handlePanelCountChange = (count: number) => {
    const clamped = Math.max(1, Math.min(12, count));
    const nextLayout = { ...layout, panelCount: clamped };
    setLayout(nextLayout);
    setPanels((prev) => {
      const resized = createPanelsForCount(clamped, prev);
      if (nextLayout.mappingMode === 'boxes' || viewMode === 'crop') {
        const defaults = computeDefaultCropBoxes(sourceCanvas, resized, nextLayout);
        return resized.map((p, i) => ({ ...p, cropBox: p.cropBox ?? defaults[i] ?? null }));
      }
      return resized;
    });
    if (selectedPanelId > clamped) setSelectedPanelId(clamped);
  };

  const handleUpdatePanel = (id: number, patch: Partial<PanelConfig>) => {
    const { w: srcW, h: srcH } = getImageDims(sourceCanvas);
    setPanels((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const merged = { ...p, ...patch };
        if (patch.heightMmOverride !== undefined && merged.cropBox) {
          merged.cropBox = adjustCropBoxAspect(
            merged.cropBox,
            srcW,
            srcH,
            layout.panelWidthMm,
            getPanelHeightMm(merged, layout)
          );
        }
        return merged;
      })
    );
  };

  const handleApplyStaggerPreset = (preset: StaggerPresetId) => {
    const offsets = computeStaggerOffsets(panels.length, preset);
    setPanels((prev) => prev.map((p, i) => ({ ...p, yOffsetMm: offsets[i] ?? 0 })));
  };

  const handleUpdateCropBox = (id: number, box: CropBox) => {
    setPanels((prev) => prev.map((p) => (p.id === id ? { ...p, cropBox: box } : p)));
    if (layout.mappingMode !== 'boxes') {
      setPendingBoxesPrompt(true);
    }
  };

  const handleApplyBoxesMode = () => {
    setPendingBoxesPrompt(false);
    handleLayoutChange({ mappingMode: 'boxes' });
  };

  const handleDismissBoxesPrompt = () => {
    setPendingBoxesPrompt(false);
  };

  const handleMatchAllSizes = () => {
    const active = panels.find((p) => p.id === selectedPanelId) ?? panels[0];
    if (!active?.cropBox) return;
    const { w: srcW, h: srcH } = getImageDims(sourceCanvas);
    const targetH = active.cropBox.h;
    setPanels((prev) =>
      prev.map((p) =>
        p.cropBox
          ? {
              ...p,
              cropBox: adjustCropBoxAspect(
                { ...p.cropBox, h: targetH },
                srcW,
                srcH,
                layout.panelWidthMm,
                getPanelHeightMm(p, layout)
              ),
            }
          : p
      )
    );
    if (layout.mappingMode !== 'boxes') {
      setPendingBoxesPrompt(true);
    }
  };

  const handleSyncWallStagger = () => {
    const withBoxes = panels.filter((p) => p.cropBox !== null);
    if (withBoxes.length === 0) return;
    const avgCenterY =
      withBoxes.reduce((sum, p) => sum + (p.cropBox!.y + p.cropBox!.h / 2), 0) /
      withBoxes.length;
    const avgBoxH =
      withBoxes.reduce((sum, p) => sum + p.cropBox!.h, 0) / withBoxes.length;
    const mmPerNormY = layout.panelHeightMm / Math.max(0.1, avgBoxH);

    setPanels((prev) =>
      prev.map((p) => {
        if (!p.cropBox) return p;
        const cy = p.cropBox.y + p.cropBox.h / 2;
        const rawOffset = (avgCenterY - cy) * mmPerNormY;
        const snapped = Math.round(rawOffset / 5) * 5;
        return { ...p, yOffsetMm: Math.max(-150, Math.min(150, snapped)) };
      })
    );
  };

  const handleResetBoxes = () => {
    const defaults = computeDefaultCropBoxes(sourceCanvas, panels, layout);
    setPanels((prev) => prev.map((p, i) => ({ ...p, cropBox: defaults[i] ?? null })));
    if (layout.mappingMode !== 'boxes') {
      setPendingBoxesPrompt(true);
    }
  };

  const buildPanelProject = (panelIndex: number) => {
    const panel = panels[panelIndex];
    const processed = processPanel(sourceCanvas, panel, panels, layout, filament, tone, {
      forExport: true,
    });
    const plan = computePanelSections(
      processed.heightMm,
      layout.plateWidthMm,
      layout.plateHeightMm,
      processed.widthMm,
      layout.sectionsPerPanel
    );
    const seamCuts = computeContentAwareSeamCuts(processed, plan, {
      enabled: layout.seamContentAware ?? true,
      searchWindowMm: layout.seamSearchWindowMm ?? 10,
      maxStep: getTotalDetailLayers(filament),
      orientation: filament.orientation,
      plateWidthMm: layout.plateWidthMm,
      plateHeightMm: layout.plateHeightMm,
    });
    const segments: ExportObjectGroup[] = [];
    for (let sr = 0; sr < plan.segRows; sr++) {
      for (let sc = 0; sc < plan.segCols; sc++) {
        const built = buildPanelMultiMaterialParts(processed, filament, {
          segCol: sc,
          segRow: sr,
          segCols: plan.segCols,
          segRows: plan.segRows,
          connectorStyle: layout.connectorStyle,
          connectorClearanceMm: layout.connectorClearanceMm,
          connectorDrawMm: layout.connectorDrawMm,
          connectorPocketDepthMm: layout.connectorPocketDepthMm,
          connectorProudMm: layout.connectorProudMm,
          connectorElephantFootMm: layout.connectorElephantFootMm,
          seamRowCuts: seamCuts.rowCuts,
          seamColCuts: seamCuts.colCuts,
          seamShiplap: layout.seamShiplap ?? true,
          seamDarkEdgeEnabled: layout.seamDarkEdgeEnabled ?? true,
          seamDarkEdgeWidthMm: layout.seamDarkEdgeWidthMm ?? 0.45,
          seamDarkEdgeThreshold: layout.seamDarkEdgeThreshold ?? 0.35,
        });
        const label =
          plan.segCols > 1
            ? `panel_${String(panelIndex + 1).padStart(2, '0')}_r${sr + 1}c${sc + 1}`
            : plan.segRows > 1
              ? `panel_${String(panelIndex + 1).padStart(2, '0')}_s${sr + 1}`
              : `panel_${String(panelIndex + 1).padStart(2, '0')}`;
        segments.push({
          name: label,
          plateName: label,
          widthMm: built.sectionWidthMm,
          heightMm: built.sectionHeightMm,
          parts: built.parts,
        });
      }
    }
    const keyCount =
      filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)
        ? countKeysForSectionPlan(plan, processed.widthMm, processed.heightMm)
        : 0;
    return {
      name: `panel_${String(panelIndex + 1).padStart(2, '0')}`,
      segments,
      keyCount,
      plan,
    };
  };

  const buildAllSegmentGroups = () => {
    const fileGroups: Array<{ filename: string; group: ExportObjectGroup }> = [];
    let totalKeys = 0;
    for (let i = 0; i < panels.length; i++) {
      const proj = buildPanelProject(i);
      for (const seg of proj.segments) {
        fileGroups.push({ filename: `${seg.name}.3mf`, group: seg });
      }
      totalKeys += proj.keyCount;
    }
    return { fileGroups, totalKeys };
  };

  const exportMultiPlate3mf = async () => {
    setIsExporting(true);
    setStatusNotice({
      severity: 'info',
      message:
        panels.length === 1
          ? 'Building multi-plate .3MF...'
          : `Building ${panels.length} panel .3MF files...`,
    });
    try {
      await new Promise((r) => setTimeout(r, 20));
      if (panels.length === 1) {
        const proj = buildPanelProject(0);
        const { blob, plateCount } = await buildMultiPlateProject3mf(
          proj.segments,
          layout,
          filament,
          proj.keyCount
        );
        downloadBlob(blob, `${proj.name}_${plateCount}plates.3mf`);
        setStatusNotice({
          severity: 'success',
          message: `Exported ${proj.name}.3mf (${plateCount} plates)`,
        });
      } else {
        const panelProjects = panels.map((_, i) => buildPanelProject(i));
        const zipBlob = await exportPerPanelMultiPlateZip(panelProjects, panels, layout, filament);
        downloadBlob(zipBlob, `panelforge_${panels.length}_panels_plates.zip`);
        setStatusNotice({
          severity: 'success',
          message: `Exported ${panels.length}× multi-plate .3MF files (.zip)`,
        });
      }
    } catch (err) {
      setStatusNotice({
        severity: 'error',
        message: `Export failed: ${getErrorMessage(err, 'Could not generate the .3MF export.')}`,
        onRetry: () => void exportMultiPlate3mf(),
      });
    } finally {
      setIsExporting(false);
    }
  };

  const exportAllZip = async () => {
    setIsExporting(true);
    setStatusNotice({ severity: 'info', message: 'Generating multi-color .3MF files...' });
    try {
      await new Promise((r) => setTimeout(r, 20));
      const { fileGroups, totalKeys } = buildAllSegmentGroups();
      const blob = await generateAllPanelsZip(fileGroups, panels, layout, filament, totalKeys);
      downloadBlob(blob, `panelforge_${panels.length}_panels_${filament.orientation}.zip`);
      setStatusNotice({
        severity: 'success',
        message: `Exported ${fileGroups.length} file${fileGroups.length === 1 ? '' : 's'}${totalKeys > 0 ? ` + ${formatConnectorCount(layout.connectorStyle, totalKeys)}` : ''}`,
      });
    } catch (err) {
      setStatusNotice({
        severity: 'error',
        message: `Export failed: ${getErrorMessage(err, 'Could not generate the .zip export.')}`,
        onRetry: () => void exportAllZip(),
      });
    } finally {
      setIsExporting(false);
    }
  };

  const exportSelectedPanel = async () => {
    const idx = Math.max(0, panels.findIndex((p) => p.id === selectedPanelId));
    setIsExporting(true);
    setStatusNotice({ severity: 'info', message: `Building multi-plate P${idx + 1}.3mf...` });
    try {
      await new Promise((r) => setTimeout(r, 20));
      const proj = buildPanelProject(idx);
      const { blob, plateCount } = await buildMultiPlateProject3mf(
        proj.segments,
        layout,
        filament,
        proj.keyCount
      );
      downloadBlob(blob, `${proj.name}_${plateCount}plates.3mf`);
      setStatusNotice({
        severity: 'success',
        message: `Downloaded P${idx + 1}.3mf (${plateCount} plates)`,
      });
    } catch (err) {
      setStatusNotice({
        severity: 'error',
        message: `Export failed: ${getErrorMessage(err, 'Could not export the selected panel.')}`,
        onRetry: () => void exportSelectedPanel(),
      });
    } finally {
      setIsExporting(false);
    }
  };

  const exportConnectorCoupon = async () => {
    setIsExporting(true);
    setStatusNotice({ severity: 'info', message: 'Building connector test coupon .3MF...' });
    try {
      await new Promise((r) => setTimeout(r, 20));
      const { blob, filename, plateCount } = await buildConnectorTestCoupon3mf(layout, filament);
      downloadBlob(blob, filename);
      setStatusNotice({
        severity: 'success',
        message: `Exported ${filename} (${plateCount} plate${plateCount === 1 ? '' : 's'})`,
      });
    } catch (err) {
      setStatusNotice({
        severity: 'error',
        message: `Coupon export failed: ${getErrorMessage(err, 'Could not generate the connector test coupon.')}`,
        onRetry: () => void exportConnectorCoupon(),
      });
    } finally {
      setIsExporting(false);
    }
  };

  const exportSelectedSvg = async () => {
    const idx = panels.findIndex((p) => p.id === selectedPanelId);
    const panel = panels[idx] ?? panels[0];
    setIsExporting(true);
    setStatusNotice({ severity: 'info', message: `Vectorizing P${idx + 1}.svg...` });
    try {
      await new Promise((r) => setTimeout(r, 15));
      const processed = processPanel(sourceCanvas, panel, panels, layout, filament, tone, {
        forExport: true,
      });
      const svg = buildLayeredSvgString(processed, filament);
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      downloadBlob(blob, `panel_${String(idx + 1).padStart(2, '0')}.svg`);
      setStatusNotice({
        severity: 'success',
        message: `Downloaded P${idx + 1}.svg (smoothed vectors)`,
      });
    } catch (err) {
      setStatusNotice({
        severity: 'error',
        message: `SVG export failed: ${getErrorMessage(err, 'Could not generate the SVG export.')}`,
        onRetry: () => void exportSelectedSvg(),
      });
    } finally {
      setIsExporting(false);
    }
  };

  const selectedPanelNumber =
    Math.max(0, panels.findIndex((p) => p.id === selectedPanelId)) + 1;

  const firstPlates = useMemo(() => {
    const firstPanel = panels[0];
    if (!firstPanel) return 1;
    const h = getPanelHeightMm(firstPanel, layout);
    const plan = computePanelSections(
      h,
      layout.plateWidthMm,
      layout.plateHeightMm,
      layout.panelWidthMm,
      layout.sectionsPerPanel
    );
    const keys =
      filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)
        ? countKeysForSectionPlan(plan, layout.panelWidthMm, h)
        : 0;
    return plan.sectionCount + (keys > 0 ? 1 : 0);
  }, [panels, layout, filament.orientation]);

  return (
    <div className="app-shell">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            loadImageFile(f, { switchToWall: true });
          }
          e.target.value = '';
        }}
      />

      <input
        ref={configInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportConfigFile(f);
          e.target.value = '';
        }}
      />

      <TopBar
        onUploadClick={() => fileInputRef.current?.click()}
        onSaveConfig={handleSaveConfig}
        onImportConfigClick={() => configInputRef.current?.click()}
        panelCount={panels.length}
        selectedPanelNumber={selectedPanelNumber}
        firstPlates={firstPlates}
        onExportMultiPlate3mf={() => void exportMultiPlate3mf()}
        onExportSelectedPanel={() => void exportSelectedPanel()}
        onExportAllZip={() => void exportAllZip()}
        onExportSelectedSvg={() => void exportSelectedSvg()}
        isExporting={isExporting}
      />

      <div className="workspace-body">
        <WallCanvas
          source={sourceCanvas}
          panels={panels}
          processedPanels={processedPanels}
          layout={layout}
          filament={filament}
          selectedPanelId={selectedPanelId}
          viewMode={viewMode}
          wallOverlay={wallOverlay}
          previewQuality={previewQuality}
          usingSampleArt={usingSampleArt}
          pendingBoxesPrompt={pendingBoxesPrompt}
          onSelectPanel={setSelectedPanelId}
          onUpdatePanelOffset={(id, yOffsetMm) => handleUpdatePanel(id, { yOffsetMm })}
          onUpdateCropBox={handleUpdateCropBox}
          onMatchAllSizes={handleMatchAllSizes}
          onSyncWallStagger={handleSyncWallStagger}
          onResetBoxes={handleResetBoxes}
          onMappingModeChange={(mappingMode) => handleLayoutChange({ mappingMode })}
          onApplyBoxesMode={handleApplyBoxesMode}
          onDismissBoxesPrompt={handleDismissBoxesPrompt}
          onViewModeChange={handleViewModeChange}
          onWallOverlayChange={setWallOverlay}
          onPreviewQualityChange={setPreviewQuality}
          onImageFile={loadImageFile}
          onConfigFile={(file) => void handleImportConfigFile(file)}
          onUnsupportedFile={handleUnsupportedFile}
        />

        <Inspector
          activeTab={inspectorTab}
          onTabChange={setInspectorTab}
          panels={panels}
          selectedPanelId={selectedPanelId}
          layout={layout}
          filament={filament}
          tone={tone}
          isExporting={isExporting}
          statusNotice={statusNotice}
          onDismissStatus={() => setStatusNotice(null)}
          onLayoutChange={handleLayoutChange}
          onPanelCountChange={handlePanelCountChange}
          onSelectPanel={setSelectedPanelId}
          onUpdatePanel={handleUpdatePanel}
          onApplyStaggerPreset={handleApplyStaggerPreset}
          onFilamentChange={(patch) => setFilament((prev) => ({ ...prev, ...patch }))}
          onToneChange={(patch) => setTone((prev) => ({ ...prev, ...patch }))}
          onResetFraming={() =>
            handleLayoutChange({ imageScale: 1.0, imagePanX: 0, imagePanY: 0 })
          }
          onResetTone={() => setTone(DEFAULT_TONE)}
          onOpenCalibration={() => setCalibrationOpen(true)}
          onOpenCropPanels={() => handleViewModeChange('crop')}
          onExportMultiPlate3mf={exportMultiPlate3mf}
          onExportSelectedPanel={exportSelectedPanel}
          onExportSelectedSvg={exportSelectedSvg}
          onExportAllZip={exportAllZip}
          onExportConnectorCoupon={() => void exportConnectorCoupon()}
        />
      </div>

      {calibrationOpen && (
        <ErrorBoundary
          resetKeys={[calibrationOpen]}
          fallback={({ reset }) => (
            <ErrorFallbackCard
              variant="modal"
              title="Calibration window encountered an error"
              description="Your loaded artwork and layout settings are safe. Close the calibration window or retry."
              primaryLabel="Close Calibration"
              onPrimary={() => {
                reset();
                setCalibrationOpen(false);
              }}
              secondaryLabel="Retry"
              onSecondary={reset}
            />
          )}
        >
          <CalibrationModal
            filament={filament}
            onFilamentChange={(patch) => setFilament((prev) => ({ ...prev, ...patch }))}
            onClose={() => setCalibrationOpen(false)}
          />
        </ErrorBoundary>
      )}
    </div>
  );
}

export default App;
