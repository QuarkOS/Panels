import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyTextToClipboard, getAiPromptPresets } from '../aiPrompts';

describe('AI prompt presets', () => {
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
