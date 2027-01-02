import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Copy, Sparkles, X } from 'lucide-react';
import {
  AI_COMPOSITION_OPTIONS,
  AI_CONTRAST_OPTIONS,
  AI_STYLE_OPTIONS,
  buildAiPrompt,
  copyTextToClipboard,
  DEFAULT_AI_PROMPT_OPTIONS,
  describeAiPromptPreview,
  type AiPromptCompositionId,
  type AiPromptContrastId,
  type AiPromptOption,
  type AiPromptStyleId,
} from '../lib/aiPrompts';
import { ModalDialog } from './ModalDialog';

interface AiPromptModalProps {
  panelCount: number;
  onClose: () => void;
}

const PREVIEW_STAGGER = [0, 7, -6, 3, 7, 0];

interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

function computePreviewPanels(panelCount: number): PanelRect[] {
  const count = Math.max(1, Math.min(12, Math.round(panelCount)));
  const viewW = 560;
  const maxStripW = 496;
  const gap = count <= 4 ? 12 : count <= 8 ? 8 : 5;
  const panelW = Math.min(92, (maxStripW - (count - 1) * gap) / count);
  const totalW = count * panelW + (count - 1) * gap;
  const startX = (viewW - totalW) / 2;
  const panelH = 104;
  const baseY = 20;

  return Array.from({ length: count }, (_, i) => {
    const stagger = count >= 3 ? PREVIEW_STAGGER[i % PREVIEW_STAGGER.length] : 0;
    const x = startX + i * (panelW + gap);
    const y = baseY + stagger;
    return {
      x,
      y,
      w: panelW,
      h: panelH,
      cx: x + panelW / 2,
      cy: y + panelH / 2,
    };
  });
}

function getContrastPalette(contrast: AiPromptContrastId): {
  bg: string;
  mid: string;
  midSoft: string;
  accent: string;
  glowOpacity: number;
} {
  switch (contrast) {
    case 'high-contrast-2tone':
      return {
        bg: '#050608',
        mid: '#15171c',
        midSoft: '#2b2f38',
        accent: '#ffffff',
        glowOpacity: 0.22,
      };
    case 'sculpted-midgray':
      return {
        bg: '#111318',
        mid: '#646a78',
        midSoft: '#9aa1b0',
        accent: '#f4f6fa',
        glowOpacity: 0.36,
      };
    case 'luminous-dark-key':
      return {
        bg: '#030406',
        mid: '#1d2028',
        midSoft: '#454a57',
        accent: '#ffffff',
        glowOpacity: 0.52,
      };
    default: {
      const _exhaustive: never = contrast;
      return _exhaustive;
    }
  }
}

interface PanelStripPreviewProps {
  panelCount: number;
  composition: AiPromptCompositionId;
  style: AiPromptStyleId;
  contrast: AiPromptContrastId;
  ariaLabel: string;
}

