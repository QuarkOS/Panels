import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AI_COMPOSITION_OPTIONS,
  AI_CONTRAST_OPTIONS,
  AI_STYLE_OPTIONS,
  buildAiPrompt,
  copyTextToClipboard,
  DEFAULT_AI_PROMPT_OPTIONS,
  describeAiPromptPreview,
  getAiPromptPresets,
} from '../aiPrompts';

describe('AI prompt builder & presets', () => {
  it('builds dynamic prompts across composition, style, contrast, panelCount, and optional subject', () => {
    const prompt = buildAiPrompt({
      panelCount: 6,
      ...DEFAULT_AI_PROMPT_OPTIONS,
      subject: '  origami cranes over mist  ',
    });

    expect(prompt).toContain('origami cranes over mist');
    expect(prompt).toContain('6 vertical wall panels');
    expect(prompt).toContain('all 6 panels');
    expect(prompt).toContain('glowing white silk thread');
    expect(prompt).toContain('chiaroscuro');
    expect(prompt).toContain('mid-gray transitions');
    expect(prompt).toContain('no color');
    expect(prompt).toContain('no text or watermarks');

    const horizonPrompt = buildAiPrompt({
      panelCount: 1,
      composition: 'panoramic-horizon',
      style: 'woodcut',
      contrast: 'high-contrast-2tone',
      subject: '   ',
    });
    expect(horizonPrompt).toContain('a single vertical wall panel');
    expect(horizonPrompt).toContain('sweeping panoramic horizon');
    expect(horizonPrompt).toContain('woodcut engraving');
    expect(horizonPrompt).toContain('2-tone lighting');
    expect(horizonPrompt).not.toContain('depicting');

    const columnsPrompt = buildAiPrompt({
      panelCount: 4,
      composition: 'rhythmic-columns',
      style: 'brutalist',
      contrast: 'luminous-dark-key',
    });
    expect(columnsPrompt).toContain('4 balanced vertical focal points');
    expect(columnsPrompt).toContain('geometric brutalist');
    expect(columnsPrompt).toContain('low-key obsidian black');
  });

  it('produces distinct prompt output for every composition, style, and contrast option', () => {
    const seen = new Set<string>();
    for (const comp of AI_COMPOSITION_OPTIONS) {
      for (const style of AI_STYLE_OPTIONS) {
        for (const contrast of AI_CONTRAST_OPTIONS) {
          const text = buildAiPrompt({
            panelCount: 5,
            composition: comp.id,
            style: style.id,
            contrast: contrast.id,
          });
          seen.add(text);
        }
      }
    }
    expect(seen.size).toBe(
      AI_COMPOSITION_OPTIONS.length * AI_STYLE_OPTIONS.length * AI_CONTRAST_OPTIONS.length
    );
  });

  it('describes live monochrome SVG preview accurately for screen readers', () => {
    const desc6 = describeAiPromptPreview({
      panelCount: 6,
      composition: 'continuous-thread',
      style: 'botanical-ink',
      contrast: 'luminous-dark-key',
    });
    expect(desc6).toContain('6 vertical wall panels');
    expect(desc6).toContain('Continuous Cross-Panel Thread');
    expect(desc6).toContain('Botanical / Organic Ink');
    expect(desc6).toContain('Luminous Dark-Key');

    const desc1 = describeAiPromptPreview({
      panelCount: 1,
      composition: 'panoramic-horizon',
      style: 'architectural',
      contrast: 'high-contrast-2tone',
    });
    expect(desc1).toContain('1 vertical wall panel');
    expect(desc1).toContain('Minimalist Architectural');
  });

  it('returns Standard Panoramic Relief and Cross-Panel Continuous Flow presets with dynamic panelCount', () => {
    const presets6 = getAiPromptPresets(6);
    expect(presets6).toHaveLength(2);
    expect(presets6[0].title).toBe('Standard Panoramic Relief');
    expect(presets6[1].title).toBe('Cross-Panel Continuous Flow');

    expect(presets6[0].prompt).toContain('6 vertical wall panels');
    expect(presets6[0].prompt).toContain('2:1 panoramic');
    expect(presets6[0].prompt).toContain('monochrome grayscale');
    expect(presets6[0].prompt).toContain('no color');
    expect(presets6[0].prompt).toContain('no film grain');
    expect(presets6[0].prompt).toContain('no text or watermarks');

    expect(presets6[1].prompt).toContain('6 vertical wall panels');
    expect(presets6[1].prompt).toContain('all 6 panels');
    expect(presets6[1].prompt).toContain('physical wall gaps');
    expect(presets6[1].prompt).toContain('glowing white silk thread');

    const presets3 = getAiPromptPresets(3);
    expect(presets3[0].prompt).toContain('3 vertical wall panels');
    expect(presets3[1].prompt).toContain('all 3 panels');

    const presets1 = getAiPromptPresets(1);
    expect(presets1[0].prompt).toContain('single vertical wall panel');
    expect(presets1[1].prompt).toContain('full panel height and width');
  });

  describe('copyTextToClipboard', () => {
    const originalNavigator = globalThis.navigator;
    const originalDocument = globalThis.document;

    afterEach(() => {
      Object.defineProperty(globalThis, 'navigator', {
        value: originalNavigator,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'document', {
        value: originalDocument,
        configurable: true,
        writable: true,
      });
    });

    it('uses navigator.clipboard.writeText when available', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(globalThis, 'navigator', {
        value: { clipboard: { writeText } },
        configurable: true,
        writable: true,
      });

      const ok = await copyTextToClipboard('hello panel');
      expect(ok).toBe(true);
      expect(writeText).toHaveBeenCalledWith('hello panel');
    });

    it('falls back to document.execCommand("copy") when navigator.clipboard is unavailable', async () => {
      Object.defineProperty(globalThis, 'navigator', {
        value: {},
        configurable: true,
        writable: true,
      });

      const appended: unknown[] = [];
      const removed: unknown[] = [];
      const mockTextarea = {
        value: '',
        style: {} as Record<string, string>,
        setAttribute: vi.fn(),
        focus: vi.fn(),
        select: vi.fn(),
        setSelectionRange: vi.fn(),
      };
      const execCommand = vi.fn().mockReturnValue(true);

      Object.defineProperty(globalThis, 'document', {
        value: {
          body: {
            appendChild: (node: unknown) => appended.push(node),
            removeChild: (node: unknown) => removed.push(node),
          },
          createElement: () => mockTextarea,
          execCommand,
        },
        configurable: true,
        writable: true,
      });

      const ok = await copyTextToClipboard('fallback prompt');
      expect(ok).toBe(true);
      expect(mockTextarea.value).toBe('fallback prompt');
      expect(execCommand).toHaveBeenCalledWith('copy');
      expect(appended).toHaveLength(1);
      expect(removed).toHaveLength(1);
    });
  });
});
