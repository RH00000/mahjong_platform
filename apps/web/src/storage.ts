/** Browser storage can refuse: blocked in the browser's settings (even naming it throws), or full. Then nothing is remembered, and the page works without it. */
const safe = (at: () => Storage) => {
  const attempt = <T>(f: () => T): T | null => {
    try {
      return f();
    } catch {
      return null;
    }
  };
  return {
    get: (k: string) => attempt(() => at().getItem(k)),
    set: (k: string, v: string) => void attempt(() => at().setItem(k, v)),
    remove: (k: string) => void attempt(() => at().removeItem(k)),
  };
};
export const local = safe(() => localStorage);
export const session = safe(() => sessionStorage);
