import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Copy, Sparkles, X } from 'lucide-react';
import {
  copyTextToClipboard,
  getAiPromptPresets,
  type AiPromptPresetId,
} from '../lib/aiPrompts';
import { ModalDialog } from './ModalDialog';

interface AiPromptModalProps {
  panelCount: number;
  onClose: () => void;
}

export function AiPromptModal({ panelCount, onClose }: AiPromptModalProps) {
  const titleId = useId();
  const presets = useMemo(() => getAiPromptPresets(panelCount), [panelCount]);
  const [copiedId, setCopiedId] = useState<AiPromptPresetId | null>(null);
  const [copyErrorId, setCopyErrorId] = useState<AiPromptPresetId | null>(null);
  const [liveStatus, setLiveStatus] = useState('');
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async (id: AiPromptPresetId, title: string, prompt: string) => {
    const ok = await copyTextToClipboard(prompt);
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }

    if (ok) {
      setCopyErrorId(null);
      setCopiedId(id);
      setLiveStatus(`Copied ${title} prompt to clipboard.`);
      resetTimerRef.current = window.setTimeout(() => {
        setCopiedId(null);
        resetTimerRef.current = null;
      }, 2200);
    } else {
      setCopiedId(null);
      setCopyErrorId(id);
      setLiveStatus(`Clipboard unavailable. Select and copy the ${title} prompt manually.`);
    }
  };

  return (
    <ModalDialog
      onClose={onClose}
      ariaLabelledBy={titleId}
      className="modal-sheet modal-compact"
    >
      <div className="modal-header">
        <div>
          <h2 id={titleId} className="modal-title-with-icon">
            <Sparkles size={17} aria-hidden="true" />
            <span>AI Art Prompts</span>
          </h2>
          <p>
            Tailored for your current{' '}
            <strong className="tabular">
              {panelCount === 1 ? '1-panel' : `${panelCount}-panel`}
            </strong>{' '}
            layout. Generate an image, then drop or paste (<code>Ctrl+V</code>) it onto the wall.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-icon"
          onClick={onClose}
          aria-label="Close AI prompts"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="prompt-preset-list">
        {presets.map((preset) => {
          const isCopied = copiedId === preset.id;
          const hasError = copyErrorId === preset.id;
          return (
            <section key={preset.id} className="prompt-card">
              <div className="prompt-card-head">
                <div>
                  <h3>{preset.title}</h3>
                  <p>{preset.subtitle}</p>
                </div>
                <button
                  type="button"
                  className={`btn ${isCopied ? 'btn-copied' : 'btn-primary'}`}
                  onClick={() => void handleCopy(preset.id, preset.title, preset.prompt)}
                >
                  {isCopied ? (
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
              <pre className="prompt-code-box">{preset.prompt}</pre>
              {hasError && (
                <p className="prompt-copy-fallback" role="alert">
                  Clipboard access is blocked in this browser. Select the prompt text above and press{' '}
                  <code>Ctrl+C</code>.
                </p>
              )}
            </section>
          );
        })}
      </div>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveStatus}
      </div>
    </ModalDialog>
  );
}
