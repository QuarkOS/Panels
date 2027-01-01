import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CropBox,
  ExportObjectGroup,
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
import { getTotalDetailLayers, loadCalibrationProfile } from './lib/calibration';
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
import {
  areSnapshotsEqual,
  cloneSnapshot,
  createHistoryState,
  pushHistory,
  redoHistory,
  undoHistory,
  type HistoryState,
  type WorkspaceSnapshot,
} from './lib/history';
import {
  blobToImage,
  cacheSourceBlob,
  loadWorkspaceDraft,
  saveWorkspaceDraft,
  sourceToBlob,
} from './lib/workspaceStorage';
import { TopBar, type SaveStatus } from './components/TopBar';
import { ActionToast, type ToastNotice } from './components/ActionToast';
import { WallCanvas } from './components/WallCanvas';
import { Inspector, type StaggerPresetId } from './components/Inspector';
import { CalibrationModal } from './components/CalibrationModal';
import './App.css';

const REFERENCE_6_OFFSETS = [0, 45, -35, 15, 45, 0];

const STAGGER_PRESET_LABELS: Record<StaggerPresetId, string> = {
  reference6: 'Reference',
  wave: 'Wave',
  alternating: 'Alternate',
  arch: 'Arch',
  ascending: 'Ascending',
  flat: 'Flat',
};

const AUTOSAVE_DEBOUNCE_MS = 600;

function isTextInputElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type.toLowerCase();
    return (
      type === 'text' ||
      type === 'number' ||
      type === 'search' ||
      type === 'email' ||
      type === 'url' ||
      type === 'password' ||
      type === 'tel'
    );
  }
  return false;
}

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
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  // Undo / redo history and gesture transaction state
  const [history, setHistory] = useState<HistoryState>(() => createHistoryState());
  const pendingTransactionRef = useRef<WorkspaceSnapshot | null>(null);

  // Autosave state
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savePending, setSavePending] = useState(false);
  const hydratedRef = useRef(false);
  const skipNextAutosaveRef = useRef(false);
  const userEditedRef = useRef(false);
  const saveSeqRef = useRef(0);

  // Non-blocking action toast
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const toastIdRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string, undoable = true) => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, message, undoable });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 6000);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Keep a live ref to the current undoable workspace slice so async callbacks
  // and gesture commits always inspect up-to-date state.
  const workspaceRef = useRef<WorkspaceSnapshot>({
    layout,
    panels,
    tone,
    sourceCanvas,
    usingSampleArt,
  });
  workspaceRef.current = { layout, panels, tone, sourceCanvas, usingSampleArt };

  const recordUndoSnapshot = useCallback(() => {
    userEditedRef.current = true;
    if (pendingTransactionRef.current !== null) return;
    const snap = workspaceRef.current;
    setHistory((prev) => pushHistory(prev, snap));
  }, []);

  const beginHistoryTransaction = useCallback(() => {
    if (pendingTransactionRef.current === null) {
      pendingTransactionRef.current = cloneSnapshot(workspaceRef.current);
    }
  }, []);

  const commitHistoryTransaction = useCallback(() => {
    const before = pendingTransactionRef.current;
    if (!before) return;
    pendingTransactionRef.current = null;
    if (!areSnapshotsEqual(before, workspaceRef.current)) {
      userEditedRef.current = true;
      setHistory((prev) => pushHistory(prev, before));
    }
  }, []);

  // Safety net: ensure any pointer-drag transaction commits if released outside the element
  useEffect(() => {
    const onGlobalPointerEnd = () => {
      if (pendingTransactionRef.current !== null) {
        commitHistoryTransaction();
      }
    };
    window.addEventListener('pointerup', onGlobalPointerEnd);
    window.addEventListener('pointercancel', onGlobalPointerEnd);
    return () => {
      window.removeEventListener('pointerup', onGlobalPointerEnd);
      window.removeEventListener('pointercancel', onGlobalPointerEnd);
    };
  }, [commitHistoryTransaction]);

  const applySnapshot = useCallback((snap: WorkspaceSnapshot) => {
    setLayout(snap.layout);
    setPanels(snap.panels);
    setTone(snap.tone);
    setSourceCanvas(snap.sourceCanvas);
    setUsingSampleArt(snap.usingSampleArt);
    setSelectedPanelId((curr) =>
      snap.panels.some((p) => p.id === curr) ? curr : (snap.panels[0]?.id ?? 1)
    );
  }, []);

  const handleUndo = useCallback(() => {
    if (pendingTransactionRef.current !== null) {
      commitHistoryTransaction();
    }
    setHistory((prev) => {
      const { history: next, restored } = undoHistory(prev, workspaceRef.current);
      if (restored) {
        userEditedRef.current = true;
        applySnapshot(restored);
      }
      return next;
    });
  }, [applySnapshot, commitHistoryTransaction]);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      const { history: next, restored } = redoHistory(prev, workspaceRef.current);
      if (restored) {
        userEditedRef.current = true;
        applySnapshot(restored);
      }
      return next;
    });
  }, [applySnapshot]);

  // Global keyboard shortcuts: Ctrl/Cmd+Z (Undo) and Ctrl/Cmd+Shift+Z / Ctrl+Y (Redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (calibrationOpen) return;
      if (isTextInputElement(e.target) || isTextInputElement(document.activeElement)) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if (key === 'y' && !e.shiftKey) {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [calibrationOpen, handleUndo, handleRedo]);

  // Hydrate latest autosaved workspace from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await loadWorkspaceDraft();
      if (cancelled) return;

      if (!res.ok) {
        setSaveStatus('unavailable');
        setSaveError(res.error);
        hydratedRef.current = true;
        return;
      }

      const draft = res.data;
      if (draft && !userEditedRef.current) {
        let restoredSource: HTMLCanvasElement | HTMLImageElement | null = null;
        let restoredSample = draft.usingSampleArt;
        if (!draft.usingSampleArt && draft.artworkBlob) {
          try {
            restoredSource = await blobToImage(draft.artworkBlob);
          } catch {
            restoredSource = createSampleArtworkCanvas();
            restoredSample = true;
          }
        }
        if (cancelled || userEditedRef.current) {
          hydratedRef.current = true;
          return;
        }
        skipNextAutosaveRef.current = true;
        setLayout(draft.layout);
        setPanels(draft.panels);
        setFilament(draft.filament);
        setTone(draft.tone);
        setUsingSampleArt(restoredSample);
        if (restoredSource) {
          setSourceCanvas(restoredSource);
        }
        setSelectedPanelId(draft.panels[0]?.id ?? 1);
        setSaveStatus('restored');
        setSaveError(null);
      }
      hydratedRef.current = true;
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced autosave to IndexedDB whenever workspace state changes
  useEffect(() => {
    if (!hydratedRef.current) return;
    if (skipNextAutosaveRef.current) {
      skipNextAutosaveRef.current = false;
      return;
    }

    userEditedRef.current = true;
    setSavePending(true);
    setSaveStatus((prev) => (prev === 'unavailable' ? 'unavailable' : 'saving'));
    const seq = ++saveSeqRef.current;

    const timer = window.setTimeout(() => {
      void (async () => {
        const artworkBlob = usingSampleArt ? null : await sourceToBlob(sourceCanvas);
        if (seq !== saveSeqRef.current) return;
        const result = await saveWorkspaceDraft({
          version: 1,
          savedAt: Date.now(),
          layout,
          panels,
          filament,
          tone,
          usingSampleArt,
          artworkBlob,
        });
        if (seq !== saveSeqRef.current) return;
        setSavePending(false);
        if (result.ok) {
          setSaveStatus('saved');
          setSaveError(null);
        } else {
          setSaveStatus('unavailable');
          setSaveError(result.error);
        }
      })();
    }, AUTOSAVE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [layout, panels, filament, tone, sourceCanvas, usingSampleArt]);

  // Register beforeunload guard ONLY when a save is pending or storage failed after edits
  const shouldGuardUnload = savePending || (saveStatus === 'unavailable' && userEditedRef.current);
  useEffect(() => {
    if (!shouldGuardUnload) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [shouldGuardUnload]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const configInputRef = useRef<HTMLInputElement>(null);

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
      let loadedImg: HTMLImageElement | null = null;
      if (cfg.imageDataUrl) {
        loadedImg = await loadImageFromDataUrl(cfg.imageDataUrl);
      }
      recordUndoSnapshot();
      if (loadedImg) {
        setSourceCanvas(loadedImg);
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
      showToast(`Imported config (${cfg.panels.length} panels)`, true);
    } catch (err) {
      setExportMessage(`Import failed: ${(err as Error).message}`);
    }
  }, [recordUndoSnapshot, showToast]);

  const loadImageFile = useCallback(
    (file: File, origin: 'upload' | 'paste' = 'upload') => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        cacheSourceBlob(img, file);
        recordUndoSnapshot();
        const currentLayout = workspaceRef.current.layout;
        setSourceCanvas(img);
        setUsingSampleArt(false);
        setPanels((prev) => {
          if (currentLayout.mappingMode === 'boxes' || viewMode === 'crop') {
            const boxes = computeDefaultCropBoxes(img, prev, currentLayout);
            return prev.map((p, i) => ({ ...p, cropBox: boxes[i] ?? null }));
          }
          return prev.map((p) => ({ ...p, cropBox: null }));
        });
        URL.revokeObjectURL(url);
        showToast(origin === 'paste' ? 'Pasted artwork from clipboard' : 'Loaded new artwork', true);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        setExportMessage('Could not load image file.');
      };
      img.src = url;
    },
    [viewMode, recordUndoSnapshot, showToast]
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (calibrationOpen) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            loadImageFile(file, 'paste');
            setViewMode('wall');
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadImageFile, calibrationOpen]);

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
      setLayout((prev) =>
        prev.mappingMode === 'boxes' ? prev : { ...prev, mappingMode: 'boxes' }
      );
    }
  };

  const handleLayoutChange = (patch: Partial<LayoutConfig>) => {
    recordUndoSnapshot();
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
    recordUndoSnapshot();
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
    recordUndoSnapshot();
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
    recordUndoSnapshot();
    const offsets = computeStaggerOffsets(panels.length, preset);
    setPanels((prev) => prev.map((p, i) => ({ ...p, yOffsetMm: offsets[i] ?? 0 })));
    showToast(`Applied ${STAGGER_PRESET_LABELS[preset]} stagger`, true);
  };

  const handleUpdateCropBox = (id: number, box: CropBox) => {
    recordUndoSnapshot();
    setPanels((prev) => prev.map((p) => (p.id === id ? { ...p, cropBox: box } : p)));
    if (layout.mappingMode !== 'boxes') {
      setLayout((prev) => ({ ...prev, mappingMode: 'boxes' }));
    }
  };

  const handleMatchAllSizes = () => {
    const active = panels.find((p) => p.id === selectedPanelId) ?? panels[0];
    if (!active?.cropBox) return;
    recordUndoSnapshot();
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
    showToast('Matched all crop box sizes', true);
  };

  const handleSyncWallStagger = () => {
    const withBoxes = panels.filter((p) => p.cropBox !== null);
    if (withBoxes.length === 0) return;
    recordUndoSnapshot();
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
    showToast('Synced wall stagger to boxes', true);
  };

  const handleResetBoxes = () => {
    recordUndoSnapshot();
    const defaults = computeDefaultCropBoxes(sourceCanvas, panels, layout);
    setPanels((prev) => prev.map((p, i) => ({ ...p, cropBox: defaults[i] ?? null })));
    showToast('Reset crop boxes', true);
  };

  const handleToneChange = (patch: Partial<ToneConfig>) => {
    recordUndoSnapshot();
    setTone((prev) => ({ ...prev, ...patch }));
  };

  const handleResetTone = () => {
    recordUndoSnapshot();
    setTone(DEFAULT_TONE);
    showToast('Reset tone adjustments', true);
  };

  const handleResetToSample = () => {
    recordUndoSnapshot();
    const sample = createSampleArtworkCanvas();
    setSourceCanvas(sample);
    setUsingSampleArt(true);
    setLayout((prev) => ({
      ...prev,
      panelCount: 6,
      panelWidthMm: 80,
      panelHeightMm: 240,
      gapMm: 10,
      mappingMode: 'wall',
      imageScale: 1.0,
      imagePanX: 0,
      imagePanY: 0,
    }));
    setPanels(createPanelsForCount(6));
    setTone(DEFAULT_TONE);
    setSelectedPanelId(1);
    setViewMode('wall');
    showToast('Reset to sample artwork', true);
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
    setExportMessage(
      panels.length === 1
        ? 'Building multi-plate .3MF...'
        : `Building ${panels.length} character .3MF files...`
    );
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
        setExportMessage(`Exported ${proj.name}.3mf (${plateCount} plates)`);
      } else {
        const panelProjects = panels.map((_, i) => buildPanelProject(i));
        const zipBlob = await exportPerPanelMultiPlateZip(panelProjects, panels, layout, filament);
        downloadBlob(zipBlob, `panelforge_${panels.length}_characters.zip`);
        setExportMessage(`Exported ${panels.length}× multi-plate .3MF files (.zip)`);
      }
    } catch (err) {
      setExportMessage(`Export failed: ${(err as Error).message}`);
    } finally {
      setIsExporting(false);
    }
  };

  const exportAllZip = async () => {
    setIsExporting(true);
    setExportMessage('Generating multi-color .3MF files...');
    try {
      await new Promise((r) => setTimeout(r, 20));
      const { fileGroups, totalKeys } = buildAllSegmentGroups();
      const blob = await generateAllPanelsZip(fileGroups, panels, layout, filament, totalKeys);
      downloadBlob(blob, `panelforge_${panels.length}_panels_${filament.orientation}.zip`);
      setExportMessage(
        `Exported ${fileGroups.length} file${fileGroups.length === 1 ? '' : 's'}${totalKeys > 0 ? ` + ${totalKeys} keys` : ''}`
      );
    } catch (err) {
      setExportMessage(`Export failed: ${(err as Error).message}`);
    } finally {
      setIsExporting(false);
    }
  };

  const exportSelectedPanel = async () => {
    const idx = Math.max(0, panels.findIndex((p) => p.id === selectedPanelId));
    setIsExporting(true);
    setExportMessage(`Building multi-plate P${idx + 1}.3mf...`);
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
      setExportMessage(`Downloaded P${idx + 1}.3mf (${plateCount} plates)`);
    } catch (err) {
      setExportMessage(`Export failed: ${(err as Error).message}`);
    } finally {
      setIsExporting(false);
    }
  };

  const exportConnectorCoupon = async () => {
    setIsExporting(true);
    setExportMessage('Building connector test coupon .3MF...');
    try {
      await new Promise((r) => setTimeout(r, 20));
      const { blob, filename, plateCount } = await buildConnectorTestCoupon3mf(layout, filament);
      downloadBlob(blob, filename);
      setExportMessage(`Exported ${filename} (${plateCount} plate${plateCount === 1 ? '' : 's'})`);
    } catch (err) {
      setExportMessage(`Coupon export failed: ${(err as Error).message}`);
    } finally {
      setIsExporting(false);
    }
  };

  const exportSelectedSvg = async () => {
    const idx = panels.findIndex((p) => p.id === selectedPanelId);
    const panel = panels[idx] ?? panels[0];
    setIsExporting(true);
    setExportMessage(`Vectorizing P${idx + 1}.svg...`);
    try {
      await new Promise((r) => setTimeout(r, 15));
      const processed = processPanel(sourceCanvas, panel, panels, layout, filament, tone, {
        forExport: true,
      });
      const svg = buildLayeredSvgString(processed, filament);
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      downloadBlob(blob, `panel_${String(idx + 1).padStart(2, '0')}.svg`);
      setExportMessage(`Downloaded P${idx + 1}.svg (smoothed vectors)`);
    } catch (err) {
      setExportMessage(`SVG export failed: ${(err as Error).message}`);
    } finally {
      setIsExporting(false);
    }
  };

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
        onQuickExport={() => void exportMultiPlate3mf()}
        isExporting={isExporting}
        canUndo={history.past.length > 0}
        canRedo={history.future.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        saveStatus={saveStatus}
        saveError={saveError}
        showResetSample={saveStatus === 'restored' || !usingSampleArt}
        onResetToSample={handleResetToSample}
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
          onUpdateCropBox={handleUpdateCropBox}
          onMatchAllSizes={handleMatchAllSizes}
          onSyncWallStagger={handleSyncWallStagger}
          onResetBoxes={handleResetBoxes}
          onViewModeChange={handleViewModeChange}
          onWallOverlayChange={setWallOverlay}
          onPreviewQualityChange={setPreviewQuality}
          onImageFile={(file) => loadImageFile(file, 'upload')}
          onConfigFile={(file) => void handleImportConfigFile(file)}
          onBeginGesture={beginHistoryTransaction}
          onEndGesture={commitHistoryTransaction}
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
          exportMessage={exportMessage}
          onLayoutChange={handleLayoutChange}
          onPanelCountChange={handlePanelCountChange}
          onUpdatePanel={handleUpdatePanel}
          onApplyStaggerPreset={handleApplyStaggerPreset}
          onFilamentChange={(patch) => setFilament((prev) => ({ ...prev, ...patch }))}
          onToneChange={handleToneChange}
          onResetTone={handleResetTone}
          onOpenCalibration={() => setCalibrationOpen(true)}
          onOpenBoxCharacters={() => handleViewModeChange('crop')}
          onExportMultiPlate3mf={exportMultiPlate3mf}
          onExportSelectedPanel={exportSelectedPanel}
          onExportSelectedSvg={exportSelectedSvg}
          onExportAllZip={exportAllZip}
          onExportConnectorCoupon={() => void exportConnectorCoupon()}
          onBeginGesture={beginHistoryTransaction}
          onEndGesture={commitHistoryTransaction}
        />
      </div>

      <ActionToast
        toast={toast}
        canUndo={history.past.length > 0}
        onUndo={handleUndo}
        onDismiss={dismissToast}
      />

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
