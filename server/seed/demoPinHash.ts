/**
 * The demo accounts share one public PIN (shown on the sign-in page, because every account and every number in the demo
 * is invented). Only its hash is stored here, so start-up does not spend a second hashing it. Produced by
 * `node scripts/make-pin-hash.mjs`.
 */
export const DEMO_PIN_HASH =
  'pbkdf2-sha256$600000$c01df494463deb7f475fe0a2ffc74297$eb7792a520cd82af54bc0282ff2c10296b58c8d19a09e4ee61dc530754260084';
