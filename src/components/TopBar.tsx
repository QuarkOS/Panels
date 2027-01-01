import { AlertTriangle, Check, Download, FolderOpen, Loader2, Redo2, RotateCcw, Save, Undo2, Upload } from 'lucide-react';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'restored' | 'unavailable';

interface TopBarProps {
  onUploadClick: () => void;
  onSaveConfig: () => void;
  onImportConfigClick: () => void;
  onQuickExport: () => void;
  isExporting: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  saveStatus: SaveStatus;
  saveError?: string | null;
  showResetSample: boolean;
  onResetToSample: () => void;
}

export function TopBar({
  onUploadClick,
  onSaveConfig,
  onImportConfigClick,
  onQuickExport,
  isExporting,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  saveStatus,
  saveError,
  showResetSample,
  onResetToSample,
}: TopBarProps) {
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
        <div className="brand-mark">
          <span className="brand-icon" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </span>
          <span>PanelForge</span>
        </div>
        <button
          type="button"
          className="btn"
          onClick={onUploadClick}
          title="Upload an image or press Ctrl+V anywhere to paste"
        >
          <Upload size={14} />
          <span>Load image</span>
        </button>
        <button
          type="button"
          className="btn"
          onClick={onSaveConfig}
          title="Save image, custom character boxes, and all settings as a .json config"
        >
          <Save size={14} />
          <span>Save config</span>
        </button>
        <button
          type="button"
          className="btn"
          onClick={onImportConfigClick}
          title="Import a previously saved .json config file"
        >
          <FolderOpen size={14} />
          <span>Import config</span>
        </button>
        <div className="topbar-history" role="group" aria-label="History">
          <button
            type="button"
            className="btn btn-icon"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
          >
            <Redo2 size={14} />
          </button>
        </div>
      </div>

      <div className="topbar-right">
        {statusLabel && (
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
            {showResetSample && (
              <button
                type="button"
                className="save-status-reset"
                onClick={onResetToSample}
                title="Reset workspace back to default sample artwork"
              >
                <RotateCcw size={11} />
                <span>Reset to sample</span>
              </button>
            )}
          </div>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={onQuickExport}
          disabled={isExporting}
        >
          <Download size={14} />
          <span>{isExporting ? 'Building...' : 'Export .3MF'}</span>
        </button>
      </div>
    </header>
  );
}
