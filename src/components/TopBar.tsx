import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Download,
  FolderOpen,
  HelpCircle,
  Loader2,
  Redo2,
  RotateCcw,
  Save,
  Sparkles,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type { ExportProgress } from '../types';
import { handleMenuKeyDown } from './tablistKeyboard';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'restored' | 'unavailable';

interface TopBarProps {
  onUploadClick: () => void;
  onSaveConfig: () => void;
  onImportConfigClick: () => void;
  panelCount: number;
  selectedPanelNumber: number;
  firstPlates: number;
  onExportMultiPlate3mf: () => void;
  onExportSelectedPanel: () => void;
  onExportAllZip: () => void;
  onExportSelectedSvg: () => void;
  onCancelExport: () => void;
  isExporting: boolean;
  exportProgress: ExportProgress | null;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  saveStatus: SaveStatus;
  saveError?: string | null;
  showResetSample: boolean;
  onResetToSample: () => void;
  onOpenAiPrompt?: () => void;
  onOpenGuide?: () => void;
}

export function TopBar({
  onUploadClick,
  onSaveConfig,
  onImportConfigClick,
  panelCount,
  selectedPanelNumber,
  firstPlates,
  onExportMultiPlate3mf,
  onExportSelectedPanel,
  onExportAllZip,
  onExportSelectedSvg,
  onCancelExport,
  isExporting,
  exportProgress,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  saveStatus,
  saveError,
  showResetSample,
  onResetToSample,
  onOpenAiPrompt,
  onOpenGuide,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const projectMenuWrapRef = useRef<HTMLDivElement>(null);
  const projectTriggerRef = useRef<HTMLButtonElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const exportTriggerRef = useRef<HTMLButtonElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  const closeMenu = (restoreFocus = false) => {
    setMenuOpen(false);
    if (restoreFocus) {
      exportTriggerRef.current?.focus();
    }
  };

  const closeProjectMenu = (restoreFocus = false) => {
    setProjectMenuOpen(false);
    if (restoreFocus) {
      projectTriggerRef.current?.focus();
    }
  };

  useEffect(() => {
    if (!menuOpen && !projectMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuOpen && menuWrapRef.current && !menuWrapRef.current.contains(target)) {
        setMenuOpen(false);
      }
      if (projectMenuOpen && projectMenuWrapRef.current && !projectMenuWrapRef.current.contains(target)) {
        setProjectMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (menuOpen) closeMenu(true);
        if (projectMenuOpen) closeProjectMenu(true);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen, projectMenuOpen]);

  const openMenuAndFocusFirst = () => {
    setProjectMenuOpen(false);
    const existingFirst = exportMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    if (menuOpen && existingFirst) {
      existingFirst.focus();
      return;
    }
    setMenuOpen(true);
    requestAnimationFrame(() => {
      const firstItem = exportMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
      firstItem?.focus();
    });
  };

  const openProjectMenuAndFocusFirst = () => {
    setMenuOpen(false);
    const existingFirst = projectMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    if (projectMenuOpen && existingFirst) {
      existingFirst.focus();
      return;
    }
    setProjectMenuOpen(true);
    requestAnimationFrame(() => {
      const firstItem = projectMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
      firstItem?.focus();
    });
  };

  const runExport = (fn: () => void) => {
    setMenuOpen(false);
    fn();
  };

  const runProjectAction = (fn: () => void) => {
    setProjectMenuOpen(false);
    fn();
  };

  const isMultiPanel = panelCount > 1;
  const percent = Math.max(0, Math.min(100, Math.round(exportProgress?.percent ?? 0)));
  const stageText = exportProgress?.stage ?? 'Starting export...';
  const statusLabel =
    saveStatus === 'saving'
      ? 'Saving...'
      : saveStatus === 'saved'
        ? 'Saved locally'
        : saveStatus === 'restored'
          ? 'Restored draft'
          : saveStatus === 'unavailable'
            ? 'Storage unavailable'
            : null;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <h1 className="brand-mark">
          <span className="brand-icon" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </span>
          <span>Panel</span>
        </h1>
        <button
          type="button"
          className="btn"
          onClick={onUploadClick}
          title="Upload an image or press Ctrl+V anywhere to paste"
        >
          <Upload size={14} aria-hidden="true" />
          <span>Load image</span>
        </button>
        <div className="topbar-menu-wrap" ref={projectMenuWrapRef}>
          <button
            ref={projectTriggerRef}
            type="button"
            className="btn"
            onClick={() => {
              setMenuOpen(false);
              setProjectMenuOpen((v) => !v);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                openProjectMenuAndFocusFirst();
              } else if (e.key === 'Escape' && projectMenuOpen) {
                e.preventDefault();
                closeProjectMenu(true);
              }
            }}
            aria-haspopup="menu"
            aria-expanded={projectMenuOpen}
            title="Save or import project configuration"
          >
            <FolderOpen size={14} aria-hidden="true" />
            <span>Project</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>

          {projectMenuOpen && (
            <div
              ref={projectMenuRef}
              className="project-popover"
              role="menu"
              aria-label="Project options"
              onKeyDown={(e) => handleMenuKeyDown(e, () => closeProjectMenu(true))}
            >
              <button
                type="button"
                role="menuitem"
                className="project-menu-item"
                onClick={() => runProjectAction(onSaveConfig)}
              >
                <Save size={14} aria-hidden="true" />
                <span>Save config (.json)</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="project-menu-item"
                onClick={() => runProjectAction(onImportConfigClick)}
              >
                <FolderOpen size={14} aria-hidden="true" />
                <span>Import config (.json)</span>
              </button>
              {onOpenAiPrompt && (
                <>
                  <div className="project-menu-divider" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="project-menu-item"
                    onClick={() => runProjectAction(onOpenAiPrompt)}
                  >
                    <Sparkles size={14} aria-hidden="true" />
                    <span>AI Art Prompts</span>
                  </button>
                </>
              )}
              {showResetSample && (
                <>
                  <div className="project-menu-divider" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="project-menu-item"
                    onClick={() => runProjectAction(onResetToSample)}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>Reset to sample</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <span className="topbar-divider" aria-hidden="true" />
        <div className="topbar-history" role="group" aria-label="History">
          <button
            type="button"
            className="btn btn-icon"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
          >
            <Redo2 size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="topbar-right" ref={menuWrapRef}>
        {statusLabel && !isExporting && (
          <div
            className={`save-status ${saveStatus}`}
            role="status"
            aria-live="polite"
            title={
              saveStatus === 'unavailable'
                ? saveError || 'Local IndexedDB storage is unavailable. Changes will not persist across reload.'
                : saveStatus === 'restored'
                  ? 'Your previous draft was restored automatically from local browser storage.'
                  : undefined
            }
          >
            {saveStatus === 'saving' && <Loader2 size={12} className="spin" />}
            {(saveStatus === 'saved' || saveStatus === 'restored') && <Check size={12} />}
            {saveStatus === 'unavailable' && <AlertTriangle size={12} />}
            <span>{statusLabel}</span>
          </div>
        )}
        {isExporting ? (
          <>
            <div className="export-progress-inline" role="status" aria-live="polite">
              <div className="export-progress-inline-meta">
                <span className="export-progress-stage" title={stageText}>
                  {stageText}
                </span>
                <span className="export-progress-pct tabular">{percent}%</span>
              </div>
              <div
                className="export-progress-track"
                role="progressbar"
                aria-valuenow={percent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={stageText}
              >
                <div className="export-progress-fill" style={{ width: `${percent}%` }} />
              </div>
            </div>
            <button
              type="button"
              className="btn btn-cancel"
              onClick={onCancelExport}
              title="Cancel active export"
            >
              <X size={14} />
              <span>Cancel</span>
            </button>
          </>
        ) : (
          <>
            {onOpenGuide && (
              <button
                type="button"
                className="btn"
                onClick={onOpenGuide}
                title="Open Panel workflow & calibration guide"
              >
                <HelpCircle size={14} aria-hidden="true" />
                <span>Guide</span>
              </button>
            )}
            <button
              ref={exportTriggerRef}
              type="button"
              className="btn btn-export-trigger"
              onClick={() => setMenuOpen((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  openMenuAndFocusFirst();
                } else if (e.key === 'Escape' && menuOpen) {
                  e.preventDefault();
                  closeMenu(true);
                }
              }}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <Download size={14} aria-hidden="true" />
              <span>{isMultiPanel ? `Export (${panelCount} panels)` : 'Export .3MF'}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </button>

            {menuOpen && (
              <div
                ref={exportMenuRef}
                className="export-popover"
                role="menu"
                aria-label="Export formats"
                onKeyDown={(e) => handleMenuKeyDown(e, () => closeMenu(true))}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="export-option"
                  onClick={() => runExport(onExportMultiPlate3mf)}
                >
                  <div className="export-option-head">
                    <span className="export-option-title">
                      {isMultiPanel
                        ? `All ${panelCount} panels — Multi-plate .3MF bundle (.zip)`
                        : `Multi-plate .3MF (${firstPlates} plates)`}
                    </span>
                    <span className="export-option-badge">
                      {isMultiPanel ? '.zip' : '.3mf'}
                    </span>
                  </div>
                  <p className="export-option-desc">
                    {isMultiPanel
                      ? 'Per-panel multi-plate .3MF projects bundled in a .zip — open each panel directly in Bambu Studio or OrcaSlicer.'
                      : 'Single multi-plate .3MF project with all panel segments and connectors pre-arranged.'}
                  </p>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="export-option"
                  onClick={() => runExport(onExportSelectedPanel)}
                >
                  <div className="export-option-head">
                    <span className="export-option-title">
                      Panel P{selectedPanelNumber} — Multi-plate .3MF
                    </span>
                    <span className="export-option-badge">.3mf</span>
                  </div>
                  <p className="export-option-desc">
                    Multi-plate .3MF project for the currently selected panel only.
                  </p>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="export-option"
                  onClick={() => runExport(onExportAllZip)}
                >
                  <div className="export-option-head">
                    <span className="export-option-title">Flat segment archive (.zip)</span>
                    <span className="export-option-badge">.zip</span>
                  </div>
                  <p className="export-option-desc">
                    Unbundled individual segment .3MF files in one .zip for manual slicer plate layout.
                  </p>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="export-option"
                  onClick={() => runExport(onExportSelectedSvg)}
                >
                  <div className="export-option-head">
                    <span className="export-option-title">
                      Panel P{selectedPanelNumber} — Layered vectors (.svg)
                    </span>
                    <span className="export-option-badge">.svg</span>
                  </div>
                  <p className="export-option-desc">
                    Smoothed 2D vector contours for the selected panel.
                  </p>
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </header>
  );
}
