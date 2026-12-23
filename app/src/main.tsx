// Must stay the FIRST import: on the phone it installs the Tauri IPC stand-in
// before any module captures `'__TAURI_INTERNALS__' in window` (src/phone/shim.ts).
import './phone/shim';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { installErrorReporting } from './state/errorReport';
import { loadBoot } from './state/recovery';
import './styles.css';

// Root boundary (0.9.14): until now only the Marketplace overlay was guarded,
// so a throw anywhere else unmounted the whole tree — the "window goes
// black" failure. Now the failure is legible (surface + stack, Reload
// button) and the crash log records the same detail (state/errorReport.ts).
installErrorReporting();
// Safe mode has to be known before any tile mounts.
void loadBoot().then(() => ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary surface="2ndMonitor" allowReload>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
));
