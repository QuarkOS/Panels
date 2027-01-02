import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CropBox,
  ExportProgress,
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
import { loadCalibrationProfile } from './lib/calibration';
import {
  adjustCropBoxAspect,
  computeDefaultCropBoxes,
  getPanelHeightMm,
} from './lib/imageProcessor';
import {
  computePanelSections,
  countKeysForSectionPlan,
  DEFAULT_CONNECTOR_STYLE,
  downloadBlob,
  isConnectorEnabled,
} from './lib/panelPlanning';
import type { ExportWorkerClient } from './lib/exportClient';
import { PanelPreviewCache } from './lib/previewCache';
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
import { ErrorBoundary, ErrorFallbackCard } from './components/ErrorBoundary';
import './App.css';

const CalibrationModal = lazy(() =>
  import('./components/CalibrationModal').then((m) => ({ default: m.CalibrationModal }))
);
const GuideModal = lazy(() =>
  import('./components/GuideModal').then((m) => ({ default: m.GuideModal }))
);
const AiPromptModal = lazy(() =>
  import('./components/AiPromptModal').then((m) => ({ default: m.AiPromptModal }))
);

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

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

function createBlankArtworkCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 1800;
  canvas.height = 780;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0c0d10';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

function App() {
  const savedProfile = useMemo(() => loadCalibrationProfile(), []);

  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('panels');
  const [viewMode, setViewMode] = useState<ViewMode>('wall');
  const [wallOverlay, setWallOverlay] = useState<WallOverlayMode>('simulated');
  const [previewQuality, setPreviewQuality] = useState<PreviewQuality>('sharp');
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [aiPromptOpen, setAiPromptOpen] = useState(false);
  const anyModalOpen = calibrationOpen || guideOpen || aiPromptOpen;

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
    connectorElephantFootMm: 0,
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
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [activeDragPanelId, setActiveDragPanelId] = useState<number | null>(null);
  const [isKeyboardStaggering, setIsKeyboardStaggering] = useState(false);
  const kbStaggerTimerRef = useRef<number | null>(null);
  const lastProcessedPanelsRef = useRef<ReturnType<PanelPreviewCache['getProcessedPanels']> | null>(null);

  const filamentRef = useRef(filament);
  filamentRef.current = filament;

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
      if (kbStaggerTimerRef.current !== null) {
        window.clearTimeout(kbStaggerTimerRef.current);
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
      if (anyModalOpen) return;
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
  }, [anyModalOpen, handleUndo, handleRedo]);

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
  const blankCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCacheRef = useRef<PanelPreviewCache | null>(null);
  if (!previewCacheRef.current) {
    previewCacheRef.current = new PanelPreviewCache(96);
  }
  const exportClientRef = useRef<ExportWorkerClient | null>(null);

  useEffect(() => {
    return () => {
      exportClientRef.current?.dispose();
    };
  }, []);

  const handleSaveConfig = useCallback(async () => {
    try {
      const { buildProjectConfigJson } = await import('./lib/projectConfig');
      const json = buildProjectConfigJson(sourceCanvas, layout, panels, filament, tone);
      const blob = new Blob([json], { type: 'application/json' });
      downloadBlob(blob, `panel_config_${panels.length}_panels.json`);
      setStatusNotice({ severity: 'success', message: 'Saved project config (.json)' });
    } catch (err) {
      setStatusNotice({
        severity: 'error',
        message: `Config save failed: ${getErrorMessage(err, 'Could not export the project config.')}`,
        onRetry: () => {
          void handleSaveConfig();
        },
      });
    }
  }, [sourceCanvas, layout, panels, filament, tone]);

  const handleImportConfigFile = useCallback(async (file: File) => {
    try {
      const [text, projectConfig] = await Promise.all([
        file.text(),
        import('./lib/projectConfig'),
      ]);
      const cfg = projectConfig.parseProjectConfig(text);
      const decodedImg = cfg.imageDataUrl
        ? await projectConfig.loadImageFromDataUrl(cfg.imageDataUrl)
        : null;
      const { nextFilament, keptPaletteName } = projectConfig.mergeImportedFilament(
        filamentRef.current,
        cfg.filament
      );

      recordUndoSnapshot();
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
      showToast(`Imported config (${cfg.panels.length} panels)`, true);
    } catch (err) {
      setStatusNotice({
        severity: 'error',
        message: `Import failed: ${getErrorMessage(err, 'Could not read that project config file.')}`,
      });
    }
  }, [recordUndoSnapshot, showToast]);

  const loadImageFile = useCallback(
    (file: File, options?: { switchToWall?: boolean; origin?: 'upload' | 'paste' }) => {
      const origin = options?.origin ?? 'upload';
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
        if (options?.switchToWall) {
          setViewMode('wall');
        }
        setStatusNotice(null);
        URL.revokeObjectURL(url);
        showToast(origin === 'paste' ? 'Pasted artwork from clipboard' : 'Loaded new artwork', true);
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
    [viewMode, recordUndoSnapshot, showToast]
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
      if (anyModalOpen) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            loadImageFile(file, { switchToWall: true, origin: 'paste' });
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadImageFile, anyModalOpen]);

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
    if (
      (activeDragPanelId !== null || isKeyboardStaggering) &&
      lastProcessedPanelsRef.current &&
      lastProcessedPanelsRef.current.length === deferredPanels.length
    ) {
      return lastProcessedPanelsRef.current;
    }
    const isRelief3D = viewMode === '3d' && deferredFilament.orientation === 'face-up';
    const targetMaxPreviewDim = isRelief3D
      ? deferredPreviewQuality === 'ultra'
        ? 520
        : deferredPreviewQuality === 'sharp'
          ? 320
          : 180
      : deferredPreviewQuality === 'ultra'
        ? 1024
        : deferredPreviewQuality === 'sharp'
          ? 560
          : 260;
    const draftMaxPreviewDim = isRelief3D ? 140 : 180;

    const next = previewCacheRef.current!.getProcessedPanels(
      sourceCanvas,
      deferredPanels,
      deferredLayout,
      deferredFilament,
      deferredTone,
      {
        targetMaxPreviewDim,
        draftMaxPreviewDim,
        useDraftForMisses: isPreviewRefining,
        activeDragPanelId,
      }
    );
    lastProcessedPanelsRef.current = next;
    return next;
  }, [
    sourceCanvas,
    deferredPanels,
    deferredLayout,
    deferredFilament,
    deferredTone,
    viewMode,
    deferredPreviewQuality,
    isPreviewRefining,
    activeDragPanelId,
    isKeyboardStaggering,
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
    }
  };

  const handleLayoutChange = (patch: Partial<LayoutConfig>) => {
    recordUndoSnapshot();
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
    if (layout.mappingMode !== 'boxes') {
      setPendingBoxesPrompt(true);
    }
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
    if (layout.mappingMode !== 'boxes') {
      setPendingBoxesPrompt(true);
    }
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
    blankCanvasRef.current = null;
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
    setPendingBoxesPrompt(false);
    setViewMode('wall');
    showToast('Reset to sample artwork', true);
  };

  const handleStartFreshFromGuide = () => {
    recordUndoSnapshot();
    const blank = createBlankArtworkCanvas();
    blankCanvasRef.current = blank;
    setSourceCanvas(blank);
    setUsingSampleArt(false);
    setLayout((prev) => ({
      ...prev,
      mappingMode: 'wall',
      imageScale: 1.0,
      imagePanX: 0,
      imagePanY: 0,
    }));
    setPanels((prev) => prev.map((p) => ({ ...p, cropBox: null })));
    setPendingBoxesPrompt(false);
    setViewMode('wall');
    setGuideOpen(false);
    showToast('Workspace cleared — upload or paste (Ctrl+V) your artwork', true);
    fileInputRef.current?.click();
  };

  const handleStartWithPresetsFromGuide = () => {
    setFilament((prev) => ({
      ...prev,
      orientation: 'face-down',
      layerHeightMm: 0.08,
      initialLayerHeightMm: 0.08,
      variableLayerHeights: false,
      baseLayers: 6,
      whiteLayers: 10,
      whiteTDMm: 4.5,
      useGrayFilament: false,
      calibrationMode: 'td',
      profileName: 'Standard White PLA',
    }));
    if (blankCanvasRef.current && sourceCanvas === blankCanvasRef.current) {
      blankCanvasRef.current = null;
      setSourceCanvas(createSampleArtworkCanvas());
      setUsingSampleArt(true);
    }
    setViewMode('wall');
    setGuideOpen(false);
    showToast('Applied Standard White PLA preset — ready to frame & export', false);
  };

  const handleCancelExport = useCallback(() => {
    exportClientRef.current?.cancel();
    setIsExporting(false);
    setExportProgress(null);
    setStatusNotice(null);
  }, []);

  const runWorkerExport = useCallback(
    (
      kind: 'multi-plate-3mf' | 'all-zip' | 'selected-panel' | 'connector-coupon' | 'selected-svg',
      selectedPanelIndex?: number
    ) => {
      setIsExporting(true);
      setStatusNotice(null);
      void (async () => {
        try {
          if (!exportClientRef.current) {
            const { ExportWorkerClient } = await import('./lib/exportClient');
            exportClientRef.current = new ExportWorkerClient();
          }
          await exportClientRef.current.startExport({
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
              setStatusNotice({
                severity: 'success',
                message,
              });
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
              setStatusNotice({
                severity: 'error',
                message: `${prefix}: ${message}`,
                onRetry: () => runWorkerExport(kind, selectedPanelIndex),
              });
            },
          });
        } catch (err) {
          setIsExporting(false);
          setExportProgress(null);
          setStatusNotice({
            severity: 'error',
            message: `Export failed: ${getErrorMessage(err, 'Could not load export worker.')}`,
            onRetry: () => runWorkerExport(kind, selectedPanelIndex),
          });
        }
      })();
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
        onExportMultiPlate3mf={exportMultiPlate3mf}
        onExportSelectedPanel={exportSelectedPanel}
        onExportAllZip={exportAllZip}
        onExportSelectedSvg={exportSelectedSvg}
        onCancelExport={handleCancelExport}
        isExporting={isExporting}
        exportProgress={exportProgress}
        canUndo={history.past.length > 0}
        canRedo={history.future.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        saveStatus={saveStatus}
        saveError={saveError}
        showResetSample={saveStatus === 'restored' || !usingSampleArt}
        onResetToSample={handleResetToSample}
        onOpenAiPrompt={() => setAiPromptOpen(true)}
        onOpenGuide={() => setGuideOpen(true)}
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
          onUpdatePanelOffset={(id, yOffsetMm) => {
            if (activeDragPanelId === null) {
              setIsKeyboardStaggering(true);
              if (kbStaggerTimerRef.current !== null) {
                window.clearTimeout(kbStaggerTimerRef.current);
              }
              kbStaggerTimerRef.current = window.setTimeout(() => {
                kbStaggerTimerRef.current = null;
                setIsKeyboardStaggering(false);
              }, 220);
            }
            handleUpdatePanel(id, { yOffsetMm });
          }}
          onPanelDragChange={setActiveDragPanelId}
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
          onUploadClick={() => fileInputRef.current?.click()}
          onOpenAiPrompt={() => setAiPromptOpen(true)}
          onOpenGuide={() => setGuideOpen(true)}
          onImageFile={(file) => loadImageFile(file, { origin: 'upload' })}
          onConfigFile={(file) => void handleImportConfigFile(file)}
          onUnsupportedFile={handleUnsupportedFile}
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
          statusNotice={statusNotice}
          onDismissStatus={() => setStatusNotice(null)}
          exportProgress={exportProgress}
          onLayoutChange={handleLayoutChange}
          onPanelCountChange={handlePanelCountChange}
          onSelectPanel={setSelectedPanelId}
          onUpdatePanel={handleUpdatePanel}
          onApplyStaggerPreset={handleApplyStaggerPreset}
          onFilamentChange={(patch) => setFilament((prev) => ({ ...prev, ...patch }))}
          onToneChange={handleToneChange}
          onResetFraming={() =>
            handleLayoutChange({ imageScale: 1.0, imagePanX: 0, imagePanY: 0 })
          }
          onResetTone={handleResetTone}
          onOpenCalibration={() => setCalibrationOpen(true)}
          onOpenCropPanels={() => handleViewModeChange('crop')}
          onExportMultiPlate3mf={exportMultiPlate3mf}
          onExportSelectedPanel={exportSelectedPanel}
          onExportSelectedSvg={exportSelectedSvg}
          onExportAllZip={exportAllZip}
          onExportConnectorCoupon={exportConnectorCoupon}
          onCancelExport={handleCancelExport}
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

      {guideOpen && (
        <Suspense fallback={null}>
          <GuideModal
            onClose={() => setGuideOpen(false)}
            onOpenCalibration={() => {
              setGuideOpen(false);
              setCalibrationOpen(true);
            }}
            onStartFresh={handleStartFreshFromGuide}
            onStartWithPresets={handleStartWithPresetsFromGuide}
          />
        </Suspense>
      )}

      {aiPromptOpen && (
        <Suspense fallback={null}>
          <AiPromptModal
            panelCount={panels.length}
            onClose={() => setAiPromptOpen(false)}
          />
        </Suspense>
      )}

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
          <Suspense fallback={null}>
            <CalibrationModal
              filament={filament}
              onFilamentChange={(patch) => setFilament((prev) => ({ ...prev, ...patch }))}
              onClose={() => setCalibrationOpen(false)}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}

export default App;
