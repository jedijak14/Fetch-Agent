import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const SCRYPT_KEYLEN = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const g = globalThis as typeof globalThis & {
  __fetchAgentMasterSecret?: Buffer;
};

export function hasConfiguredAuthSecret(): boolean {
  return Boolean(process.env.AUTH_SECRET?.trim() && process.env.AUTH_SECRET.trim().length >= 16);
}

/**
 * Resolves the 32-byte master secret used to derive AES-256-GCM subkeys.
 * - Production: set `AUTH_SECRET` (>= 32 chars) in environment variables.
 * - Local dev: auto-generates & persists `.data/auth.secret` (mode 0600, gitignored).
 */
export function getMasterSecret(): Buffer {
  const envSecret = process.env.AUTH_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return createHash("sha256").update(`fetch-agent:env:${envSecret}`).digest();
  }
  if (g.__fetchAgentMasterSecret) return g.__fetchAgentMasterSecret;

  const candidates = [
    process.env.FETCH_AGENT_DATA_DIR
      ? path.join(process.env.FETCH_AGENT_DATA_DIR, "auth.secret")
      : path.join(process.cwd(), ".data", "auth.secret"),
    "/tmp/fetch-agent-auth.secret",
  ];

  for (const file of candidates) {
    try {
      const existing = readFileSync(/*turbopackIgnore: true*/ file, "utf-8").trim();
      if (existing.length >= 32) {
        const buf = createHash("sha256").update(`fetch-agent:file:${existing}`).digest();
        g.__fetchAgentMasterSecret = buf;
        return buf;
      }
    } catch {
      /* not yet created */
    }
  }

  const generated = randomBytes(32).toString("hex");
  for (const file of candidates) {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, generated, { encoding: "utf-8", mode: 0o600 });
      try {
        chmodSync(file, 0o600);
      } catch {
        /* ignore on filesystems without chmod */
      }
      break;
    } catch {
      /* try next candidate */
    }
  }

  const buf = createHash("sha256").update(`fetch-agent:file:${generated}`).digest();
  g.__fetchAgentMasterSecret = buf;
  return buf;
}

function deriveKey(purpose: "e2b" | "gdrive" | "vault"): Buffer {
  return createHash("sha256")
    .update(getMasterSecret())
    .update(`:purpose:${purpose}:v1`)
    .digest();
}

export function encryptSecret(plaintext: string, purpose: "e2b" | "gdrive" | "vault"): string {
  const key = deriveKey(purpose);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1$${iv.toString("base64url")}$${tag.toString("base64url")}$${enc.toString("base64url")}`;
}

export function decryptSecret(
  encoded: string | null | undefined,
  purpose: "e2b" | "gdrive" | "vault",
): string | null {
  if (!encoded || typeof encoded !== "string") return null;
  const parts = encoded.split("$");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ct = Buffer.from(parts[3], "base64url");
    if (iv.length !== 12 || tag.length !== 16) return null;
    const key = deriveKey(purpose);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const out = Buffer.concat([decipher.update(ct), decipher.final()]);
    return out.toString("utf8");
  } catch {
    return null;
  }
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

// Precomputed dummy hash so missing-user logins perform equal scrypt work.
const DUMMY_SALT = Buffer.from("00112233445566778899aabbccddeeff", "hex");

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) {
    scryptSync(password || "x", DUMMY_SALT, SCRYPT_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    });
    return false;
  }
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  try {
    const salt = Buffer.from(parts[1], "hex");
    const expected = Buffer.from(parts[2], "hex");
    if (salt.length < 8 || expected.length !== SCRYPT_KEYLEN) return false;
    const actual = scryptSync(password, salt, SCRYPT_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    });
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function maskApiKey(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  if (t.length <= 8) return "••••" + t.slice(-2);
  const prefix = t.startsWith("e2b_") ? "e2b_" : t.slice(0, 3);
  return `${prefix}••••${t.slice(-4)}`;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateEmail(raw: string): { ok: true; email: string } | { ok: false; error: string } {
  const email = normalizeEmail(raw);
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  return { ok: true, email };
}

export function validatePassword(raw: string): { ok: true } | { ok: false; error: string } {
  if (typeof raw !== "string" || raw.length < 8) {
    return { ok: false, error: "Password must be at least 8 characters long." };
  }
  if (raw.length > 128) {
    return { ok: false, error: "Password must be 128 characters or fewer." };
  }
  return { ok: true };
}
