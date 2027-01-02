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
  readonly actionSummary?: string;
  readonly details?: readonly string[];
}

const WIZARD_STEPS: readonly WizardStep[] = [
  {
    id: 'choose-path',
    shortLabel: 'Start',
    title: 'Choose how to start',
    subtitle: 'Pick the fastest starting path for your multi-panel 3D wall art.',
  },
  {
    id: 'orientation-layers',
    shortLabel: 'Orientation',
    title: 'Orientation & layers',
    subtitle: 'Configure how your filament layers stack in the Print tab.',
    actionSummary:
      'Open the Print tab to choose Face-down Smooth PEI (AMS) or Face-up Layered relief, adjust Layer heights, and optionally enable Mid-Gray Filament (Slot 3).',
    details: [
      'Face-down · Smooth PEI (AMS) delivers a satin flat front face with flush multi-color layers.',
      'Face-up · Layered relief builds tactile 3D surface depth from bottom to top.',
      'Enable Mid-Gray Filament (Slot 3) for smoother midtone transitions across 3 filaments.',
    ],
  },
  {
    id: 'print-swatches',
    shortLabel: 'Swatches',
    title: 'Print calibration swatches',
    subtitle: 'Print physical ramp swatches with your exact spools and nozzle.',
    actionSummary:
      'Download and print the calibration swatches for your filament setup so Panel can measure real translucency.',
    details: [
      '2-color (Black & White): print White on Black.',
      '3-color with Mid-Gray: print all 6 pairs — White on Gray, Gray on Black, White on Black, Gray on White, Black on White, and Black on Gray.',
    ],
  },
  {
    id: 'photo-sample',
    shortLabel: 'Sample',
    title: 'Photo-sample on White A4 paper',
    subtitle: 'Capture your printed swatches under even light for accurate tone mapping.',
    actionSummary:
      'Rest each swatch flat on white A4 paper, paste (Ctrl+V) or upload the photo in Calibrate filament, drag the two endpoints across the ramp, and click Auto-calibrate vs A4.',
    details: [
      'White A4 paper gives Panel a neutral reflectance reference so lighting stays consistent.',
      'Drag the start and end handles cleanly across the stepped ramp before running Auto-calibrate vs A4.',
    ],
  },
  {
    id: 'activate-export',
    shortLabel: 'Export',
    title: 'Activate palettes, save & export',
    subtitle: 'Lock in your measured palette and export ready-to-slice plates.',
    actionSummary:
      'Check the calibrated ramps in Active palettes, enter a profile name, click Save & apply, then frame your artwork and click Export .3MF.',
    details: [
      'Enable every calibrated ramp pair you want Panel to use in Active palettes.',
      'Refine framing across Wall, Crop panels, Plates, and 3D views before clicking Export .3MF in the top bar.',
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
            <span>Panel Workflow &amp; Calibration Guide</span>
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
                  <span className="guide-path-title">
                    Start with nothing (blank / upload your own)
                  </span>
                  <span className="guide-path-desc">
                    Clear the sample artwork and open the image picker so you can upload or paste
                    (Ctrl+V) your own image immediately.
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
                  <span className="guide-path-title">Start with our presets &amp; calibrations</span>
                  <span className="guide-path-desc">
                    Apply our ready-to-print Standard White PLA preset &amp; curve so you can frame,
                    preview, and export right away without calibrating.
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
                  <span className="guide-path-title">Calibrate yourself</span>
                  <span className="guide-path-desc">
                    Walk step-by-step through orientation, printing calibration swatches, A4
                    photo-sampling, and saving your custom filament palette.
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
            {currentStep.actionSummary && (
              <p className="guide-step-action">{currentStep.actionSummary}</p>
            )}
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
