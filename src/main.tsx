import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initPanelsWasm } from './lib/wasm/panelsWasm';
import './index.css';

const mount = () => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
};

initPanelsWasm().catch(() => false).finally(mount);
