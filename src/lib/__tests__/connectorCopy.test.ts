import { describe, expect, it } from 'vitest';
import type { ConnectorStyle } from '../../types';
import {
  CONNECTOR_COPY,
  CONNECTOR_STYLE_ORDER,
  formatConnectorCount,
  formatConnectorSummary,
  getConnectorCopy,
  getConnectorSvgAriaLabel,
  getSeamTooltip,
} from '../connectorCopy';

describe('connectorCopy', () => {
  it('provides complete copy entries for every ConnectorStyle without raw underscore names', () => {
    const styles: ConnectorStyle[] = ['tab-hook', 'tab-dovetail', 'back-keys', 'none'];
    expect(CONNECTOR_STYLE_ORDER).toEqual(styles);

    for (const style of styles) {
      const copy = getConnectorCopy(style);
      expect(copy).toBe(CONNECTOR_COPY[style]);
      expect(copy.optionLabel.length).toBeGreaterThan(0);
      expect(copy.singularLabel.length).toBeGreaterThan(0);
      expect(copy.pluralUnitLabel.length).toBeGreaterThan(0);
      expect(copy.plateCaptionLabel).not.toContain('_');
      expect(copy.seamTooltipLabel.length).toBeGreaterThan(0);
    }
  });

  it('builds seam tooltips matching the active ConnectorStyle', () => {
    expect(getSeamTooltip('tab-hook', 'horizontal')).toBe(
      'Horizontal segment seam (hooked split tab)'
    );
    expect(getSeamTooltip('tab-hook', 'vertical')).toBe(
      'Vertical segment seam (hooked split tab)'
    );
    expect(getSeamTooltip('tab-dovetail', 'horizontal')).toBe(
      'Horizontal segment seam (rigid dovetail tab)'
    );
    expect(getSeamTooltip('back-keys', 'vertical')).toBe(
      'Vertical segment seam (bowtie back key)'
    );
    expect(getSeamTooltip('none', 'horizontal')).toBe(
      'Horizontal segment seam (no connector)'
    );
  });

  it('formats singular and plural connector counts and summaries per style', () => {
    expect(formatConnectorCount('tab-hook', 1)).toBe('1 tab + wedge');
    expect(formatConnectorCount('tab-hook', 6)).toBe('6 tabs + wedges');
    expect(formatConnectorCount('tab-dovetail', 1)).toBe('1 dovetail tab');
    expect(formatConnectorCount('tab-dovetail', 4)).toBe('4 dovetail tabs');
    expect(formatConnectorCount('back-keys', 1)).toBe('1 bowtie key');
    expect(formatConnectorCount('back-keys', 8)).toBe('8 bowtie keys');

    expect(formatConnectorSummary('tab-hook', 1)).toBe('1 hooked split tab (+ wedge)');
    expect(formatConnectorSummary('tab-hook', 6)).toBe('6 hooked split tabs (+ wedges)');
    expect(formatConnectorSummary('tab-dovetail', 4)).toBe('4 rigid dovetail tabs');
    expect(formatConnectorSummary('back-keys', 8)).toBe('8 bowtie back keys');
  });

  it('builds readable plate caption labels and accessible SVG aria-labels', () => {
    expect(getConnectorCopy('tab-hook').plateCaptionLabel).toBe('Connector tabs');
    expect(getConnectorCopy('tab-dovetail').plateCaptionLabel).toBe('Connector tabs');
    expect(getConnectorCopy('back-keys').plateCaptionLabel).toBe('Connector keys');

    expect(getConnectorSvgAriaLabel('tab-hook', 1)).toBe(
      '1 hooked split tab and locking wedge'
    );
    expect(getConnectorSvgAriaLabel('tab-hook', 6)).toBe(
      '6 hooked split tabs and locking wedges'
    );
    expect(getConnectorSvgAriaLabel('tab-dovetail', 4)).toBe('4 rigid dovetail tabs');
    expect(getConnectorSvgAriaLabel('back-keys', 4)).toBe('4 bowtie connector keys');
    expect(getConnectorSvgAriaLabel('none', 0)).toBe('No connectors');
  });
});
