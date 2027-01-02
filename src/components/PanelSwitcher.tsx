import type { PanelConfig } from '../types';
import { handleTabListKeyDown } from './tablistKeyboard';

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
  const panelIds = panels.map((p) => p.id);
  const activeId = panelIds.includes(selectedPanelId) ? selectedPanelId : panelIds[0];

  return (
    <div
      className={`plates-panel-switcher ${compact ? 'compact' : ''}`}
      role="tablist"
      aria-label={ariaLabel}
    >
      {panels.map((p, i) => {
        const isSelected = p.id === activeId;
        return (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={isSelected}
            tabIndex={isSelected ? 0 : -1}
            className={`seg-btn tabular ${isSelected ? 'active' : ''}`}
            onClick={() => onSelectPanel(p.id)}
            onKeyDown={(e) => handleTabListKeyDown(e, panelIds, i, onSelectPanel)}
          >
            P{i + 1}
          </button>
        );
      })}
    </div>
  );
}
