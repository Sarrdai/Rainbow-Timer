import { SystemBars } from '@capacitor/core';
import { isNativePlatform } from './platform-utils';

/** Browsers that drop out of fullscreen this soon after entering don't really support it */
const REJECT_MS = 500;

// Safari before 16.4 only knows the prefixed API; Safari on the iPhone has none for pages
type WebkitDocument = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
type WebkitElement = HTMLElement & { webkitRequestFullscreen?: () => void };

let wanted = false;
let enteredAt = 0;

const fullscreenElement = () => document.fullscreenElement ?? (document as WebkitDocument).webkitFullscreenElement ?? null;

async function exitWebFullscreen() {
  if (!fullscreenElement()) return;
  if (document.exitFullscreen) await document.exitFullscreen();
  else (document as WebkitDocument).webkitExitFullscreen?.();
}

/**
 * Hides the browser or system bars. Must be called from a user gesture.
 * Fails soft: where fullscreen is not available the bars simply stay.
 */
export async function enterFullscreen(): Promise<void> {
  wanted = true;
  try {
    if (isNativePlatform()) {
      // Capacitor's Android WebView rejects the web API, the system bars are controlled natively
      await SystemBars.hide();
      return;
    }
    const root = document.documentElement as WebkitElement;
    if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' });
    else root.webkitRequestFullscreen?.();
    // Left again while the request was still pending
    if (!wanted) await exitWebFullscreen();
  } catch (error) {
    console.warn('Fullscreen is not available:', error);
  }
}

export async function exitFullscreen(): Promise<void> {
  wanted = false;
  try {
    if (isNativePlatform()) await SystemBars.show();
    else await exitWebFullscreen();
  } catch (error) {
    console.warn('Error leaving fullscreen:', error);
  }
}

/** Calls back when the user leaves fullscreen by other means: back gesture or Escape. */
export function onFullscreenExit(callback: () => void): () => void {
  const onChange = () => {
    if (fullscreenElement()) enteredAt = performance.now();
    else if (wanted && performance.now() - enteredAt > REJECT_MS) callback();
  };
  // Without browser fullscreen, Escape reaches the page
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape' && wanted) callback(); };
  document.addEventListener('fullscreenchange', onChange);
  document.addEventListener('webkitfullscreenchange', onChange);
  document.addEventListener('keydown', onKeyDown);
  return () => {
    document.removeEventListener('fullscreenchange', onChange);
    document.removeEventListener('webkitfullscreenchange', onChange);
    document.removeEventListener('keydown', onKeyDown);
  };
}
