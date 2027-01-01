import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileJson,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  CalibrationProfile,
  FilamentColorId,
  FilamentConfig,
  RampPairKey,
  StatusNotice,
} from '../types';
import { StatusAlert } from './StatusAlert';
import { Field } from './Field';
import { ModalDialog } from './ModalDialog';
import {
  buildDualBackingPalette,
  buildPaletteJson,
  clearCalibrationProfile,
  computeTheoreticalPairCurve,
  deleteSavedPalette,
  getActiveRampKeys,
  getLayerHeightSchedule,
  getRampCurve,
  getTotalDetailLayers,
  loadSavedPalettes,
  normalizeCurveMonotonic,
  parsePaletteJson,
  parseRampPairKey,
  resampleCurve,
  samplePhotoAlongLine,
  samplePhotoWithA4Reference,
  saveCalibrationProfile,
  upsertSavedPalette,
} from '../lib/calibration';
import {
  buildCalibrationSwatchParts,
  downloadBlob,
  generateMultiMaterial3mfBlob,
} from '../lib/mesh3mf';
import { HelpTip } from './HelpTip';

interface CalibrationModalProps {
  filament: FilamentConfig;
  onFilamentChange: (patch: Partial<FilamentConfig>) => void;
  onClose: () => void;
}

const COLOR_OPTIONS: Array<{ id: FilamentColorId; label: string; slot: number; dot: string }> = [
  { id: 'white', label: 'White', slot: 2, dot: '#f8f8fa' },
  { id: 'gray', label: 'Gray', slot: 3, dot: '#7a7e86' },
  { id: 'black', label: 'Black', slot: 1, dot: '#18181b' },
];

const COLOR_META: Record<FilamentColorId, { label: string; slot: number; dot: string }> = {
  black: { label: 'Black', slot: 1, dot: '#18181b' },
  white: { label: 'White', slot: 2, dot: '#f8f8fa' },
  gray: { label: 'Gray', slot: 3, dot: '#7a7e86' },
};

function pairKey(fg: FilamentColorId, bg: FilamentColorId): RampPairKey {
  return `${fg}-on-${bg}` as RampPairKey;
}

const DEFAULT_CHECKLIST_KEYS: RampPairKey[] = [
  'white-on-black',
  'white-on-gray',
  'gray-on-black',
];

interface DraftFilamentParams {
  layerHeightMm: number;
  initialLayerHeightMm: number;
  variableLayerHeights: boolean;
  earlyLayerHeightMm: number;
  backingLayerHeightMm: number;
  whiteLayers: number;
}

interface CalibrationBaseline {
  params: DraftFilamentParams;
  pairDrafts: Record<string, number[]>;
  activeRamps: RampPairKey[];
  profileName: string;
}

function curvesEqual(a: Record<string, number[]>, b: Record<string, number[]>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    const va = a[k];
    const vb = b[k];
    if (!va || !vb || va.length !== vb.length) return false;
    for (let i = 0; i < va.length; i++) {
      if (Math.abs(va[i] - vb[i]) > 1e-4) return false;
    }
  }
  return true;
}

function cloneDraftCurves(drafts: Record<string, number[]>): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(drafts)) {
    out[k] = [...v];
  }
  return out;
}

