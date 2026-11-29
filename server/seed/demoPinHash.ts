/**
 * The demo accounts share one public PIN (shown on the sign-in page, because every account and every number in the demo
 * is invented). Only its hash is stored here, so start-up does not spend a second hashing it. Produced by
 * `node scripts/make-pin-hash.mjs`.
 */
export const DEMO_PIN_HASH =
  'pbkdf2-sha256$600000$bec56b03db9f4298770d548d1c0db96c$f1455bbbbbdbcc13bfcf951c396724c3fe5c8da9911ed91d6e082d0eb0854641';
