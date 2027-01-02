import { useId } from 'react';
import { BookOpen, SlidersHorizontal, X } from 'lucide-react';
import { ModalDialog } from './ModalDialog';

interface GuideModalProps {
  onClose: () => void;
  onOpenCalibration: () => void;
}

const GUIDE_STEPS: ReadonlyArray<{ title: string; body: string }> = [
  {
    title: 'Orientation & layers',
    body: 'Open the Print tab to choose Face-down · Smooth PEI (AMS) or Face-up · Layered relief, adjust Layer heights, and optionally enable Add mid-gray filament (Slot 3).',
  },
  {
    title: 'Print calibration swatches',
    body: 'For 2-color prints, download and print White on Black. For 3-color prints with Mid-Gray, print any or all 6 pairs: White on Gray, Gray on Black, White on Black, Gray on White, Black on White, and Black on Gray.',
  },
  {
    title: 'Photo-sample on White A4 paper',
    body: 'Rest each printed swatch flat on white A4 paper, paste (Ctrl+V) or upload the photo in Calibrate filament, drag the two endpoints across the ramp, and click Auto-calibrate vs A4.',
  },
  {
    title: 'Activate palettes & save',
    body: 'Check the calibrated ramps you want in Active palettes, enter a Palette name, and click Save & apply so Panel maps artwork across your exact printable tones.',
  },
  {
    title: 'Frame, preview & export',
    body: 'Refine layout and framing across Wall, Crop panels, Plates, and 3D views, then click Export .3MF in the top bar to open ready-to-slice plates.',
  },
];

export function GuideModal({ onClose, onOpenCalibration }: GuideModalProps) {
  const titleId = useId();

  return (
    <ModalDialog
      onClose={onClose}
      ariaLabelledBy={titleId}
      className="modal-sheet modal-compact"
    >
      <div className="modal-header">
        <div>
          <h2 id={titleId} className="modal-title-with-icon">
            <BookOpen size={17} aria-hidden="true" />
            <span>Panel Workflow &amp; Calibration Guide</span>
          </h2>
          <p>
            Follow these five steps to calibrate your filaments and export multi-panel 3D wall art.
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

      <ol className="guide-steps">
        {GUIDE_STEPS.map((step, index) => (
          <li key={step.title} className="guide-step-item">
            <span className="guide-step-num tabular" aria-hidden="true">
              {index + 1}
            </span>
            <div className="guide-step-content">
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </div>
          </li>
        ))}
      </ol>

      <div className="guide-footer">
        <button type="button" className="btn btn-primary" onClick={onOpenCalibration}>
          <SlidersHorizontal size={14} aria-hidden="true" />
          <span>Calibrate filament</span>
        </button>
        <button type="button" className="btn" onClick={onClose}>
          <span>Close</span>
        </button>
      </div>
    </ModalDialog>
  );
}
