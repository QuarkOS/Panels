import { Download, FolderOpen, Save, Upload, X } from 'lucide-react';
import type { ExportProgress } from '../types';

interface TopBarProps {
  onUploadClick: () => void;
  onSaveConfig: () => void;
  onImportConfigClick: () => void;
  onQuickExport: () => void;
  onCancelExport: () => void;
  isExporting: boolean;
  exportProgress: ExportProgress | null;
}

export function TopBar({
  onUploadClick,
  onSaveConfig,
  onImportConfigClick,
  onQuickExport,
  onCancelExport,
  isExporting,
  exportProgress,
}: TopBarProps) {
  const percent = Math.max(0, Math.min(100, Math.round(exportProgress?.percent ?? 0)));
  const stageText = exportProgress?.stage ?? 'Starting export...';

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
      </div>

      <div className="topbar-right">
        {isExporting ? (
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
        ) : null}

        {isExporting ? (
          <button
            type="button"
            className="btn btn-cancel"
            onClick={onCancelExport}
            title="Cancel active export"
          >
            <X size={14} />
            <span>Cancel</span>
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            onClick={onQuickExport}
          >
            <Download size={14} />
            <span>Export .3MF</span>
          </button>
        )}
      </div>
    </header>
  );
}
