import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Toaster } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import './index.css';

// Lazy stations are separate chunks with build-specific names. After a deploy an already-open tab
// asks the server for names that no longer exist, which would leave a blank bench; reload instead.
let reloaded = false;
window.addEventListener('vite:preloadError', () => {
  if (reloaded) return;
  reloaded = true;
  window.location.reload();
});

// Cursor spotlight: glass surfaces light up under the pointer. One delegated listener for the whole
// app; each surface reads --mx/--my in its own CSS. Skipped on touch and for reduced motion.
const SPOT = '.kt-plate, .kt-spot, .mc-panel, .mc-stage-panel, .mc-ai, .mc-dropbar, .kt-quick, .kt-kpi, .kt-tl, .kt-cal, .kt-monitor, .mc-proof li';
if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
  let frame = 0;
  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse' || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const el = (e.target as Element | null)?.closest?.(SPOT) as HTMLElement | null;
        if (!el) return;
        const r = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${e.clientX - r.left}px`);
        el.style.setProperty('--my', `${e.clientY - r.top}px`);
      });
    },
    { passive: true }
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider delayDuration={350} skipDelayDuration={300}>
      <App />
      {/* Outside App on purpose: the toast that reports a station failing to load must not live
          inside the tree that just failed. */}
      <Toaster />
    </TooltipProvider>
  </StrictMode>,
);
