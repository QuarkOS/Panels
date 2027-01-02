import type { LayoutConfig, PanelConfig, ToneConfig } from '../types';

export const MAX_HISTORY_STEPS = 60;

export interface WorkspaceSnapshot {
  layout: LayoutConfig;
  panels: PanelConfig[];
  tone: ToneConfig;
  sourceCanvas: HTMLCanvasElement | HTMLImageElement;
  usingSampleArt: boolean;
}

export interface HistoryState {
  past: WorkspaceSnapshot[];
  future: WorkspaceSnapshot[];
}

export function createHistoryState(): HistoryState {
  return { past: [], future: [] };
}

function clonePanels(panels: PanelConfig[]): PanelConfig[] {
  return panels.map((p) => ({
    ...p,
    cropBox: p.cropBox ? { ...p.cropBox } : null,
  }));
}

export function cloneSnapshot(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  return {
    layout: { ...snapshot.layout },
    panels: clonePanels(snapshot.panels),
    tone: { ...snapshot.tone },
    // Keep lightweight reference to immutable HTMLCanvasElement / HTMLImageElement
    sourceCanvas: snapshot.sourceCanvas,
    usingSampleArt: snapshot.usingSampleArt,
  };
}

function shallowEqualRecord(a: object, b: object): boolean {
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bRec, key) || aRec[key] !== bRec[key]) return false;
  }
  return true;
}

function panelsEqual(a: PanelConfig[], b: PanelConfig[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i];
    const pb = b[i];
    if (
      pa.id !== pb.id ||
      pa.yOffsetMm !== pb.yOffsetMm ||
      pa.heightMmOverride !== pb.heightMmOverride
    ) {
      return false;
    }
    if (pa.cropBox === null && pb.cropBox === null) continue;
    if (pa.cropBox === null || pb.cropBox === null) return false;
    if (
      pa.cropBox.x !== pb.cropBox.x ||
      pa.cropBox.y !== pb.cropBox.y ||
      pa.cropBox.w !== pb.cropBox.w ||
      pa.cropBox.h !== pb.cropBox.h
    ) {
      return false;
    }
  }
  return true;
}

export function areSnapshotsEqual(a: WorkspaceSnapshot, b: WorkspaceSnapshot): boolean {
  if (a.sourceCanvas !== b.sourceCanvas) return false;
  if (a.usingSampleArt !== b.usingSampleArt) return false;
  if (!shallowEqualRecord(a.layout, b.layout)) return false;
  if (!shallowEqualRecord(a.tone, b.tone)) return false;
  if (!panelsEqual(a.panels, b.panels)) return false;
  return true;
}

function appendBounded(
  stack: WorkspaceSnapshot[],
  item: WorkspaceSnapshot,
  maxSteps: number
): WorkspaceSnapshot[] {
  if (!Number.isFinite(maxSteps) || maxSteps <= 0) return [];
  const limit = Math.floor(maxSteps);
  return stack.length >= limit ? [...stack.slice(stack.length - limit + 1), item] : [...stack, item];
}

export function pushHistory(
  history: HistoryState,
  snapshot: WorkspaceSnapshot,
  maxSteps = MAX_HISTORY_STEPS
): HistoryState {
  const cloned = cloneSnapshot(snapshot);
  return {
    past: appendBounded(history.past, cloned, maxSteps),
    future: [],
  };
}

export function undoHistory(
  history: HistoryState,
  current: WorkspaceSnapshot,
  maxSteps = MAX_HISTORY_STEPS
): { history: HistoryState; restored: WorkspaceSnapshot | null } {
  if (history.past.length === 0) {
    return { history, restored: null };
  }
  const restored = cloneSnapshot(history.past[history.past.length - 1]);
  const nextPast = history.past.slice(0, -1);
  const currentCloned = cloneSnapshot(current);
  return {
    history: {
      past: nextPast,
      future: appendBounded(history.future, currentCloned, maxSteps),
    },
    restored,
  };
}

export function redoHistory(
  history: HistoryState,
  current: WorkspaceSnapshot,
  maxSteps = MAX_HISTORY_STEPS
): { history: HistoryState; restored: WorkspaceSnapshot | null } {
  if (history.future.length === 0) {
    return { history, restored: null };
  }
  const restored = cloneSnapshot(history.future[history.future.length - 1]);
  const nextFuture = history.future.slice(0, -1);
  const currentCloned = cloneSnapshot(current);
  return {
    history: {
      past: appendBounded(history.past, currentCloned, maxSteps),
      future: nextFuture,
    },
    restored,
  };
}
