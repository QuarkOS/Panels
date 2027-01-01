import type { ConnectorStyle } from '../types';

export interface ConnectorCopy {
  style: ConnectorStyle;
  optionLabel: string;
  singularLabel: string;
  pluralUnitLabel: string;
  shortUnitLabel: string;
  summarySingularLabel: string;
  summaryPluralLabel: string;
  seamTooltipLabel: string;
  plateCaptionLabel: string;
  svgSummarySingular: string;
  svgSummaryPlural: string;
}

export const CONNECTOR_COPY: Record<ConnectorStyle, ConnectorCopy> = {
  'tab-hook': {
    style: 'tab-hook',
    optionLabel: 'Hooked split tab',
    singularLabel: 'hooked split tab',
    pluralUnitLabel: 'tabs + wedges',
    shortUnitLabel: 'tabs',
    summarySingularLabel: 'hooked split tab (+ wedge)',
    summaryPluralLabel: 'hooked split tabs (+ wedges)',
    seamTooltipLabel: 'hooked split tab',
    plateCaptionLabel: 'Connector tabs',
    svgSummarySingular: 'hooked split tab and locking wedge',
    svgSummaryPlural: 'hooked split tabs and locking wedges',
  },
  'tab-dovetail': {
    style: 'tab-dovetail',
    optionLabel: 'Rigid dovetail tab',
    singularLabel: 'rigid dovetail tab',
    pluralUnitLabel: 'dovetail tabs',
    shortUnitLabel: 'tabs',
    summarySingularLabel: 'rigid dovetail tab',
    summaryPluralLabel: 'rigid dovetail tabs',
    seamTooltipLabel: 'rigid dovetail tab',
    plateCaptionLabel: 'Connector tabs',
    svgSummarySingular: 'rigid dovetail tab',
    svgSummaryPlural: 'rigid dovetail tabs',
  },
  'back-keys': {
    style: 'back-keys',
    optionLabel: 'Bowtie back keys',
    singularLabel: 'bowtie back key',
    pluralUnitLabel: 'bowtie keys',
    shortUnitLabel: 'keys',
    summarySingularLabel: 'bowtie back key',
    summaryPluralLabel: 'bowtie back keys',
    seamTooltipLabel: 'bowtie back key',
    plateCaptionLabel: 'Connector keys',
    svgSummarySingular: 'bowtie connector key',
    svgSummaryPlural: 'bowtie connector keys',
  },
  none: {
    style: 'none',
    optionLabel: 'None',
    singularLabel: 'no connector',
    pluralUnitLabel: 'connectors',
    shortUnitLabel: 'connectors',
    summarySingularLabel: 'connector',
    summaryPluralLabel: 'connectors',
    seamTooltipLabel: 'no connector',
    plateCaptionLabel: 'Connectors',
    svgSummarySingular: 'connector',
    svgSummaryPlural: 'connectors',
  },
};

export const CONNECTOR_STYLE_ORDER: ConnectorStyle[] = [
  'tab-hook',
  'tab-dovetail',
  'back-keys',
  'none',
];

export function getConnectorCopy(style: ConnectorStyle): ConnectorCopy {
  return CONNECTOR_COPY[style] ?? CONNECTOR_COPY['tab-hook'];
}

export function getSeamTooltip(
  style: ConnectorStyle,
  direction: 'horizontal' | 'vertical'
): string {
  const prefix = direction === 'horizontal' ? 'Horizontal' : 'Vertical';
  const copy = getConnectorCopy(style);
  return `${prefix} segment seam (${copy.seamTooltipLabel})`;
}

export function formatConnectorCount(style: ConnectorStyle, count: number): string {
  const copy = getConnectorCopy(style);
  if (count === 1) {
    if (style === 'tab-hook') return '1 tab + wedge';
    if (style === 'tab-dovetail') return '1 dovetail tab';
    if (style === 'back-keys') return '1 bowtie key';
    return '1 connector';
  }
  return `${count} ${copy.pluralUnitLabel}`;
}

export function formatConnectorSummary(style: ConnectorStyle, count: number): string {
  const copy = getConnectorCopy(style);
  return `${count} ${count === 1 ? copy.summarySingularLabel : copy.summaryPluralLabel}`;
}

export function getConnectorSvgAriaLabel(style: ConnectorStyle, count: number): string {
  if (style === 'none' || count <= 0) {
    return 'No connectors';
  }
  const copy = getConnectorCopy(style);
  return `${count} ${count === 1 ? copy.svgSummarySingular : copy.svgSummaryPlural}`;
}
