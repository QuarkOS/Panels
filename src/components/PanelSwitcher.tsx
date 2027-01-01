import type { PanelConfig } from '../types';

interface PanelSwitcherProps {
  panels: PanelConfig[];
  selectedPanelId: number;
  onSelectPanel: (id: number) => void;
  compact?: boolean;
  ariaLabel?: string;
}

export function PanelSwitcher({
  panels,
  selectedPanelId,
  onSelectPanel,
  compact = false,
  ariaLabel = 'Select panel',
}: PanelSwitcherProps) {
  return (
    <div
      className={`plates-panel-switcher ${compact ? 'compact' : ''}`}
      role="tablist"
      aria-label={ariaLabel}
    >
      {panels.map((p, i) => (
        <button
          key={p.id}
          type="button"
          role="tab"
          aria-selected={p.id === selectedPanelId}
          className={`seg-btn tabular ${p.id === selectedPanelId ? 'active' : ''}`}
          onClick={() => onSelectPanel(p.id)}
        >
          P{i + 1}
        </button>
      ))}
    </div>
  );
}
