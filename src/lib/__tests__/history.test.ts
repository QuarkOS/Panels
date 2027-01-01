import { describe, expect, it } from 'vitest';
import type { LayoutConfig, PanelConfig, ToneConfig } from '../../types';
import {
  areSnapshotsEqual,
  cloneSnapshot,
  createHistoryState,
  MAX_HISTORY_STEPS,
  pushHistory,
  redoHistory,
  undoHistory,
  type WorkspaceSnapshot,
} from '../history';

const BASE_LAYOUT: LayoutConfig = {
  panelCount: 6,
  panelWidthMm: 80,
  panelHeightMm: 240,
  gapMm: 10,
  plateWidthMm: 256,
  plateHeightMm: 256,
  sectionsPerPanel: 0,
  connectorStyle: 'tab-hook',
  connectorClearanceMm: 0.1,
  mappingMode: 'wall',
  imageScale: 1,
  imagePanX: 0,
  imagePanY: 0,
};

const BASE_TONE: ToneConfig = {
  brightness: 0,
  contrast: 10,
  gamma: 1,
  blackCrush: 0,
  whiteClip: 0,
  smoothing: 0,
  invert: false,
};

const BASE_PANELS: PanelConfig[] = [
  { id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: { x: 0.1, y: 0.1, w: 0.2, h: 0.5 } },
  { id: 2, yOffsetMm: 45, heightMmOverride: null, cropBox: null },
];

function makeSnapshot(
  overrides: Partial<WorkspaceSnapshot> = {},
  sourceRef: unknown = { tag: 'canvas-1' }
): WorkspaceSnapshot {
  return {
    layout: { ...BASE_LAYOUT, ...(overrides.layout ?? {}) },
    panels: overrides.panels ?? BASE_PANELS.map((p) => ({ ...p, cropBox: p.cropBox ? { ...p.cropBox } : null })),
    tone: { ...BASE_TONE, ...(overrides.tone ?? {}) },
    sourceCanvas: (overrides.sourceCanvas ?? sourceRef) as HTMLCanvasElement,
    usingSampleArt: overrides.usingSampleArt ?? true,
  };
}

describe('history', () => {
  it('bounds the undo stack to at least 50 steps (MAX_HISTORY_STEPS = 60)', () => {
    expect(MAX_HISTORY_STEPS).toBeGreaterThanOrEqual(50);
    const canvasRef = { tag: 'c' } as unknown as HTMLCanvasElement;
    let h = createHistoryState();
    for (let i = 0; i < MAX_HISTORY_STEPS + 15; i++) {
      h = pushHistory(h, makeSnapshot({ tone: { ...BASE_TONE, brightness: i } }, canvasRef));
    }
    expect(h.past.length).toBe(MAX_HISTORY_STEPS);
    // Oldest entries were dropped; earliest retained should be brightness = 15
    expect(h.past[0].tone.brightness).toBe(15);
    expect(h.past[h.past.length - 1].tone.brightness).toBe(MAX_HISTORY_STEPS + 14);
  });

  it('keeps lightweight reference equality for sourceCanvas while deep-cloning panels/cropBoxes', () => {
    const canvasRef = { tag: 'img-a' } as unknown as HTMLCanvasElement;
    const orig = makeSnapshot({}, canvasRef);
    const cloned = cloneSnapshot(orig);

    expect(cloned.sourceCanvas).toBe(canvasRef);
    expect(cloned.panels).not.toBe(orig.panels);
    expect(cloned.panels[0].cropBox).not.toBe(orig.panels[0].cropBox);
    expect(areSnapshotsEqual(orig, cloned)).toBe(true);

    // Mutating original cropBox does not affect cloned snapshot
    orig.panels[0].cropBox!.x = 0.5;
    expect(cloned.panels[0].cropBox!.x).toBe(0.1);
    expect(areSnapshotsEqual(orig, cloned)).toBe(false);
  });

  it('supports undo, redo, and clears future stack when a new edit is pushed', () => {
    const c1 = { tag: 'c1' } as unknown as HTMLCanvasElement;
    const c2 = { tag: 'c2' } as unknown as HTMLCanvasElement;

    const s0 = makeSnapshot({ tone: { ...BASE_TONE, brightness: 0 } }, c1);
    const s1 = makeSnapshot({ tone: { ...BASE_TONE, brightness: 20 } }, c1);
    const s2 = makeSnapshot({ tone: { ...BASE_TONE, brightness: 40 }, usingSampleArt: false }, c2);

    let h = createHistoryState();
    h = pushHistory(h, s0);
    h = pushHistory(h, s1);

    // Undo from s2 -> s1
    const u1 = undoHistory(h, s2);
    expect(u1.restored?.tone.brightness).toBe(20);
    expect(u1.restored?.sourceCanvas).toBe(c1);
    expect(u1.history.past.length).toBe(1);
    expect(u1.history.future.length).toBe(1);

    // Undo from s1 -> s0
    const u2 = undoHistory(u1.history, u1.restored!);
    expect(u2.restored?.tone.brightness).toBe(0);
    expect(u2.history.past.length).toBe(0);
    expect(u2.history.future.length).toBe(2);

    // Redo from s0 -> s1
    const r1 = redoHistory(u2.history, u2.restored!);
    expect(r1.restored?.tone.brightness).toBe(20);
    expect(r1.history.past.length).toBe(1);
    expect(r1.history.future.length).toBe(1);

    // Pushing a new edit clears future
    const afterBranch = pushHistory(r1.history, r1.restored!);
    expect(afterBranch.future.length).toBe(0);
    expect(afterBranch.past.length).toBe(2);
  });

  it('returns null when undoing empty past or redoing empty future', () => {
    const s = makeSnapshot();
    const h = createHistoryState();
    expect(undoHistory(h, s).restored).toBeNull();
    expect(redoHistory(h, s).restored).toBeNull();
  });
});
