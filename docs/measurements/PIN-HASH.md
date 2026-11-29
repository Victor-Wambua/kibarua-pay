# PIN hashing cost

PBKDF2-HMAC-SHA-256, 600,000 iterations (the OWASP guidance for this construction), 16-byte random salt, 256-bit output,
stored as `pbkdf2-sha256$iterations$salt$hash` so the cost can be raised later and old hashes still verify.

Measured with `node scripts/make-pin-hash.mjs 600000` on the build machine (Node 26, Apple silicon), five runs of one
derivation each: 47, 46, 46, 47, 47 ms. That is one login check. A Cloudflare Worker on the free plan has a 10 ms CPU
limit per request, so a Worker deployment (Pattern B) would need a lower iteration count or the paid plan; this is
noted in `docs/OPERATIONS.md`. In the browser demo the hash is computed by Web Crypto, off the main thread.

Not measured: the same derivation on a low-end phone. Treat it as unknown.
