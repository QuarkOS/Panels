import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary, ErrorFallbackCard } from './components/ErrorBoundary';
import { clearCalibrationProfile } from './lib/calibration';
import { clearWorkspaceDraft } from './lib/workspaceStorage';
import { initPanelsWasm } from './lib/wasm/panelsWasm';
import './index.css';

function Root() {
  const [resetKey, setResetKey] = useState(0);

  return (
    <ErrorBoundary
      resetKeys={[resetKey]}
      fallback={({ reset }) => (
        <ErrorFallbackCard
          variant="root"
          title="PanelForge ran into an unexpected error"
          description="Something went wrong while rendering the studio. You can reload the page or reset back to the sample project."
          primaryLabel="Reload App"
          onPrimary={() => window.location.reload()}
          secondaryLabel="Reset to Sample Project"
          onSecondary={() => {
            try {
              clearCalibrationProfile();
            } catch {
              // Ignore storage errors during crash recovery
            }
            clearWorkspaceDraft()
              .catch(() => undefined)
              .finally(() => {
                setResetKey((k) => k + 1);
                reset();
              });
          }}
        />
      )}
    >
      <App key={resetKey} />
    </ErrorBoundary>
  );
}

const mount = () => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Root />
    </StrictMode>
  );
};

initPanelsWasm().catch(() => false).finally(mount);