function PanelStripPreview({
  panelCount,
  composition,
  style,
  contrast,
  ariaLabel,
}: PanelStripPreviewProps) {
  const uid = useId().replace(/:/g, '');
  const clipId = `panel-clip-${uid}`;
  const bgGradId = `panel-bg-${uid}`;
  const glowGradId = `panel-glow-${uid}`;
  const panels = useMemo(() => computePreviewPanels(panelCount), [panelCount]);
  const palette = getContrastPalette(contrast);

  return (
    <div className="prompt-preview-frame">
      <svg
        className="prompt-preview-svg"
        viewBox="0 0 560 144"
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          <clipPath id={clipId}>
            {panels.map((p, idx) => (
              <rect key={idx} x={p.x} y={p.y} width={p.w} height={p.h} rx={2.5} />
            ))}
          </clipPath>
          <linearGradient id={bgGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={palette.bg} />
            <stop
              offset="52%"
              stopColor={contrast === 'sculpted-midgray' ? '#2c303a' : palette.bg}
            />
            <stop offset="100%" stopColor={palette.bg} />
          </linearGradient>
          <radialGradient id={glowGradId} cx="50%" cy="46%" r="54%">
            <stop offset="0%" stopColor={palette.accent} stopOpacity={palette.glowOpacity} />
            <stop offset="55%" stopColor={palette.midSoft} stopOpacity={palette.glowOpacity * 0.35} />
            <stop offset="100%" stopColor={palette.bg} stopOpacity={0} />
          </radialGradient>
        </defs>

        {/* Subtle wall backdrop */}
        <rect x="0" y="0" width="560" height="144" fill="#0b0c10" rx="8" />

        {/* Clipped multi-panel artwork preview */}
        <g clipPath={`url(#${clipId})`}>
          <rect x="0" y="0" width="560" height="144" fill={`url(#${bgGradId})`} />
          <rect x="0" y="0" width="560" height="144" fill={`url(#${glowGradId})`} />

          {/* Visual Style layer */}
          {style === 'chiaroscuro' && (
            <g>
              <circle cx="280" cy="64" r="56" fill={palette.mid} opacity={contrast === 'high-contrast-2tone' ? 0.3 : 0.65} />
              <circle cx="280" cy="64" r="44" fill="none" stroke={palette.accent} strokeWidth="1.6" opacity="0.72" />
              <ellipse cx="165" cy="94" rx="70" ry="28" fill={palette.midSoft} opacity="0.22" />
              <ellipse cx="395" cy="52" rx="64" ry="26" fill={palette.midSoft} opacity="0.2" />
            </g>
          )}

          {style === 'architectural' && (
            <g>
              <path
                d="M 40 120 L 140 24 L 220 24 L 120 120 Z M 240 124 L 350 18 L 415 18 L 305 124 Z"
                fill={palette.midSoft}
                opacity={contrast === 'high-contrast-2tone' ? 0.28 : 0.34}
              />
              <line x1="20" y1="42" x2="540" y2="42" stroke={palette.accent} strokeWidth="0.9" opacity="0.45" />
              <line x1="20" y1="102" x2="540" y2="102" stroke={palette.midSoft} strokeWidth="0.8" opacity="0.55" />
              <rect x="190" y="28" width="44" height="92" fill={palette.mid} opacity="0.55" />
              <rect x="330" y="42" width="52" height="80" fill={palette.mid} opacity="0.45" />
            </g>
          )}

          {style === 'botanical-ink' && (
            <g fill="none" strokeLinecap="round">
              <path
                d="M 35 122 C 110 88, 155 40, 245 48 C 325 54, 375 104, 465 62 C 495 48, 515 36, 535 32"
                stroke={palette.midSoft}
                strokeWidth="3.2"
                opacity="0.65"
              />
              <path
                d="M 145 78 C 122 52, 134 32, 165 34 C 162 56, 156 68, 145 78 Z"
                fill={palette.midSoft}
                opacity="0.5"
              />
              <path
                d="M 285 62 C 272 34, 294 20, 322 28 C 314 48, 302 58, 285 62 Z"
                fill={palette.accent}
                opacity="0.55"
              />
              <path
                d="M 412 80 C 394 56, 412 36, 444 40 C 436 60, 426 72, 412 80 Z"
                fill={palette.midSoft}
                opacity="0.55"
              />
            </g>
          )}

          {style === 'brutalist' && (
            <g>
              <polygon points="30,132 130,28 210,132" fill={palette.mid} opacity="0.85" />
              <polygon points="175,132 285,18 395,132" fill={palette.midSoft} opacity={contrast === 'high-contrast-2tone' ? 0.52 : 0.72} />
              <polygon points="340,132 445,32 535,132" fill={palette.mid} opacity="0.8" />
              <polygon points="285,18 340,132 285,132" fill={palette.accent} opacity="0.62" />
            </g>
          )}

          {style === 'woodcut' && (
            <g stroke={palette.midSoft} strokeWidth="1" opacity="0.55">
              {Array.from({ length: 12 }, (_, idx) => {
                const y = 20 + idx * 10;
                return (
                  <path
                    key={idx}
                    d={`M 20 ${y} Q 150 ${y - 7}, 280 ${y} T 540 ${y}`}
                    fill="none"
                  />
                );
              })}
            </g>
          )}

          {/* Composition Flow hero layer */}
          {composition === 'continuous-thread' && (
            <g fill="none" strokeLinecap="round">
              <path
                d="M 16 86 C 96 34, 176 116, 280 68 C 378 22, 456 106, 544 54"
                stroke={palette.accent}
                strokeWidth="7"
                opacity="0.22"
              />
              <path
                d="M 16 86 C 96 34, 176 116, 280 68 C 378 22, 456 106, 544 54"
                stroke={palette.accent}
                strokeWidth="2.4"
                opacity="0.96"
              />
              <circle cx="152" cy="76" r="3.6" fill={palette.accent} />
              <circle cx="280" cy="68" r="4.5" fill={palette.accent} />
              <circle cx="412" cy="66" r="3.6" fill={palette.accent} />
            </g>
          )}

          {composition === 'panoramic-horizon' && (
            <g>
              <path
                d="M 16 96 Q 110 58, 196 82 T 372 68 T 544 86 L 544 140 L 16 140 Z"
                fill={palette.mid}
                opacity="0.88"
              />
              <path
                d="M 16 96 Q 110 58, 196 82 T 372 68 T 544 86"
                fill="none"
                stroke={palette.accent}
                strokeWidth="2.4"
                opacity="0.94"
              />
              <path
                d="M 16 112 Q 145 86, 278 102 T 544 98 L 544 140 L 16 140 Z"
                fill={palette.bg}
                opacity="0.72"
              />
            </g>
          )}

          {composition === 'rhythmic-columns' && (
            <g>
              <line
                x1="20"
                y1="74"
                x2="540"
                y2="74"
                stroke={palette.midSoft}
                strokeWidth="1"
                strokeDasharray="4 4"
                opacity="0.45"
              />
              {panels.map((p, idx) => {
                const r = Math.max(5, Math.min(13, p.w * 0.24));
                const archTop = p.y + 18;
                const archBottom = p.y + p.h - 14;
                return (
                  <g key={idx}>
                    <rect
                      x={p.cx - r}
                      y={archTop}
                      width={r * 2}
                      height={archBottom - archTop}
                      rx={r}
                      fill={palette.mid}
                      stroke={palette.accent}
                      strokeWidth="1.5"
                      opacity="0.9"
                    />
                    <circle cx={p.cx} cy={archTop + r + 4} r={Math.max(2.6, r * 0.36)} fill={palette.accent} />
                  </g>
                );
              })}
            </g>
          )}
        </g>

        {/* Crisp panel outlines */}
        {panels.map((p, idx) => (
          <rect
            key={idx}
            x={p.x}
            y={p.y}
            width={p.w}
            height={p.h}
            rx={2.5}
            fill="none"
            stroke="rgba(255, 255, 255, 0.24)"
            strokeWidth="1"
          />
        ))}
      </svg>
    </div>
  );
}

interface ChipRadioGroupProps<T extends string> {
  label: string;
  options: readonly AiPromptOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

function ChipRadioGroup<T extends string>({
  label,
  options,
  value,
  onChange,
}: ChipRadioGroupProps<T>) {
  const labelId = useId();
  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.id === value)
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (index + 1) % options.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (index - 1 + options.length) % options.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = options.length - 1;
    }

    if (nextIdx === null) return;
    e.preventDefault();
    onChange(options[nextIdx].id);
    const group = e.currentTarget.closest('[role="radiogroup"]');
    const radios = group?.querySelectorAll<HTMLElement>('[role="radio"]');
    radios?.[nextIdx]?.focus();
  };

  return (
    <div className="prompt-control-group">
      <div id={labelId} className="prompt-group-label">
        {label}
      </div>
      <div className="prompt-chip-group" role="radiogroup" aria-labelledby={labelId}>
        {options.map((opt, idx) => {
          const isSelected = opt.id === value;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              tabIndex={idx === selectedIndex ? 0 : -1}
              className={`prompt-chip${isSelected ? ' is-selected' : ''}`}
              title={opt.shortDesc}
              onClick={() => onChange(opt.id)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function AiPromptModal({ panelCount, onClose }: AiPromptModalProps) {
  const titleId = useId();
  const subjectId = useId();

  const [composition, setComposition] = useState<AiPromptCompositionId>(
    DEFAULT_AI_PROMPT_OPTIONS.composition
  );
  const [style, setStyle] = useState<AiPromptStyleId>(DEFAULT_AI_PROMPT_OPTIONS.style);
  const [contrast, setContrast] = useState<AiPromptContrastId>(DEFAULT_AI_PROMPT_OPTIONS.contrast);
  const [subject, setSubject] = useState('');

  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [liveStatus, setLiveStatus] = useState('');
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const assembledPrompt = useMemo(
    () =>
      buildAiPrompt({
        panelCount,
        composition,
        style,
        contrast,
        subject,
      }),
    [panelCount, composition, style, contrast, subject]
  );

  const previewLabel = useMemo(
    () =>
      describeAiPromptPreview({
        panelCount,
        composition,
        style,
        contrast,
        subject,
      }),
    [panelCount, composition, style, contrast, subject]
  );

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(assembledPrompt);
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }

    if (ok) {
      setCopyError(false);
      setCopied(true);
      setLiveStatus('Copied custom AI art prompt to clipboard.');
      resetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        resetTimerRef.current = null;
      }, 2200);
    } else {
      setCopied(false);
      setCopyError(true);
      setLiveStatus('Clipboard unavailable. Select and copy the prompt manually.');
    }
  };

  return (
    <ModalDialog
      onClose={onClose}
      ariaLabelledBy={titleId}
      className="modal-sheet modal-builder"
    >
      <div className="modal-header">
        <div>
          <h2 id={titleId} className="modal-title-with-icon">
            <Sparkles size={17} aria-hidden="true" />
            <span>AI Art Prompt Builder</span>
          </h2>
          <p>
            Tailored for your current{' '}
            <strong className="tabular">
              {panelCount === 1 ? '1-panel' : `${panelCount}-panel`}
            </strong>{' '}
            layout. Mix styles below, copy the prompt, then drop or paste (<code>Ctrl+V</code>)
            the generated image onto the wall.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-icon"
          onClick={onClose}
          aria-label="Close AI prompt builder"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="prompt-builder-body">
        <PanelStripPreview
          panelCount={panelCount}
          composition={composition}
          style={style}
          contrast={contrast}
          ariaLabel={previewLabel}
        />

        <div className="prompt-controls-stack">
          <ChipRadioGroup
            label="Composition Flow"
            options={AI_COMPOSITION_OPTIONS}
            value={composition}
            onChange={setComposition}
          />
          <ChipRadioGroup
            label="Visual Style"
            options={AI_STYLE_OPTIONS}
            value={style}
            onChange={setStyle}
          />
          <ChipRadioGroup
            label="Contrast & Tones"
            options={AI_CONTRAST_OPTIONS}
            value={contrast}
            onChange={setContrast}
          />

          <div className="prompt-control-group">
            <label htmlFor={subjectId} className="prompt-group-label">
              Subject / Motif (optional)
            </label>
            <div className="prompt-subject-row">
              <input
                id={subjectId}
                type="text"
                className="prompt-subject-input"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="e.g. mountain ridge, koi fish, origami cranes..."
              />
              {subject.length > 0 && (
                <button
                  type="button"
                  className="btn btn-icon prompt-subject-clear"
                  onClick={() => setSubject('')}
                  aria-label="Clear subject"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>

        <section className="prompt-card" aria-label="Assembled AI prompt">
          <div className="prompt-card-head">
            <div>
              <h3>Live Assembled Prompt</h3>
              <p>Updates automatically as you toggle composition, style, contrast, or subject.</p>
            </div>
            <button
              type="button"
              className={`btn ${copied ? 'btn-copied' : 'btn-primary'}`}
              onClick={() => void handleCopy()}
            >
              {copied ? (
                <>
                  <Check size={14} aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy size={14} aria-hidden="true" />
                  <span>Copy prompt</span>
                </>
              )}
            </button>
          </div>
          <pre className="prompt-code-box">{assembledPrompt}</pre>
          {copyError && (
            <p className="prompt-copy-fallback" role="alert">
              Clipboard access is blocked in this browser. Select the prompt text above and press{' '}
              <code>Ctrl+C</code>.
            </p>
          )}
        </section>
      </div>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveStatus}
      </div>
    </ModalDialog>
  );
}
