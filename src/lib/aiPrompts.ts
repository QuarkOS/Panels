export type AiPromptPresetId = 'standard-panoramic' | 'cross-panel-flow';

export interface AiPromptPreset {
  id: AiPromptPresetId;
  title: string;
  subtitle: string;
  prompt: string;
}

export function getAiPromptPresets(panelCount: number): AiPromptPreset[] {
  const count = Math.max(1, Math.min(12, Math.round(panelCount)));
  const layoutPhrase = count === 1 ? 'a single vertical wall panel' : `${count} vertical wall panels`;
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
