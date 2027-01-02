type AiPromptPresetId = 'standard-panoramic' | 'cross-panel-flow';

export interface AiPromptPreset {
  id: AiPromptPresetId;
  title: string;
  subtitle: string;
  prompt: string;
}

export type AiPromptCompositionId =
  | 'continuous-thread'
  | 'panoramic-horizon'
  | 'rhythmic-columns';

export type AiPromptStyleId =
  | 'chiaroscuro'
  | 'architectural'
  | 'botanical-ink'
  | 'brutalist'
  | 'woodcut';

export type AiPromptContrastId =
  | 'high-contrast-2tone'
  | 'sculpted-midgray'
  | 'luminous-dark-key';

export interface AiPromptOption<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly shortDesc: string;
}

export const AI_COMPOSITION_OPTIONS: readonly AiPromptOption<AiPromptCompositionId>[] = [
  {
    id: 'continuous-thread',
    label: 'Continuous Cross-Panel Thread',
    shortDesc: 'Luminous connecting ribbon weaving across every panel & wall gap',
  },
  {
    id: 'panoramic-horizon',
    label: 'Sweeping Panoramic Horizon',
    shortDesc: 'Unified landscape or wave flowing smoothly across all panels',
  },
  {
    id: 'rhythmic-columns',
    label: 'Rhythmic Column Focal Points',
    shortDesc: 'Balanced vertical focal anchors tailored for each panel column',
  },
];

export const AI_STYLE_OPTIONS: readonly AiPromptOption<AiPromptStyleId>[] = [
  {
    id: 'chiaroscuro',
    label: 'Chiaroscuro / Rim Light',
    shortDesc: 'Dramatic sculpted shadows and glowing edge highlights',
  },
  {
    id: 'architectural',
    label: 'Minimalist Architectural',
    shortDesc: 'Clean geometric planes, crisp light shafts, and quiet negative space',
  },
  {
    id: 'botanical-ink',
    label: 'Botanical / Organic Ink',
    shortDesc: 'Fluid sumi-ink brushwork, tapering stems, and organic forms',
  },
  {
    id: 'brutalist',
    label: 'Geometric / Brutalist',
    shortDesc: 'Bold monolithic volumes, sharp diagonals, and stark angular facets',
  },
  {
    id: 'woodcut',
    label: 'Woodcut / Engraving',
    shortDesc: 'Carved linocut contour lines and crisp graphic relief hatching',
  },
];

export const AI_CONTRAST_OPTIONS: readonly AiPromptOption<AiPromptContrastId>[] = [
  {
    id: 'high-contrast-2tone',
    label: 'High-Contrast 2-Tone',
    shortDesc: 'Bold pure black & crisp white separation for 2-filament prints',
  },
  {
    id: 'sculpted-midgray',
    label: 'Sculpted Mid-Gray Depth',
    shortDesc: 'Rich 3-filament tonal transitions across black, mid-gray, and white',
  },
  {
    id: 'luminous-dark-key',
    label: 'Luminous Dark-Key',
    shortDesc: 'Deep obsidian black canvas with radiant bright white highlights',
  },
];

export interface AiPromptBuilderOptions {
  panelCount: number;
  composition: AiPromptCompositionId;
  style: AiPromptStyleId;
  contrast: AiPromptContrastId;
  subject?: string;
}

export const DEFAULT_AI_PROMPT_OPTIONS: Omit<AiPromptBuilderOptions, 'panelCount'> = {
  composition: 'continuous-thread',
  style: 'chiaroscuro',
  contrast: 'sculpted-midgray',
  subject: '',
};

function clampPanelCount(panelCount: number): number {
  return Math.max(1, Math.min(12, Math.round(panelCount)));
}

function getCompositionSentence(composition: AiPromptCompositionId, count: number): string {
  const spanPhrase =
    count === 1
      ? 'the full panel height and width'
      : `all ${count} panels and the physical wall gaps between them`;

  switch (composition) {
    case 'continuous-thread':
      return `Weave a continuous glowing white silk thread / luminous ribbon of light horizontally across ${spanPhrase} so the eye flows seamlessly from left to right across the entire composition.`;
    case 'panoramic-horizon':
      return `Build a sweeping panoramic horizon with a unified flowing silhouette spanning gracefully across ${spanPhrase}, keeping the visual rhythm unbroken from left edge to right edge.`;
    case 'rhythmic-columns':
      return count === 1
        ? 'Center a tall, balanced vertical focal composition that fills the panel cleanly with strong visual hierarchy from top to bottom.'
        : `Arrange ${count} balanced vertical focal points—one anchored inside each panel column—connected by subtle shared lighting and negative space so every panel stands strong individually while reading as a cohesive series.`;
    default: {
      const _exhaustive: never = composition;
      return _exhaustive;
    }
  }
}