export function CalibrationModal({
  filament,
  onFilamentChange,
  onClose,
}: CalibrationModalProps) {
  const titleId = useId();
  const stepsIdPrefix = useId();
  const [draftFilamentParams, setDraftFilamentParams] = useState<DraftFilamentParams>(() => ({
    layerHeightMm: filament.layerHeightMm,
    initialLayerHeightMm: filament.initialLayerHeightMm,
    variableLayerHeights: filament.variableLayerHeights,
    earlyLayerHeightMm: filament.earlyLayerHeightMm,
    backingLayerHeightMm: filament.backingLayerHeightMm,
    whiteLayers: filament.whiteLayers,
  }));

  const draftFilament: FilamentConfig = useMemo(
    () => ({
      ...filament,
      ...draftFilamentParams,
    }),
    [filament, draftFilamentParams]
  );

  const totalSteps = getTotalDetailLayers(draftFilament);
  const stepCount = totalSteps + 1;
  const schedule = getLayerHeightSchedule(draftFilament);

  const [foreground, setForeground] = useState<FilamentColorId>('white');
  const [background, setBackground] = useState<FilamentColorId>('black');

  const [pairDrafts, setPairDrafts] = useState<Record<string, number[]>>(() => {
    const init: Record<string, number[]> = {
      'white-on-black': getRampCurve(filament, 'white-on-black'),
      'white-on-gray': getRampCurve(filament, 'white-on-gray'),
      'gray-on-black': getRampCurve(filament, 'gray-on-black'),
      ...(filament.calibratedRamps
        ? Object.fromEntries(
            Object.entries(filament.calibratedRamps).map(([k, v]) => [
              k,
              resampleCurve(v ?? [], getTotalDetailLayers(filament) + 1),
            ])
          )
        : {}),
    };
    return init;
  });

  const [activeRamps, setActiveRamps] = useState<RampPairKey[]>(() =>
    getActiveRampKeys(filament)
  );

  const [editedPairs, setEditedPairs] = useState<Record<string, boolean>>(() => ({
    'white-on-black': Boolean(
      filament.calibratedRamps?.['white-on-black']?.length || filament.measuredSteps.length >= 2
    ),
    'white-on-gray': Boolean(
      filament.calibratedRamps?.['white-on-gray']?.length ||
        (filament.measuredGraySteps && filament.measuredGraySteps.length >= 2)
    ),
    'gray-on-black': Boolean(
      filament.calibratedRamps?.['gray-on-black']?.length ||
        (filament.measuredGrayOnBlackSteps && filament.measuredGrayOnBlackSteps.length >= 2)
    ),
  }));

  const [profileName, setProfileName] = useState(
    filament.calibrationMode === 'measured' ? filament.profileName : 'My White PLA'
  );
  const [savedPalettes, setSavedPalettes] = useState<CalibrationProfile[]>(() => loadSavedPalettes());
  const [statusNotice, setStatusNotice] = useState<StatusNotice | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  // Inline confirmation guardrail states (no window.confirm)
  const [confirmResetArmed, setConfirmResetArmed] = useState(false);
  const [confirmDeletePalette, setConfirmDeletePalette] = useState<string | null>(null);
  const [confirmCloseArmed, setConfirmCloseArmed] = useState(false);

  const baselineRef = useRef<CalibrationBaseline | null>(null);
  if (!baselineRef.current) {
    baselineRef.current = {
      params: { ...draftFilamentParams },
      pairDrafts: cloneDraftCurves(pairDrafts),
      activeRamps: [...activeRamps],
      profileName,
    };
  }

  const hasUnsavedChanges = useMemo(() => {
    const base = baselineRef.current;
    if (!base) return false;
    if (
      base.params.layerHeightMm !== draftFilamentParams.layerHeightMm ||
      base.params.initialLayerHeightMm !== draftFilamentParams.initialLayerHeightMm ||
      base.params.variableLayerHeights !== draftFilamentParams.variableLayerHeights ||
      base.params.earlyLayerHeightMm !== draftFilamentParams.earlyLayerHeightMm ||
      base.params.backingLayerHeightMm !== draftFilamentParams.backingLayerHeightMm ||
      base.params.whiteLayers !== draftFilamentParams.whiteLayers
    ) {
      return true;
    }
    if (base.profileName !== profileName) return true;
    if (
      base.activeRamps.length !== activeRamps.length ||
      base.activeRamps.some((k, i) => activeRamps[i] !== k)
    ) {
      return true;
    }
    if (!curvesEqual(base.pairDrafts, pairDrafts)) return true;
    return false;
  }, [draftFilamentParams, profileName, activeRamps, pairDrafts]);

  const requestClose = () => {
    if (confirmCloseArmed) {
      setConfirmCloseArmed(false);
      return;
    }
    if (hasUnsavedChanges) {
      setConfirmCloseArmed(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    if (!hasUnsavedChanges && confirmCloseArmed) {
      setConfirmCloseArmed(false);
    }
  }, [hasUnsavedChanges, confirmCloseArmed]);

  const photoCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const paletteInputRef = useRef<HTMLInputElement>(null);
  const [photoImg, setPhotoImg] = useState<HTMLImageElement | null>(null);
  const [linePts, setLinePts] = useState({ x1: 0.12, y1: 0.5, x2: 0.88, y2: 0.5 });
  const [useA4Ref, setUseA4Ref] = useState(true);
  const [a4OffsetFrac, setA4OffsetFrac] = useState(0.18);
  const draggingHandle = useRef<'p1' | 'p2' | null>(null);

  const activeKey = pairKey(foreground, background);
  const theoretical = computeTheoreticalPairCurve(draftFilament, foreground, background);
  const draftSteps = pairDrafts[activeKey] ?? theoretical;
  const isActiveCalibrated = Boolean(editedPairs[activeKey]);

  const setActiveDraft = (steps: number[], markEdited = true) => {
    setPairDrafts((prev) => ({ ...prev, [activeKey]: steps }));
    if (markEdited) {
      setEditedPairs((prev) => ({ ...prev, [activeKey]: true }));
      setActiveRamps((prev) => (prev.includes(activeKey) ? prev : [...prev, activeKey]));
    }
  };

  const toggleRampActive = (key: RampPairKey) => {
    setActiveRamps((prev) => {
      if (prev.includes(key)) {
        return prev.length > 1 ? prev.filter((k) => k !== key) : prev;
      }
      return [...prev, key];
    });
  };

  const selectForeground = (nextFg: FilamentColorId) => {
    if (nextFg === background) {
      setBackground(foreground);
    }
    setForeground(nextFg);
    setStatusNotice(null);
  };

  const selectBackground = (nextBg: FilamentColorId) => {
    if (nextBg === foreground) {
      setForeground(background);
    }
    setBackground(nextBg);
    setStatusNotice(null);
  };

  // Capture Ctrl+V directly inside the calibration modal so pasted swatch photos
  // do NOT replace the main wall artwork behind the modal.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            e.stopPropagation();
            loadPhotoFile(file);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste, true);
    return () => window.removeEventListener('paste', onPaste, true);
  }, []);

  useEffect(() => {
    setPairDrafts((prev) => {
      const next: Record<string, number[]> = {};
      for (const [k, v] of Object.entries(prev)) {
        next[k] = resampleCurve(v, stepCount);
      }
      return next;
    });
  }, [stepCount]);

  useEffect(() => {
    const canvas = photoCanvasRef.current;
    if (!canvas || !photoImg) return;
    const maxW = 560;
    const scale = Math.min(1, maxW / Math.max(1, photoImg.naturalWidth));
    const cw = Math.round(photoImg.naturalWidth * scale);
    const ch = Math.round(photoImg.naturalHeight * scale);
    canvas.width = cw;
    canvas.height = ch;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(photoImg, 0, 0, cw, ch);

    const x1 = linePts.x1 * cw;
    const y1 = linePts.y1 * ch;
    const x2 = linePts.x2 * cw;
    const y2 = linePts.y2 * ch;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lineLen = Math.max(1, Math.hypot(dx, dy));
    const nx = -dy / lineLen;
    const ny = dx / lineLen;
    const offPx = Math.max(14, lineLen * a4OffsetFrac);

    if (useA4Ref) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
      ctx.lineWidth = 1.5;
      for (const sign of [1, -1]) {
        ctx.beginPath();
        ctx.moveTo(x1 + nx * offPx * sign, y1 + ny * offPx * sign);
        ctx.lineTo(x2 + nx * offPx * sign, y2 + ny * offPx * sign);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    for (let i = 0; i < stepCount; i++) {
      const t = i / (stepCount - 1);
      const px = x1 + dx * t;
      const py = y1 + dy * t;

      if (useA4Ref) {
        ctx.fillStyle = '#10b981';
        ctx.beginPath();
        ctx.arc(px + nx * offPx, py + ny * offPx, 2.5, 0, Math.PI * 2);
        ctx.arc(px - nx * offPx, py - ny * offPx, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, py, i === 0 || i === stepCount - 1 ? 8 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }, [photoImg, linePts, stepCount, useA4Ref, a4OffsetFrac]);

  const handleDownloadSwatch = async () => {
    setIsGenerating(true);
    setStatusNotice({ severity: 'info', message: 'Generating calibration swatch .3MF...' });
    try {
      const { parts, widthMm, heightMm } = buildCalibrationSwatchParts(draftFilament, {
        foreground,
        background,
      });
      const fgMeta = COLOR_META[foreground];
      const bgMeta = COLOR_META[background];
      const usesGray = foreground === 'gray' || background === 'gray';

      const blob = await generateMultiMaterial3mfBlob(
        [
          {
            name: 'calibration_swatch',
            parts,
            plateIndex: 1,
            plateName: `${fgMeta.label}_on_${bgMeta.label}`,
            widthMm,
            heightMm,
          },
        ],
        {
          title: `PanelForge Calibration Swatch (${fgMeta.label} on ${bgMeta.label})`,
          orientation: draftFilament.orientation,
          layerHeightMm: draftFilament.layerHeightMm,
          initialLayerHeightMm: draftFilament.initialLayerHeightMm,
          variableLayerHeights: draftFilament.variableLayerHeights,
          earlyLayerHeightMm: draftFilament.earlyLayerHeightMm,
          backingLayerHeightMm: draftFilament.backingLayerHeightMm,
          baseLayers: draftFilament.baseLayers,
          whiteLayers: draftFilament.whiteLayers,
          useGrayFilament: usesGray,
          grayLayers: 0,
          profileName: `${fgMeta.label} on ${bgMeta.label}`,
        },
        { plateWidthMm: 256, plateHeightMm: 256 }
      );
      downloadBlob(
        blob,
        `panelforge_calibration_${foreground}-on-${background}_${draftFilament.orientation}_${draftFilament.initialLayerHeightMm}mm${draftFilament.variableLayerHeights ? '_var' : ''}.3mf`
      );
      setStatusNotice({
        severity: 'success',
        message: `Downloaded ${fgMeta.label} (Slot ${fgMeta.slot}) on ${bgMeta.label} (Slot ${bgMeta.slot}) · ${widthMm.toFixed(0)} × ${heightMm.toFixed(0)} mm${draftFilament.variableLayerHeights ? ' · variable layers embedded' : ''}.`,
      });
    } catch (err) {
      const detail =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : 'Could not generate the calibration swatch.';
      setStatusNotice({
        severity: 'error',
        message: `Swatch export failed: ${detail}`,
        onRetry: () => void handleDownloadSwatch(),
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const loadPhotoFile = (file: File) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setPhotoImg(img);
      setStatusNotice(null);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setStatusNotice({
        severity: 'error',
        message:
          'Could not load that photo. Please upload or paste a valid PNG, JPEG, WebP, or GIF image.',
      });
    };
    img.src = url;
  };

  const handlePhotoPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = photoCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    const d1 = Math.hypot(nx - linePts.x1, ny - linePts.y1);
    const d2 = Math.hypot(nx - linePts.x2, ny - linePts.y2);
    draggingHandle.current = d1 <= d2 ? 'p1' : 'p2';
    canvas.setPointerCapture(e.pointerId);
    setLinePts((prev) =>
      draggingHandle.current === 'p1'
        ? { ...prev, x1: Math.max(0.02, Math.min(0.98, nx)), y1: Math.max(0.02, Math.min(0.98, ny)) }
        : { ...prev, x2: Math.max(0.02, Math.min(0.98, nx)), y2: Math.max(0.02, Math.min(0.98, ny)) }
    );
  };

  const handlePhotoPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draggingHandle.current) return;
    const canvas = photoCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const nx = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / Math.max(1, rect.height)));
    setLinePts((prev) =>
      draggingHandle.current === 'p1' ? { ...prev, x1: nx, y1: ny } : { ...prev, x2: nx, y2: ny }
    );
  };

  const handleSampleFromPhoto = () => {
    if (!photoImg) return;
    const off = document.createElement('canvas');
    off.width = photoImg.naturalWidth;
    off.height = photoImg.naturalHeight;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(photoImg, 0, 0);
    const imgData = ctx.getImageData(0, 0, off.width, off.height);

    const fgLabel = COLOR_META[foreground].label;
    const bgLabel = COLOR_META[background].label;

    if (useA4Ref) {
      const res = samplePhotoWithA4Reference(
        imgData,
        linePts.x1 * off.width,
        linePts.y1 * off.height,
        linePts.x2 * off.width,
        linePts.y2 * off.height,
        stepCount,
        a4OffsetFrac
      );
      setActiveDraft(res.curve, true);
      setStatusNotice({
        severity: 'success',
        message: `A4-calibrated ${fgLabel} on ${bgLabel}! Compensated ${res.lightingDriftPct}% drift · Max: ${res.maxReflectancePct}%.`,
      });
    } else {
      const sampled = samplePhotoAlongLine(
        imgData,
        linePts.x1 * off.width,
        linePts.y1 * off.height,
        linePts.x2 * off.width,
        linePts.y2 * off.height,
        stepCount
      );
      setActiveDraft(sampled, true);
      setStatusNotice({
        severity: 'success',
        message: `Sampled ${fgLabel} on ${bgLabel}. Click Save & apply when ready.`,
      });
    }
  };

  const buildCurrentProfile = (): CalibrationProfile => {
    const cleanMap: Partial<Record<RampPairKey, number[]>> = {};
    for (const [k, v] of Object.entries(pairDrafts)) {
      const { foreground: kFg, background: kBg } = parseRampPairKey(k as RampPairKey);
      const isAsc = v[v.length - 1] >= v[0] || kFg === 'white' || kBg === 'black';
      cleanMap[k as RampPairKey] = isAsc ? normalizeCurveMonotonic(v) : [...v];
    }
    const cleanBlack =
      cleanMap['white-on-black'] ??
      normalizeCurveMonotonic(computeTheoreticalPairCurve(draftFilament, 'white', 'black'));
    const cleanGray =
      cleanMap['white-on-gray'] ??
      normalizeCurveMonotonic(computeTheoreticalPairCurve(draftFilament, 'white', 'gray'));
    const cleanGrayOnBlack =
      cleanMap['gray-on-black'] ??
      normalizeCurveMonotonic(computeTheoreticalPairCurve(draftFilament, 'gray', 'black'));
    const nextActive: RampPairKey[] = activeRamps.length > 0 ? activeRamps : ['white-on-black'];

    return {
      name: profileName.trim() || 'Measured Filament',
      layerHeightMm: draftFilament.layerHeightMm,
      initialLayerHeightMm: draftFilament.initialLayerHeightMm,
      variableLayerHeights: draftFilament.variableLayerHeights,
      earlyLayerHeightMm: draftFilament.earlyLayerHeightMm,
      backingLayerHeightMm: draftFilament.backingLayerHeightMm,
      whiteLayers: draftFilament.whiteLayers,
      whiteTDMm: draftFilament.whiteTDMm,
      measuredSteps: cleanBlack,
      measuredGraySteps: cleanGray,
      measuredGrayOnBlackSteps: cleanGrayOnBlack,
      calibratedRamps: cleanMap,
      activeRamps: nextActive,
      calibrationMode: 'measured',
      updatedAt: Date.now(),
    };
  };

  const applyLoadedProfile = (profile: CalibrationProfile) => {
    const nextParams: DraftFilamentParams = {
      layerHeightMm: profile.layerHeightMm || draftFilament.layerHeightMm,
      initialLayerHeightMm: profile.initialLayerHeightMm ?? draftFilament.initialLayerHeightMm,
      variableLayerHeights: profile.variableLayerHeights ?? draftFilament.variableLayerHeights,
      earlyLayerHeightMm: profile.earlyLayerHeightMm ?? draftFilament.earlyLayerHeightMm,
      backingLayerHeightMm: profile.backingLayerHeightMm ?? draftFilament.backingLayerHeightMm,
      whiteLayers: profile.whiteLayers || draftFilament.whiteLayers,
    };
    const nextConfig: FilamentConfig = { ...filament, ...nextParams };
    const targetCount = nextParams.whiteLayers + 1;
    const nextDrafts: Record<string, number[]> = {
      'white-on-black': resampleCurve(
        profile.calibratedRamps?.['white-on-black'] ?? profile.measuredSteps,
        targetCount
      ),
      'white-on-gray': resampleCurve(
        profile.calibratedRamps?.['white-on-gray'] ??
          profile.measuredGraySteps ??
          computeTheoreticalPairCurve(nextConfig, 'white', 'gray'),
        targetCount
      ),
      'gray-on-black': resampleCurve(
        profile.calibratedRamps?.['gray-on-black'] ??
          profile.measuredGrayOnBlackSteps ??
          computeTheoreticalPairCurve(nextConfig, 'gray', 'black'),
        targetCount
      ),
    };
    if (profile.calibratedRamps) {
      for (const [k, v] of Object.entries(profile.calibratedRamps)) {
        if (Array.isArray(v) && v.length >= 2) {
          nextDrafts[k] = resampleCurve(v, targetCount);
        }
      }
    }
    const nextEdited: Record<string, boolean> = {
      'white-on-black': Boolean(
        profile.calibratedRamps?.['white-on-black']?.length || profile.measuredSteps.length >= 2
      ),
      'white-on-gray': Boolean(
        profile.calibratedRamps?.['white-on-gray']?.length ||
          (profile.measuredGraySteps && profile.measuredGraySteps.length >= 2)
      ),
      'gray-on-black': Boolean(
        profile.calibratedRamps?.['gray-on-black']?.length ||
          (profile.measuredGrayOnBlackSteps && profile.measuredGrayOnBlackSteps.length >= 2)
      ),
    };
    const nextActive: RampPairKey[] =
      profile.activeRamps && profile.activeRamps.length > 0
        ? profile.activeRamps
        : ['white-on-black'];

    setDraftFilamentParams(nextParams);
    setPairDrafts(nextDrafts);
    setEditedPairs(nextEdited);
    setActiveRamps(nextActive);
    setProfileName(profile.name);
    setConfirmDeletePalette(null);
    setConfirmResetArmed(false);
    setStatusNotice({
      severity: 'success',
      message: `Loaded palette "${profile.name}" into draft. Click Save & apply to use it on your panels.`,
    });
  };

  const handleExportPaletteJson = () => {
    try {
      const profile = buildCurrentProfile();
      const json = buildPaletteJson(profile);
      const safeName = profile.name.toLowerCase().replace(/[^a-z0-9-_]+/g, '_') || 'palette';
      downloadBlob(
        new Blob([json], { type: 'application/json;charset=utf-8' }),
        `panelforge_palette_${safeName}.json`
      );
      setStatusNotice({ severity: 'success', message: `Exported "${profile.name}" to JSON.` });
    } catch (err) {
      const detail =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : 'Could not export the calibration palette.';
      setStatusNotice({
        severity: 'error',
        message: `Export failed: ${detail}`,
        onRetry: handleExportPaletteJson,
      });
    }
  };

  const handleImportPaletteFile = async (file: File) => {
    try {
      const text = await file.text();
      const loaded = parsePaletteJson(text);
      applyLoadedProfile(loaded);
      setSavedPalettes(upsertSavedPalette(loaded));
    } catch (err) {
      const detail =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : 'Could not read that calibration palette file.';
      setStatusNotice({ severity: 'error', message: `Import failed: ${detail}` });
    }
  };

  const handleSave = () => {
    const profile = buildCurrentProfile();
    const nextActive = profile.activeRamps ?? ['white-on-black'];
    const shouldEnableGray = nextActive.some((k) => k.includes('gray'));

    saveCalibrationProfile(profile);
    setSavedPalettes(upsertSavedPalette(profile));
    onFilamentChange({
      layerHeightMm: draftFilamentParams.layerHeightMm,
      initialLayerHeightMm: draftFilamentParams.initialLayerHeightMm,
      variableLayerHeights: draftFilamentParams.variableLayerHeights,
      earlyLayerHeightMm: draftFilamentParams.earlyLayerHeightMm,
      backingLayerHeightMm: draftFilamentParams.backingLayerHeightMm,
      whiteLayers: draftFilamentParams.whiteLayers,
      calibrationMode: 'measured',
      measuredSteps: profile.measuredSteps,
      measuredGraySteps: profile.measuredGraySteps ?? [],
      measuredGrayOnBlackSteps: profile.measuredGrayOnBlackSteps ?? [],
      calibratedRamps: profile.calibratedRamps,
      activeRamps: nextActive,
      useGrayFilament: shouldEnableGray,
      profileName: profile.name,
    });
    onClose();
  };

  const handleReset = () => {
    clearCalibrationProfile();
    const resetDrafts: Record<string, number[]> = {
      'white-on-black': computeTheoreticalPairCurve(draftFilament, 'white', 'black'),
      'white-on-gray': computeTheoreticalPairCurve(draftFilament, 'white', 'gray'),
      'gray-on-black': computeTheoreticalPairCurve(draftFilament, 'gray', 'black'),
    };
    const resetActive: RampPairKey[] = ['white-on-black'];
    setPairDrafts(resetDrafts);
    setEditedPairs({});
    setActiveRamps(resetActive);
    setConfirmResetArmed(false);
    setConfirmCloseArmed(false);
    baselineRef.current = {
      params: { ...draftFilamentParams },
      pairDrafts: cloneDraftCurves(resetDrafts),
      activeRamps: [...resetActive],
      profileName,
    };
    onFilamentChange({
      calibrationMode: 'td',
      measuredSteps: [],
      measuredGraySteps: [],
      measuredGrayOnBlackSteps: [],
      calibratedRamps: {},
      activeRamps: resetActive,
      useGrayFilament: false,
      profileName: `TD ${draftFilament.whiteTDMm.toFixed(1)} mm`,
    });
    setStatusNotice({
      severity: 'success',
      message: 'Reset all ramps to default brightness curves.',
    });
  };

  const fgMeta = COLOR_META[foreground];
  const bgMeta = COLOR_META[background];
  const checklistKeys = Array.from(
    new Set<RampPairKey>([
      ...DEFAULT_CHECKLIST_KEYS,
      ...activeRamps,
      ...(Object.keys(editedPairs).filter((k) => editedPairs[k]) as RampPairKey[]),
    ])
  );
  const previewConfig: FilamentConfig = {
    ...draftFilament,
    calibratedRamps: pairDrafts as Partial<Record<RampPairKey, number[]>>,
    activeRamps,
    useGrayFilament: activeRamps.some((k) => k.includes('gray')),
  };
  const combinedPalette = buildDualBackingPalette(previewConfig);

  const isAscending = draftSteps[draftSteps.length - 1] >= draftSteps[0];
  const step1Dropped =
    draftSteps.length >= 2 && Math.abs(draftSteps[1] - draftSteps[0]) < 0.015;
  const lastIdx = draftSteps.length - 1;
  const lastVal = draftSteps[lastIdx] ?? 0;
  let satIdx = lastIdx;
  if (isAscending) {
    while (satIdx > 0 && lastVal - draftSteps[satIdx - 1] <= 0.015) satIdx -= 1;
  }
  const saturatesEarly = isAscending && satIdx < lastIdx - 1 && lastVal > draftSteps[0] + 0.05;
  const satZ = schedule.detailZBoundaries[satIdx] ?? 0;

  return (
    <ModalDialog onClose={requestClose} ariaLabelledBy={titleId}>
        <div className="modal-header">
          <div>
            <h2 id={titleId}>Calibrate filament</h2>
            <p>
              Pick foreground and background colors, print the swatch flat on white A4 paper, then paste (<code>Ctrl+V</code>) a photo to auto-calibrate.
            </p>
          </div>
          <button type="button" className="btn" onClick={requestClose} aria-label="Close calibration">
            <X size={16} />
          </button>
        </div>

        {confirmCloseArmed && (
          <div className="modal-guard-banner" role="alert">
            <div className="modal-guard-text">
              <AlertTriangle size={15} />
              <span>You have unsaved calibration edits. Discard changes and close?</span>
            </div>
            <div className="modal-guard-actions">
              <button
                type="button"
                className="btn"
                onClick={() => setConfirmCloseArmed(false)}
              >
                Keep editing
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={onClose}
              >
                Discard &amp; close
              </button>
            </div>
          </div>
        )}

        {/* Simple 3-control setup bar */}
        <div className="cal-setup-bar">
          <div className="cal-setup-group">
            <span className="cal-setup-label">Foreground (front)</span>
            <div className="cal-color-chips">
              {COLOR_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`cal-chip ${foreground === opt.id ? 'active' : ''}`}
                  aria-pressed={foreground === opt.id}
                  onClick={() => selectForeground(opt.id)}
                >
                  <span className="cal-chip-dot" style={{ backgroundColor: opt.dot }} />
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="cal-setup-group">
            <span className="cal-setup-label">Background (backing)</span>
            <div className="cal-color-chips">
              {COLOR_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`cal-chip ${background === opt.id ? 'active' : ''}`}
                  aria-pressed={background === opt.id}
                  onClick={() => selectBackground(opt.id)}
                >
                  <span className="cal-chip-dot" style={{ backgroundColor: opt.dot }} />
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="cal-setup-group">
            <span className="cal-setup-label">Variable layer height</span>
            <button
              type="button"
              className={`cal-var-toggle ${draftFilament.variableLayerHeights ? 'active' : ''}`}
              onClick={() =>
                setDraftFilamentParams((prev) => ({
                  ...prev,
                  variableLayerHeights: !prev.variableLayerHeights,
                }))
              }
              aria-pressed={draftFilament.variableLayerHeights}
            >
              <strong>{draftFilament.variableLayerHeights ? 'On' : 'Off'}</strong>
              <span className="tabular">
                {draftFilament.variableLayerHeights
                  ? `${schedule.initialLayerHeightMm.toFixed(2)} · ${schedule.earlyLayerHeightMm.toFixed(2)} · ${schedule.backingLayerHeightMm.toFixed(2)} mm`
                  : `${draftFilament.layerHeightMm.toFixed(2)} mm uniform`}
              </span>
            </button>
          </div>
        </div>

        <div className="calibration-grid">
          <section className="cal-panel">
            <div className="field-row" style={{ marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>
                1. {fgMeta.label} on {bgMeta.label}
              </h2>
              <span className={`cal-badge ${isActiveCalibrated ? 'ok' : ''}`}>
                {isActiveCalibrated ? 'Calibrated' : 'Default curve'}
              </span>
            </div>
            <p>
              {stepCount} steps ({fgMeta.label} Slot {fgMeta.slot} over {bgMeta.label} Slot {bgMeta.slot}). Opens centered on Plate 1 in Bambu Studio.
            </p>
            <div className="wedge-preview">
              {draftSteps.map((v, i) => {
                const c = Math.round(v * 255);
                return (
                  <div key={i} className="wedge-step">
                    <div className="wedge-pad" style={{ backgroundColor: `rgb(${c},${c},${c})` }} />
                    <span className="wedge-num tabular">{i}</span>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              className="btn btn-primary btn-full"
              onClick={handleDownloadSwatch}
              disabled={isGenerating}
            >
              <Download size={15} />
              <span>{isGenerating ? 'Generating...' : 'Download swatch .3MF'}</span>
            </button>

            <div style={{ marginTop: 14 }}>
              <div className="field-row" style={{ marginBottom: 6 }}>
                <span className="field-label">Active palettes (nearest color picked)</span>
                <span className="field-value tabular">{combinedPalette.length} tones</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 10 }}>
                {checklistKeys.map((key) => {
                  const { foreground: kFg, background: kBg } = parseRampPairKey(key);
                  const isChecked = activeRamps.includes(key);
                  const isSelected = key === activeKey;
                  const isCal = Boolean(editedPairs[key]);
                  return (
                    <div
                      key={key}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '5px 8px',
                        borderRadius: 5,
                        border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border-dark)'}`,
                        background: isSelected ? 'rgba(37,99,235,0.12)' : 'var(--bg-chrome)',
                        fontSize: 12,
                      }}
                    >
                      <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer', flex: 1 }}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          aria-label={`Include ${COLOR_META[kFg].label} on ${COLOR_META[kBg].label} in active palettes`}
                          onChange={() => toggleRampActive(key)}
                        />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            setForeground(kFg);
                            setBackground(kBg);
                          }}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            color: 'var(--text-light)',
                            fontSize: 12,
                            fontWeight: 500,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          {COLOR_META[kFg].label} on {COLOR_META[kBg].label}
                        </button>
                      </label>
                      <span className={`cal-badge ${isCal ? 'ok' : ''}`}>
                        {isCal ? 'Calibrated' : 'Default'}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="curve-strip" title="Merged active palettes sorted dark to light">
                {combinedPalette.map((t, idx) => {
                  const v = Math.round(t.brightness * 255);
                  return (
                    <div
                      key={idx}
                      className="curve-swatch"
                      title={`${t.layers}L ${COLOR_META[t.foreground].label} on ${COLOR_META[t.background].label} · ${Math.round(t.brightness * 100)}%`}
                      style={{ backgroundColor: `rgb(${v},${v},${v})` }}
                    />
                  );
                })}
              </div>
            </div>
          </section>

          <section className="cal-panel">
            <h2>2. Sample photo &amp; save</h2>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) loadPhotoFile(f);
                e.target.value = '';
              }}
            />
            <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="btn" onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} />
                <span>{photoImg ? 'Replace photo' : 'Upload or Ctrl+V photo'}</span>
              </button>
              {photoImg && (
                <button type="button" className="btn btn-primary" onClick={handleSampleFromPhoto}>
                  {useA4Ref ? 'Auto-calibrate vs A4' : 'Auto-sample'}
                </button>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={useA4Ref}
                  onChange={(e) => setUseA4Ref(e.target.checked)}
                />
                <span>White A4</span>
              </label>
            </div>

            {photoImg && useA4Ref && (
              <Field
                label="White paper sample offset"
                help={
                  <HelpTip
                    label="White paper sample offset"
                    text="Controls how far outside the printed swatch the sampler reads the white paper background to balance photo brightness."
                  />
                }
                value={`${Math.round(a4OffsetFrac * 100)}%`}
                style={{ marginBottom: 10 }}
                footer={
                  <div style={{ marginTop: 3, fontSize: 11.5, color: 'var(--text-muted)' }}>
                    Distance outside the swatch where white background paper is sampled for lighting balance.
                  </div>
                }
              >
                {(id) => (
                  <input
                    id={id}
                    type="range"
                    min={0.08}
                    max={0.38}
                    step={0.01}
                    value={a4OffsetFrac}
                    onChange={(e) => setA4OffsetFrac(Number(e.target.value))}
                  />
                )}
              </Field>
            )}

            {photoImg && (
              <div className="photo-sampler-wrap">
                <canvas
                  ref={photoCanvasRef}
                  onPointerDown={handlePhotoPointerDown}
                  onPointerMove={handlePhotoPointerMove}
                  onPointerUp={() => (draggingHandle.current = null)}
                  onPointerCancel={() => (draggingHandle.current = null)}
                  style={{ cursor: 'crosshair' }}
                />
              </div>
            )}

            <div className="steps-list">
              {draftSteps.map((val, i) => {
                const c = Math.round(val * 255);
                const zMm = schedule.detailZBoundaries[i] ?? 0;
                const stepId = `${stepsIdPrefix}-step-${i}`;
                return (
                  <div key={i} className="step-slider-row tabular">
                    <label
                      htmlFor={stepId}
                      style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap', cursor: 'pointer' }}
                    >
                      Step {i} · {zMm.toFixed(2)}mm
                    </label>
                    <div className="step-chip-color" style={{ backgroundColor: `rgb(${c},${c},${c})` }} />
                    <input
                      id={stepId}
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      aria-label={`Step ${i} (${zMm.toFixed(2)} mm) brightness`}
                      value={Math.round(val * 100)}
                      onChange={(e) => {
                        const next = Number(e.target.value) / 100;
                        const copy = [...draftSteps];
                        copy[i] = next;
                        setActiveDraft(copy, true);
                      }}
                    />
                    <span style={{ textAlign: 'right' }}>{Math.round(val * 100)}%</span>
                  </div>
                );
              })}
            </div>

            {(step1Dropped || saturatesEarly) && (
              <div
                style={{
                  fontSize: 12,
                  lineHeight: 1.45,
                  color: '#fcd34d',
                  background: 'rgba(245, 158, 11, 0.12)',
                  border: '1px solid rgba(245, 158, 11, 0.3)',
                  borderRadius: 6,
                  padding: '8px 10px',
                  marginBottom: 10,
                }}
              >
                {step1Dropped && (
                  <div>
                    <strong>Step 1 matches Step 0:</strong> First layer may have been sliced too thick. Re-download the swatch — first layer is locked to {schedule.initialLayerHeightMm.toFixed(2)} mm.
                  </div>
                )}
                {saturatesEarly && (
                  <div style={{ marginTop: step1Dropped ? 4 : 0 }}>
                    Saturates around <strong>Step {satIdx}</strong> ({satZ.toFixed(2)} mm).
                  </div>
                )}
              </div>
            )}

            <input
              ref={paletteInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportPaletteFile(f);
                e.target.value = '';
              }}
            />

            {savedPalettes.length > 0 && (() => {
              const matchedSaved = savedPalettes.find(
                (p) => p.name.trim().toLowerCase() === profileName.trim().toLowerCase()
              );
              const isDeleteArmed =
                Boolean(matchedSaved) && confirmDeletePalette === matchedSaved?.name;
              return (
                <Field label="Saved palettes" style={{ marginBottom: 8 }}>
                  {(id) => (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <select
                        id={id}
                        className="select"
                        value={matchedSaved ? matchedSaved.name : ''}
                        onChange={(e) => {
                          const match = savedPalettes.find((p) => p.name === e.target.value);
                          if (match) applyLoadedProfile(match);
                        }}
                      >
                        <option value="">Load saved palette…</option>
                        {savedPalettes.map((p) => (
                          <option key={p.name} value={p.name}>
                            {p.name} ({p.activeRamps?.length ?? 1} ramp{(p.activeRamps?.length ?? 1) === 1 ? '' : 's'})
                          </option>
                        ))}
                      </select>
                      {matchedSaved && !isDeleteArmed && (
                        <button
                          type="button"
                          className="btn"
                          title="Delete saved palette"
                          aria-label={`Delete saved palette ${matchedSaved.name}`}
                          onClick={() => setConfirmDeletePalette(matchedSaved.name)}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                      {matchedSaved && isDeleteArmed && (
                        <div className="inline-confirm-group">
                          <button
                            type="button"
                            className="btn btn-danger"
                            onClick={() => {
                              const targetName = matchedSaved.name;
                              const next = deleteSavedPalette(targetName);
                              setSavedPalettes(next);
                              setConfirmDeletePalette(null);
                              setStatusNotice({
                                severity: 'success',
                                message: `Deleted saved palette "${targetName}".`,
                              });
                            }}
                          >
                            Delete?
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => setConfirmDeletePalette(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </Field>
              );
            })()}

            <Field label="Palette name">
              {(id) => (
                <input
                  id={id}
                  className="input"
                  type="text"
                  value={profileName}
                  onChange={(e) => {
                    setProfileName(e.target.value);
                    setConfirmDeletePalette(null);
                  }}
                  placeholder="Palette name"
                />
              )}
            </Field>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
              <button type="button" className="btn btn-primary" onClick={handleSave} style={{ flex: 1 }}>
                <Save size={14} />
                <span>Save &amp; apply</span>
              </button>
              {!confirmResetArmed ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => setConfirmResetArmed(true)}
                >
                  <RotateCcw size={14} />
                  <span>Reset</span>
                </button>
              ) : (
                <div className="inline-confirm-group">
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={handleReset}
                  >
                    Confirm reset
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setConfirmResetArmed(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn" onClick={handleExportPaletteJson} style={{ flex: 1 }}>
                <FileJson size={14} />
                <span>Export .json</span>
              </button>
              <button type="button" className="btn" onClick={() => paletteInputRef.current?.click()} style={{ flex: 1 }}>
                <Upload size={14} />
                <span>Import .json</span>
              </button>
            </div>
            <StatusAlert
              status={statusNotice}
              onDismiss={() => setStatusNotice(null)}
              style={{ marginTop: 10 }}
            />
          </section>
        </div>
    </ModalDialog>
  );
}
