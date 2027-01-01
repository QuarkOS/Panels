import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CropBox,
  ExportProgress,
  FilamentConfig,
  InspectorTab,
  LayoutConfig,
  PanelConfig,
  PreviewQuality,
  ToneConfig,
  ViewMode,
  WallOverlayMode,
} from './types';
import {
  buildProjectConfigJson,
  loadImageFromDataUrl,
  parseProjectConfig,
} from './lib/projectConfig';
import { loadCalibrationProfile } from './lib/calibration';
import {
  adjustCropBoxAspect,
  computeDefaultCropBoxes,
  getPanelHeightMm,
} from './lib/imageProcessor';
import { DEFAULT_CONNECTOR_STYLE, downloadBlob } from './lib/mesh3mf';
import { ExportWorkerClient } from './lib/exportClient';
import { PanelPreviewCache } from './lib/previewCache';
import { createSampleArtworkCanvas } from './lib/sampleArt';
import { TopBar } from './components/TopBar';
import { WallCanvas } from './components/WallCanvas';
import { Inspector, type StaggerPresetId } from './components/Inspector';
import { CalibrationModal } from './components/CalibrationModal';
import './App.css';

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
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [activeDragPanelId, setActiveDragPanelId] = useState<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const configInputRef = useRef<HTMLInputElement>(null);
  const previewCacheRef = useRef<PanelPreviewCache | null>(null);
  if (!previewCacheRef.current) {
    previewCacheRef.current = new PanelPreviewCache(96);
  }
  const exportClientRef = useRef<ExportWorkerClient | null>(null);
  if (!exportClientRef.current) {
    exportClientRef.current = new ExportWorkerClient();
  }

  useEffect(() => {
    const client = exportClientRef.current;
    return () => {
      client?.dispose();
    };
  }, []);

  const handleSaveConfig = useCallback(() => {
    try {
      const json = buildProjectConfigJson(sourceCanvas, layout, panels, filament, tone);
      const blob = new Blob([json], { type: 'application/json' });
      downloadBlob(blob, `panelforge_config_${panels.length}_panels.json`);
      setExportMessage('Saved project config (.json)');
    } catch (err) {
      setExportMessage(`Config save failed: ${(err as Error).message}`);
    }
  }, [sourceCanvas, layout, panels, filament, tone]);

  const handleImportConfigFile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const cfg = parseProjectConfig(text);
      if (cfg.imageDataUrl) {
        const img = await loadImageFromDataUrl(cfg.imageDataUrl);
        setSourceCanvas(img);
        setUsingSampleArt(false);
      }
      setLayout(cfg.layout);
      setPanels(cfg.panels);
      const importedHasCalibration =
        cfg.filament.calibrationMode === 'measured' &&
        ((cfg.filament.measuredSteps?.length ?? 0) >= 2 ||
          Object.keys(cfg.filament.calibratedRamps ?? {}).length > 0);
      let keptPaletteName: string | null = null;
      setFilament((prev) => {
        if (importedHasCalibration) {
          return {
            ...cfg.filament,
            useGrayFilament:
              cfg.filament.useGrayFilament ||
              Boolean(cfg.filament.activeRamps?.some((k) => k.includes('gray'))),
          };
        }
        if (prev.calibrationMode === 'measured') {
          keptPaletteName = prev.profileName;
          return {
            ...cfg.filament,
            calibrationMode: prev.calibrationMode,
            measuredSteps: prev.measuredSteps,
            measuredGraySteps: prev.measuredGraySteps,
            measuredGrayOnBlackSteps: prev.measuredGrayOnBlackSteps,
            calibratedRamps: prev.calibratedRamps,
            activeRamps: prev.activeRamps,
            useGrayFilament: prev.useGrayFilament,
            layerHeightMm: prev.layerHeightMm,
            initialLayerHeightMm: prev.initialLayerHeightMm,
            variableLayerHeights: prev.variableLayerHeights,
            earlyLayerHeightMm: prev.earlyLayerHeightMm,
            backingLayerHeightMm: prev.backingLayerHeightMm,
            whiteLayers: prev.whiteLayers,
            profileName: prev.profileName,
          };
        }
        return cfg.filament;
      });
      setTone(cfg.tone);
      setSelectedPanelId(cfg.panels[0]?.id ?? 1);
      setViewMode(cfg.layout.mappingMode === 'boxes' ? 'crop' : 'wall');
      setExportMessage(
        keptPaletteName
          ? `Imported config (${cfg.panels.length} panels) · kept active palette "${keptPaletteName}"`
          : `Imported config (${cfg.panels.length} panels)`
      );
    } catch (err) {
      setExportMessage(`Import failed: ${(err as Error).message}`);
    }
  }, []);

  const loadImageFile = useCallback(
    (file: File) => {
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
        URL.revokeObjectURL(url);
      };
      img.src = url;
    },
    [layout, viewMode]
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            loadImageFile(file);
            setViewMode('wall');
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadImageFile]);

  const deferredPanels = useDeferredValue(panels);
  const deferredLayout = useDeferredValue(layout);
  const deferredFilament = useDeferredValue(filament);
  const deferredTone = useDeferredValue(tone);
  const deferredPreviewQuality = useDeferredValue(previewQuality);

  const isPreviewRefining =
    activeDragPanelId !== null ||
    panels !== deferredPanels ||
    layout !== deferredLayout ||
    filament !== deferredFilament ||
    tone !== deferredTone ||
    previewQuality !== deferredPreviewQuality;

  const processedPanels = useMemo(() => {
    const isRelief3D = viewMode === '3d' && filament.orientation === 'face-up';
    const targetMaxPreviewDim = isRelief3D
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
    const draftMaxPreviewDim = isRelief3D ? 140 : 180;

    return previewCacheRef.current!.getProcessedPanels(
      sourceCanvas,
      panels,
      layout,
      filament,
      tone,
      {
        targetMaxPreviewDim,
        draftMaxPreviewDim,
        useDraftForMisses: isPreviewRefining,
        activeDragPanelId,
      }
    );
  }, [
    sourceCanvas,
    panels,
    layout,
    filament,
    tone,
    viewMode,
    previewQuality,
    isPreviewRefining,
    activeDragPanelId,
  ]);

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
      setLayout((prev) =>
        prev.mappingMode === 'boxes' ? prev : { ...prev, mappingMode: 'boxes' }
      );
    }
  };

  const handleLayoutChange = (patch: Partial<LayoutConfig>) => {
    const nextLayout: LayoutConfig = { ...layout, ...patch };
    setLayout(nextLayout);
    if (patch.mappingMode === 'boxes') {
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
      setLayout((prev) => ({ ...prev, mappingMode: 'boxes' }));
    }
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
  };

  const handleCancelExport = useCallback(() => {
    exportClientRef.current?.cancel();
    setIsExporting(false);
    setExportProgress(null);
    setExportMessage(null);
  }, []);

  const runWorkerExport = useCallback(
    (
      kind: 'multi-plate-3mf' | 'all-zip' | 'selected-panel' | 'connector-coupon' | 'selected-svg',
      selectedPanelIndex?: number
    ) => {
      setIsExporting(true);
      setExportMessage(null);
      void exportClientRef.current?.startExport({
        kind,
        sourceCanvas,
        panels,
        layout,
        filament,
        tone,
        selectedPanelIndex,
        onProgress: (progress) => {
          setExportProgress(progress);
        },
        onComplete: (message) => {
          setIsExporting(false);
          setExportProgress(null);
          setExportMessage(message);
        },
        onError: (message) => {
          setIsExporting(false);
          setExportProgress(null);
          const prefix =
            kind === 'connector-coupon'
              ? 'Coupon export failed'
              : kind === 'selected-svg'
                ? 'SVG export failed'
                : 'Export failed';
          setExportMessage(`${prefix}: ${message}`);
        },
      });
    },
    [sourceCanvas, panels, layout, filament, tone]
  );

  const exportMultiPlate3mf = useCallback(() => {
    runWorkerExport('multi-plate-3mf');
  }, [runWorkerExport]);

  const exportAllZip = useCallback(() => {
    runWorkerExport('all-zip');
  }, [runWorkerExport]);

  const exportSelectedPanel = useCallback(() => {
    const idx = Math.max(0, panels.findIndex((p) => p.id === selectedPanelId));
    runWorkerExport('selected-panel', idx);
  }, [panels, selectedPanelId, runWorkerExport]);

  const exportConnectorCoupon = useCallback(() => {
    runWorkerExport('connector-coupon');
  }, [runWorkerExport]);

  const exportSelectedSvg = useCallback(() => {
    const idx = Math.max(0, panels.findIndex((p) => p.id === selectedPanelId));
    runWorkerExport('selected-svg', idx);
  }, [panels, selectedPanelId, runWorkerExport]);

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
            loadImageFile(f);
            setViewMode('wall');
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
        onQuickExport={exportMultiPlate3mf}
        onCancelExport={handleCancelExport}
        isExporting={isExporting}
        exportProgress={exportProgress}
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
          onSelectPanel={setSelectedPanelId}
          onUpdatePanelOffset={(id, yOffsetMm) => handleUpdatePanel(id, { yOffsetMm })}
          onPanelDragChange={setActiveDragPanelId}
          onUpdateCropBox={handleUpdateCropBox}
          onMatchAllSizes={handleMatchAllSizes}
          onSyncWallStagger={handleSyncWallStagger}
          onResetBoxes={handleResetBoxes}
          onViewModeChange={handleViewModeChange}
          onWallOverlayChange={setWallOverlay}
          onPreviewQualityChange={setPreviewQuality}
          onImageFile={loadImageFile}
          onConfigFile={(file) => void handleImportConfigFile(file)}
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
          exportProgress={exportProgress}
          exportMessage={exportMessage}
          onLayoutChange={handleLayoutChange}
          onPanelCountChange={handlePanelCountChange}
          onUpdatePanel={handleUpdatePanel}
          onApplyStaggerPreset={handleApplyStaggerPreset}
          onFilamentChange={(patch) => setFilament((prev) => ({ ...prev, ...patch }))}
          onToneChange={(patch) => setTone((prev) => ({ ...prev, ...patch }))}
          onResetTone={() => setTone(DEFAULT_TONE)}
          onOpenCalibration={() => setCalibrationOpen(true)}
          onOpenBoxCharacters={() => handleViewModeChange('crop')}
          onExportMultiPlate3mf={exportMultiPlate3mf}
          onExportSelectedPanel={exportSelectedPanel}
          onExportSelectedSvg={exportSelectedSvg}
          onExportAllZip={exportAllZip}
          onExportConnectorCoupon={exportConnectorCoupon}
          onCancelExport={handleCancelExport}
        />
      </div>

      {calibrationOpen && (
        <CalibrationModal
          filament={filament}
          onFilamentChange={(patch) => setFilament((prev) => ({ ...prev, ...patch }))}
          onClose={() => setCalibrationOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
