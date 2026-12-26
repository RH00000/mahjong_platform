import { HTTP_URL } from './config';
import { local } from './storage';

const KEY = 'mahjong.visited';

/** Phase 13: counts this browser as a visitor, once. The note is saved only after the server counted it, so a failed try is repeated next time. */
export const countVisit = () => {
  if (local.get(KEY)) return;
  fetch(`${HTTP_URL}/visits`, { method: 'POST' }).then((r) => { if (r.ok) local.set(KEY, '1'); }, () => {});
};
