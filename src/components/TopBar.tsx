import { Download, FolderOpen, Save, Upload } from 'lucide-react';

interface TopBarProps {
  onUploadClick: () => void;
  onSaveConfig: () => void;
  onImportConfigClick: () => void;
  onQuickExport: () => void;
  isExporting: boolean;
}

export function TopBar({
  onUploadClick,
  onSaveConfig,
  onImportConfigClick,
  onQuickExport,
  isExporting,
}: TopBarProps) {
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