function getStyleSentence(style: AiPromptStyleId): string {
  switch (style) {
    case 'chiaroscuro':
      return 'Render in dramatic chiaroscuro with sculpted rim lighting, velvety deep shadows, and crisp edge highlights that read clearly from across a room.';
    case 'architectural':
      return 'Render in a minimalist architectural aesthetic with clean planar surfaces, serene negative space, sharp shafts of directional light, and crisp structural silhouettes.';
    case 'botanical-ink':
      return 'Render in an expressive botanical ink-wash style with fluid organic curves, delicate tapering silhouettes, and clean tonal brushwork.';
    case 'brutalist':
      return 'Render in a bold geometric brutalist style with monumental faceted volumes, stark diagonal light planes, and crisp architectural precision.';
    case 'woodcut':
      return 'Render in a fine woodcut engraving style with decisive carved contours, bold graphic shapes, and clean relief line work.';
    default: {
      const _exhaustive: never = style;
      return _exhaustive;
    }
  }
}

function getContrastSentence(contrast: AiPromptContrastId): string {
  switch (contrast) {
    case 'high-contrast-2tone':
      return 'Use bold high-contrast 2-tone lighting with pure solid blacks and bright crisp whites and clean graphic boundaries ideal for 2-filament printing.';
    case 'sculpted-midgray':
      return 'Use balanced sculpted tonal depth with pure deep blacks, distinct smooth mid-gray transitions, and bright white highlights so tonal regions separate cleanly into 3-filament layers.';
    case 'luminous-dark-key':
      return 'Use a moody low-key obsidian black background (70%+ deep black) punctuated by radiant, glowing pure-white highlights and subtle sculpted shadow falloff.';
    default: {
      const _exhaustive: never = contrast;
      return _exhaustive;
    }
  }
}

export function buildAiPrompt(options: AiPromptBuilderOptions): string {
  const count = clampPanelCount(options.panelCount);
  const layoutPhrase =
    count === 1 ? 'a single vertical wall panel' : `${count} vertical wall panels`;
  const trimmedSubject = (options.subject ?? '').trim();

  const opening = trimmedSubject
    ? `Create a wide 2:1 panoramic monochrome grayscale artwork depicting ${trimmedSubject}, composed specifically for ${layoutPhrase}.`
    : `Create a wide 2:1 panoramic monochrome grayscale artwork composed specifically for ${layoutPhrase}.`;

  return [
    opening,
    getCompositionSentence(options.composition, count),
    getStyleSentence(options.style),
    getContrastSentence(options.contrast),
    'Strictly pure black-and-white grayscale: no color, no sepia, no film grain, no noise, no halftone dots, no frames or borders, and no text or watermarks.',
  ].join(' ');
}

export function describeAiPromptPreview(options: AiPromptBuilderOptions): string {
  const count = clampPanelCount(options.panelCount);
  const composition =
    AI_COMPOSITION_OPTIONS.find((item) => item.id === options.composition)?.label ??
    options.composition;
  const style =
    AI_STYLE_OPTIONS.find((item) => item.id === options.style)?.label ?? options.style;
  const contrast =
    AI_CONTRAST_OPTIONS.find((item) => item.id === options.contrast)?.label ?? options.contrast;
  const panelText = count === 1 ? '1 vertical wall panel' : `${count} vertical wall panels`;
  return `Live monochrome preview of ${panelText} using ${composition}, ${style} style, and ${contrast} tonal balance.`;
}

export function getAiPromptPresets(panelCount: number): AiPromptPreset[] {
  const count = clampPanelCount(panelCount);
  const layoutPhrase =
    count === 1 ? 'a single vertical wall panel' : `${count} vertical wall panels`;
  const spanPhrase =
    count === 1
      ? 'the full panel height and width'
      : `all ${count} panels and the physical wall gaps between them`;

  return [
    {
      id: 'standard-panoramic',
      title: 'Standard Panoramic Relief',
      subtitle: 'Crisp high-contrast 2:1 monochrome composition tuned for layered filament depth.',
      prompt: [
        `Create a wide 2:1 panoramic monochrome grayscale artwork composed for ${layoutPhrase}.`,
        'Use bold high-contrast lighting with pure deep blacks, clean distinct midtones, and bright crisp white highlights so tonal regions separate clearly into 3D-printed filament layers.',
        'Keep forms sculptural, sharp, and readable from across a room with smooth gradients and clean silhouettes.',
        'Strictly pure black-and-white grayscale: no color, no sepia, no film grain, no noise, no halftone dots, no frames or borders, and no text or watermarks.',
      ].join(' '),
    },
    {
      id: 'cross-panel-flow',
      title: 'Cross-Panel Continuous Flow',
      subtitle: `Weaves a luminous connecting thread seamlessly across ${count === 1 ? 'the panel' : `all ${count} panels`} and wall gaps.`,
      prompt: [
        `Create a wide 2:1 panoramic high-contrast monochrome grayscale artwork designed specifically to be split across ${layoutPhrase}.`,
        `Weave a continuous glowing white silk thread / luminous ribbon of light horizontally across ${spanPhrase} so the eye flows seamlessly from left to right across the entire composition.`,
        'Anchor dramatic sculptural focal elements along the path with deep black shadows, distinct mid-gray transitions, and crisp bright highlights so every panel stands strong on its own while uniting as one continuous wall piece.',
        'Strictly pure black-and-white grayscale: no color, no film grain, no noise, no borders, and no text or watermarks.',
      ].join(' '),
    },
  ];
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);

  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}
