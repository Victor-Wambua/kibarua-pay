export interface Config {
  /** Secret for the keyed hash of phone numbers. Set from the host's secrets in a real deployment. */
  phoneHashKey: string;
  /** PBKDF2 iterations for new PIN hashes. */
  pbkdf2Iterations: number;
  /** Sessions end after this long without activity (shared phones). */
  idleTimeoutMs: number;
  /** A session never lasts longer than this. */
  sessionTtlMs: number;
  /** Demo only: show the demo accounts and PIN on the sign-in page. */
  demo: boolean;
}

export const DEFAULT_CONFIG: Config = {
  phoneHashKey: '',
  pbkdf2Iterations: 600_000,
  idleTimeoutMs: 15 * 60_000,
  sessionTtlMs: 12 * 60 * 60_000,
  demo: false,
};
