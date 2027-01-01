import { describe, expect, it } from 'vitest';
import {
  clampPanelOffsetMm,
  MAX_CROP_HEIGHT,
  MAX_PANEL_OFFSET_MM,
  MIN_CROP_HEIGHT,
  MIN_PANEL_OFFSET_MM,
  moveCropBox,
  resizeCropBoxAspectLocked,
  stepPanelOffsetMm,
} from '../canvasKeyboard';

describe('canvasKeyboard helpers', () => {
  describe('panel stagger offset stepping', () => {
    it('steps by 5 mm by default and 1 mm with fine=true', () => {
      expect(stepPanelOffsetMm(0, 1, false)).toBe(5);
      expect(stepPanelOffsetMm(0, -1, false)).toBe(-5);
      expect(stepPanelOffsetMm(10, 1, true)).toBe(11);
      expect(stepPanelOffsetMm(10, -1, true)).toBe(9);
    });

    it('snaps to the step grid matching pointer drag rules', () => {
      expect(stepPanelOffsetMm(12, 1, false)).toBe(15);
      expect(stepPanelOffsetMm(12, -1, false)).toBe(5);
    });

    it('clamps to [-200, 200] mm', () => {
      expect(clampPanelOffsetMm(250)).toBe(MAX_PANEL_OFFSET_MM);
      expect(clampPanelOffsetMm(-250)).toBe(MIN_PANEL_OFFSET_MM);
      expect(stepPanelOffsetMm(200, 1, false)).toBe(200);
      expect(stepPanelOffsetMm(-200, -1, true)).toBe(-200);
    });
  });

  describe('crop box movement and aspect-locked resizing', () => {
    const baseBox = { x: 0.2, y: 0.2, w: 0.2, h: 0.6 };

    it('moves crop box and clamps to pointer drag bounds', () => {
      const moved = moveCropBox(baseBox, 0.05, -0.05);
      expect(moved.x).toBeCloseTo(0.25, 6);
      expect(moved.y).toBeCloseTo(0.15, 6);

      const clampedMin = moveCropBox(baseBox, -10, -10);
      expect(clampedMin.x).toBeCloseTo(-baseBox.w * 0.8, 6);
      expect(clampedMin.y).toBeCloseTo(-baseBox.h * 0.8, 6);

      const clampedMax = moveCropBox(baseBox, 10, 10);
      expect(clampedMax.x).toBeCloseTo(1 - baseBox.w * 0.2, 6);
      expect(clampedMax.y).toBeCloseTo(1 - baseBox.h * 0.2, 6);
    });

    it('resizes while strictly locking physical aspect ratio around center', () => {
      const srcW = 1800;
      const srcH = 780;
      const panelAspect = 80 / 240; // 1:3

      const grown = resizeCropBoxAspectLocked(baseBox, 0.1, srcW, srcH, panelAspect);
      expect(grown.h).toBeCloseTo(0.7, 6);
      const actualAspect = (grown.w * srcW) / (grown.h * srcH);
      expect(actualAspect).toBeCloseTo(panelAspect, 6);
      expect(grown.x + grown.w / 2).toBeCloseTo(baseBox.x + baseBox.w / 2, 6);
      expect(grown.y + grown.h / 2).toBeCloseTo(baseBox.y + baseBox.h / 2, 6);
    });

    it('clamps resized height to [MIN_CROP_HEIGHT, MAX_CROP_HEIGHT]', () => {
      const srcW = 1800;
      const srcH = 780;
      const panelAspect = 80 / 240;

      const tooSmall = resizeCropBoxAspectLocked(baseBox, -5, srcW, srcH, panelAspect);
      expect(tooSmall.h).toBe(MIN_CROP_HEIGHT);

      const tooLarge = resizeCropBoxAspectLocked(baseBox, 5, srcW, srcH, panelAspect);
      expect(tooLarge.h).toBe(MAX_CROP_HEIGHT);
    });
  });
});
