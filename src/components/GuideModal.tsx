import { useId, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { ModalDialog } from './ModalDialog';

interface GuideModalProps {
  onClose: () => void;
  onOpenCalibration: () => void;
  onStartFresh?: () => void;
  onStartWithPresets?: () => void;
  initialStep?: number;
}

interface WizardStep {
  readonly id: string;
  readonly shortLabel: string;
  readonly title: string;
  readonly subtitle: string;
  readonly details?: readonly string[];
}

const WIZARD_STEPS: readonly WizardStep[] = [
  {
    id: 'choose-path',
    shortLabel: 'Start',
    title: 'Choose how to start',
    subtitle: 'Start with your art, presets, or custom calibration.',
  },
  {
    id: 'orientation-layers',
    shortLabel: 'Orientation',
    title: 'Orientation & layers',
    subtitle: 'Set print orientation and layer heights in the Print tab.',
    details: [
      'Face-down (AMS): smooth flat PEI front.',
      'Face-up: tactile 3D layered relief.',
      'Optional: enable Mid-Gray (Slot 3) for smoother midtones.',
    ],
  },
  {
    id: 'print-swatches',
    shortLabel: 'Swatches',
    title: 'Print calibration swatches',
    subtitle: 'Print physical ramp swatches with your exact spools.',
    details: [
      '2-color: print White on Black.',
      '3-color (with Gray): print all 6 pairs — White on Gray, Gray on Black, White on Black, Gray on White, Black on White, Black on Gray.',
    ],
  },
  {
    id: 'photo-sample',
    shortLabel: 'Sample',
    title: 'Photo-sample on White A4 paper',
    subtitle: 'Photograph each swatch flat on white A4 paper under even light.',
    details: [
      'Paste (Ctrl+V) or upload the photo in Calibrate filament.',
      'Drag the endpoints across the ramp and click Auto-calibrate vs A4.',
    ],
  },
  {
    id: 'activate-export',
    shortLabel: 'Export',
    title: 'Save palette & export',
    subtitle: 'Apply your measured palette and export ready-to-slice plates.',
    details: [
      'Enable calibrated ramps in Active palettes, name your profile, and click Save & apply.',
      'Frame your art across Wall, Crop, Plates, and 3D views, then click Export .3MF.',
    ],
  },
];

function clampStep(step: number): number {
  return Math.max(0, Math.min(WIZARD_STEPS.length - 1, Math.round(step)));
}

export function GuideModal({
  onClose,
  onOpenCalibration,
  onStartFresh,
  onStartWithPresets,
  initialStep = 0,
}: GuideModalProps) {
  const titleId = useId();
  const [stepIndex, setStepIndex] = useState(() => clampStep(initialStep));

  const totalSteps = WIZARD_STEPS.length;
  const currentStep = WIZARD_STEPS[stepIndex];
  const isFirstStep = stepIndex === 0;
  const isLastStep = stepIndex === totalSteps - 1;

  const goToStep = (next: number) => {
    setStepIndex(clampStep(next));
  };

  return (
    <ModalDialog
      onClose={onClose}
      ariaLabelledBy={titleId}
      className="modal-sheet modal-wizard"
    >
      <div className="modal-header">
        <div>
          <h2 id={titleId} className="modal-title-with-icon">
            <BookOpen size={17} aria-hidden="true" />
            <span>Panel Guide</span>
          </h2>
          <p className="guide-progress-label tabular">
            Step {stepIndex + 1} of {totalSteps} — {currentStep.title}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-icon"
          onClick={onClose}
          aria-label="Close guide"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <nav aria-label="Guide progress" className="guide-stepper-nav">
        <ol className="guide-stepper">
          {WIZARD_STEPS.map((step, index) => {
            const isCurrent = index === stepIndex;
            const isCompleted = index < stepIndex;
            return (
              <li key={step.id} className="guide-stepper-item">
                <button
                  type="button"
                  className={`guide-stepper-btn${isCurrent ? ' is-current' : ''}${isCompleted ? ' is-completed' : ''}`}
                  aria-current={isCurrent ? 'step' : undefined}
                  title={`Step ${index + 1} of ${totalSteps}: ${step.title}`}
                  onClick={() => goToStep(index)}
                >
                  <span className="guide-stepper-dot tabular" aria-hidden="true">
                    {isCompleted ? <Check size={12} /> : index + 1}
                  </span>
                  <span className="sr-only">
                    Step {index + 1} of {totalSteps}:{' '}
                  </span>
                  <span className="guide-stepper-text">{step.shortLabel}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      <div className="guide-stage">
        {isFirstStep ? (
          <div className="guide-path-section">
            <p className="guide-stage-subtitle">{currentStep.subtitle}</p>
            <div className="guide-path-grid">
              <button
                type="button"
                className="guide-path-card"
                onClick={() => {
                  if (onStartFresh) {
                    onStartFresh();
                  } else {
                    onClose();
                  }
                }}
              >
                <span className="guide-path-icon" aria-hidden="true">
                  <Upload size={18} />
                </span>
                <span className="guide-path-body">
                  <span className="guide-path-title">Upload your own image</span>
                  <span className="guide-path-desc">
                    Clear the sample and upload or paste (Ctrl+V) your artwork.
                  </span>
                </span>
                <ArrowRight size={15} className="guide-path-arrow" aria-hidden="true" />
              </button>

              <button
                type="button"
                className="guide-path-card"
                onClick={() => {
                  if (onStartWithPresets) {
                    onStartWithPresets();
                  } else {
                    onClose();
                  }
                }}
              >
                <span className="guide-path-icon" aria-hidden="true">
                  <Sparkles size={18} />
                </span>
                <span className="guide-path-body">
                  <span className="guide-path-title">Start with presets</span>
                  <span className="guide-path-desc">
                    Use the Standard White PLA preset to frame and export right away.
                  </span>
                </span>
                <ArrowRight size={15} className="guide-path-arrow" aria-hidden="true" />
              </button>

              <button
                type="button"
                className="guide-path-card is-emphasized"
                onClick={() => goToStep(1)}
              >
                <span className="guide-path-icon" aria-hidden="true">
                  <SlidersHorizontal size={18} />
                </span>
                <span className="guide-path-body">
                  <span className="guide-path-title">Calibrate your filament</span>
                  <span className="guide-path-desc">
                    Print swatches and photo-sample your exact spools in 4 steps.
                  </span>
                </span>
                <ArrowRight size={15} className="guide-path-arrow" aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : (
          <section className="guide-step-card" aria-label={`Step ${stepIndex + 1}: ${currentStep.title}`}>
            <div className="guide-step-card-head">
              <span className="guide-step-badge tabular">
                Step {stepIndex + 1} / {totalSteps}
              </span>
              <h3>{currentStep.title}</h3>
              <p className="guide-step-card-sub">{currentStep.subtitle}</p>
            </div>
            {currentStep.details && currentStep.details.length > 0 && (
              <ul className="guide-step-bullets">
                {currentStep.details.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      <div className="guide-footer">
        <div className="guide-footer-left">
          {!isFirstStep && (
            <button
              type="button"
              className="btn"
              onClick={() => goToStep(stepIndex - 1)}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Back</span>
            </button>
          )}
        </div>

        <div className="guide-footer-right">
          {!isFirstStep && (
            <button
              type="button"
              className={`btn ${isLastStep ? 'btn-primary' : ''}`}
              onClick={onOpenCalibration}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>Calibrate filament</span>
            </button>
          )}

          {!isFirstStep && !isLastStep && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => goToStep(stepIndex + 1)}
            >
              <span>Next</span>
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          )}

          {(isFirstStep || isLastStep) && (
            <button type="button" className="btn" onClick={onClose}>
              <span>{isLastStep ? 'Done' : 'Close'}</span>
            </button>
          )}
        </div>
      </div>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        Step {stepIndex + 1} of {totalSteps}: {currentStep.title}
      </div>
    </ModalDialog>
  );
}
