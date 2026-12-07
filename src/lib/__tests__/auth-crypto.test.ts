import assert from "node:assert/strict";
import test from "node:test";
import {
  decryptSecret,
  encryptSecret,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  maskApiKey,
  validateEmail,
  validatePassword,
  verifyPassword,
} from "../auth-crypto.ts";

test("hashPassword and verifyPassword use unique salts and reject wrong passwords", () => {
  const h1 = hashPassword("SuperSecret!2026");
  const h2 = hashPassword("SuperSecret!2026");
  assert.notEqual(h1, h2, "identical passwords must have distinct random salts");
  assert.ok(h1.startsWith("scrypt$"));
  assert.equal(verifyPassword("SuperSecret!2026", h1), true);
  assert.equal(verifyPassword("wrong-password", h1), false);
  assert.equal(verifyPassword("SuperSecret!2026", null), false);
  assert.equal(verifyPassword("SuperSecret!2026", "vault-only"), false);
});

test("encryptSecret / decryptSecret use AES-256-GCM with domain separation and tamper detection", () => {
  const prev = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = "unit-test-master-secret-at-least-32-chars-long";
  try {
    const raw = "e2b_1234567890abcdef_secret_key";
    const c1 = encryptSecret(raw, "e2b");
    const c2 = encryptSecret(raw, "e2b");
    assert.notEqual(c1, c2, "fresh random IV required per encryption");
    assert.equal(decryptSecret(c1, "e2b"), raw);
    // Domain separation: ciphertext encrypted for e2b must NOT decrypt under gdrive or vault
    assert.equal(decryptSecret(c1, "gdrive"), null);
    assert.equal(decryptSecret(c1, "vault"), null);
    // Tampering with auth tag or ciphertext fails closed
    const parts = c1.split("$");
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("AA") ? "BB" : "AA");
    assert.equal(decryptSecret(parts.join("$"), "e2b"), null);
  } finally {
    if (prev === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = prev;
  }
});

test("maskApiKey hides the secret interior while keeping recognizable prefix/suffix", () => {
  assert.equal(maskApiKey("e2b_1234567890abcdef7f9a"), "e2b_••••7f9a");
  assert.equal(maskApiKey("sk_live_abcdef9988"), "sk_••••9988");
  assert.equal(maskApiKey(""), "");
});

test("session tokens hash deterministically and email/password validation work", () => {
  const t1 = generateSessionToken();
  const t2 = generateSessionToken();
  assert.notEqual(t1, t2);
  assert.ok(t1.length >= 32);
  assert.equal(hashSessionToken(t1).length, 64);

  const okEmail = validateEmail("  Alex@Example.COM ");
  assert.equal(okEmail.ok, true);
  if (okEmail.ok) assert.equal(okEmail.email, "alex@example.com");
  assert.equal(validateEmail("not-an-email").ok, false);

  assert.equal(validatePassword("short").ok, false);
  assert.equal(validatePassword("valid-pass-123").ok, true);
});
