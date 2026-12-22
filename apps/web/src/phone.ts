import { useSyncExternalStore } from 'react';

/**
 * Phase 14: a touch screen under 500px on its short side. The screen's own size, not the window's: a page wider than
 * the phone makes the browser zoom out and report a bigger window. tokens.css has the same query.
 */
const query = matchMedia('(pointer: coarse) and (max-device-width: 499px), (pointer: coarse) and (max-device-height: 499px)');
const subscribe = (on: () => void) => {
  query.addEventListener('change', on);
  return () => query.removeEventListener('change', on);
};
export const usePhone = () => useSyncExternalStore(subscribe, () => query.matches);
