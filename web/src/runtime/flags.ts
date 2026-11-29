/** Storage keys shared by the first screen and the lazily loaded demo engine. Kept here so the first screen imports nothing heavy. */
export const SESSION_KEY = 'kibarua-demo:session';
export const OFFLINE_KEY = 'kibarua-demo:offline';

/** Whether the visitor switched on "pretend there is no signal", or the browser itself says it is offline. */
export function isUnreachable(): boolean {
  try {
    return navigator.onLine === false || sessionStorage.getItem(OFFLINE_KEY) === '1';
  } catch {
    return navigator.onLine === false;
  }
}
