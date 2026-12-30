import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { AppErrorBoundary } from './components/AppErrorBoundary.tsx';
import App from './App.tsx';
import './index.css';

// Show a visible message if an uncaught error happens before React renders.
function showBootError(message: string) {
  const root = document.getElementById('root');
  if (!root || root.childElementCount > 0) return;
  root.innerHTML = '';
  const box = document.createElement('div');
  box.style.cssText =
    'min-height:100vh;display:flex;align-items:center;justify-content:center;background:#08090c;color:#fca5a5;padding:24px;font-family:ui-monospace,monospace;font-size:13px;white-space:pre-wrap;word-break:break-word;';
  box.textContent = `E.D.I.T.H. failed to start:\n${message}`;
  root.appendChild(box);
}

window.addEventListener('error', (event) => {
  showBootError(event.error?.message || event.message || 'Unknown startup error');
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  showBootError(reason?.message || String(reason || 'Unhandled promise rejection'));
});

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root mount element #root not found in index.html');
}

createRoot(rootEl).render(
  <AppErrorBoundary>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </AppErrorBoundary>,
);
