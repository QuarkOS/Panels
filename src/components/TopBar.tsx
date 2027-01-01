import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Download, FolderOpen, Save, Upload } from 'lucide-react';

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
  isExporting: boolean;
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
  isExporting,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const runExport = (fn: () => void) => {
    setMenuOpen(false);
    fn();
  };

  const isMultiPanel = panelCount > 1;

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

      <div className="topbar-right" ref={menuWrapRef}>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setMenuOpen((v) => !v)}
          disabled={isExporting}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <Download size={14} />
          <span>
            {isExporting
              ? 'Building...'
              : isMultiPanel
                ? `Export (${panelCount} panels)`
                : 'Export .3MF'}
          </span>
          <ChevronDown size={14} />
        </button>

        {menuOpen && (
          <div className="export-popover" role="menu" aria-label="Export formats">
            <button
              type="button"
              role="menuitem"
              className="export-option"
              onClick={() => runExport(onExportMultiPlate3mf)}
              disabled={isExporting}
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
              disabled={isExporting}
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
              disabled={isExporting}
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
              disabled={isExporting}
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
      </div>
    </header>
  );
}
