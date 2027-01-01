import type { CropBox } from '../types';

export const MIN_PANEL_OFFSET_MM = -200;
export const MAX_PANEL_OFFSET_MM = 200;
export const MIN_CROP_HEIGHT = 0.12;
export const MAX_CROP_HEIGHT = 1.6;

export function clampPanelOffsetMm(offsetMm: number): number {
  return Math.max(MIN_PANEL_OFFSET_MM, Math.min(MAX_PANEL_OFFSET_MM, offsetMm));
}

export function stepPanelOffsetMm(
  currentMm: number,
  direction: 1 | -1,
  fine: boolean
): number {
  const step = fine ? 1 : 5;
  const raw = currentMm + direction * step;
  const snapped = Math.round(raw / step) * step;
  return clampPanelOffsetMm(snapped);
}

export function moveCropBox(box: CropBox, dx: number, dy: number): CropBox {
  const nextX = Math.max(-box.w * 0.8, Math.min(1 - box.w * 0.2, box.x + dx));
  const nextY = Math.max(-box.h * 0.8, Math.min(1 - box.h * 0.2, box.y + dy));
  return {
    ...box,
    x: nextX,
    y: nextY,
  };
}

export function resizeCropBoxAspectLocked(
  box: CropBox,
  deltaH: number,
  srcW: number,
  srcH: number,
  panelAspect: number
): CropBox {
  const clampedH = Math.max(MIN_CROP_HEIGHT, Math.min(MAX_CROP_HEIGHT, box.h + deltaH));
  const lockedW = (clampedH * srcH * panelAspect) / Math.max(1, srcW);
  const centerX = box.x + box.w / 2;
  const centerY = box.y + box.h / 2;
  const rawX = centerX - lockedW / 2;
  const rawY = centerY - clampedH / 2;
  const clampedX = Math.max(-lockedW * 0.8, Math.min(1 - lockedW * 0.2, rawX));
  const clampedY = Math.max(-clampedH * 0.8, Math.min(1 - clampedH * 0.2, rawY));
  return {
    x: clampedX,
    y: clampedY,
    w: lockedW,
    h: clampedH,
  };
}
