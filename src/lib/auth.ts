import { hasDatabaseUrl } from "@/db/index";
import {
  decryptUserE2bKey,
  decryptUserGdriveToken,
  getSessionUser,
  sanitizeDefaults,
  upsertEphemeralVaultUser,
} from "@/db/accounts";
import type { Job, User } from "@/db/schema";
import { decryptSecret, encryptSecret, hasConfiguredAuthSecret } from "@/lib/auth-crypto";
import { parseJsonSafe, type AccountDefaults, type AuthStorageInfo } from "@/lib/client-types";

export const SESSION_COOKIE = "fa_session";
export const VAULT_COOKIE = "fa_vault";
const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60; // 30 days
const MAX_VAULT_COOKIE_CHARS = 3400; // safely below 4KB per-cookie browser limit

export type RequestAuth = {
  user: User;
  e2bApiKey: string;
  gdriveToken: string;
  source: "session" | "vault";
};

type VaultPayload = {
  v: 1;
  id: string;
  email: string;
  displayName: string;
  e2bApiKey: string;
  e2bApiKeyHint: string | null;
  gdriveToken: string;
  defaults: AccountDefaults;
  createdAt: string;
  exp: number;
};

export function isServerlessEphemeral(): boolean {
  return Boolean(process.env.VERCEL && !hasDatabaseUrl());
}

export function getAuthStorageInfo(): AuthStorageInfo {
  return {
    backend: hasDatabaseUrl() ? "postgres" : "local",
    serverlessEphemeral: isServerlessEphemeral(),
  };
}

export function shouldUseVaultCookie(): boolean {
  // Only mirror encrypted credentials into an HttpOnly vault cookie on Vercel when no Postgres DB
  // is connected yet AND a persistent AUTH_SECRET is configured (so restarts decrypt cleanly).
  return isServerlessEphemeral() && hasConfiguredAuthSecret();
}

export function parseCookieHeader(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

export function isHttpsRequest(req: Request): boolean {
  const fwd = req.headers.get("x-forwarded-proto");
  if (fwd) return fwd.split(",")[0].trim().toLowerCase() === "https";
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return Boolean(process.env.VERCEL);
  }
}

function formatCookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${
    secure ? "; Secure" : ""
  }`;
}

export function buildVaultCookieValue(user: User): string | null {
  const e2bApiKey = decryptUserE2bKey(user);
  const gdriveToken = decryptUserGdriveToken(user);
  const defaults = sanitizeDefaults(parseJsonSafe<Partial<AccountDefaults>>(user.defaultsJson));
  const base: VaultPayload = {
    v: 1,
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    e2bApiKey,
    e2bApiKeyHint: user.e2bApiKeyHint ?? null,
    gdriveToken,
    defaults,
    createdAt: user.createdAt.toISOString(),
    exp: Date.now() + SESSION_MAX_AGE_SEC * 1000,
  };
  let encoded = encryptSecret(JSON.stringify(base), "vault");
  if (encoded.length > MAX_VAULT_COOKIE_CHARS && base.gdriveToken) {
    // Keep E2B key + account profile even if a Google OAuth token JSON is large
    encoded = encryptSecret(JSON.stringify({ ...base, gdriveToken: "" }), "vault");
  }
  if (encoded.length > MAX_VAULT_COOKIE_CHARS) return null;
  return encoded;
}

export function appendAuthCookies(
  headers: Headers,
  req: Request,
  user: User,
  sessionToken?: string,
): void {
  const secure = isHttpsRequest(req);
  if (sessionToken) {
    headers.append("set-cookie", formatCookie(SESSION_COOKIE, sessionToken, SESSION_MAX_AGE_SEC, secure));
  }
  if (shouldUseVaultCookie()) {
    const vaultVal = buildVaultCookieValue(user);
    if (vaultVal) {
      headers.append("set-cookie", formatCookie(VAULT_COOKIE, vaultVal, SESSION_MAX_AGE_SEC, secure));
    }
  }
}

export function appendClearAuthCookies(headers: Headers, req: Request): void {
  const secure = isHttpsRequest(req);
  headers.append("set-cookie", formatCookie(SESSION_COOKIE, "", 0, secure));
  headers.append("set-cookie", formatCookie(VAULT_COOKIE, "", 0, secure));
}

export async function getRequestAuth(req: Request): Promise<RequestAuth | null> {
  const cookieHeader = req.headers.get("cookie");
  const sessionToken = parseCookieHeader(cookieHeader, SESSION_COOKIE);
  if (sessionToken) {
    const user = await getSessionUser(sessionToken);
    if (user) {
      return {
        user,
        e2bApiKey: decryptUserE2bKey(user),
        gdriveToken: decryptUserGdriveToken(user),
        source: "session",
      };
    }
  }

  // Fallback for cold Vercel Lambdas without Postgres: decrypt HttpOnly AES-256-GCM vault cookie
  if (shouldUseVaultCookie()) {
    const rawVault = parseCookieHeader(cookieHeader, VAULT_COOKIE);
    const decrypted = decryptSecret(rawVault, "vault");
    if (decrypted) {
      const payload = parseJsonSafe<VaultPayload>(decrypted);
      if (
        payload &&
        payload.v === 1 &&
        typeof payload.id === "string" &&
        typeof payload.email === "string" &&
        typeof payload.exp === "number" &&
        payload.exp > Date.now()
      ) {
        const user = await upsertEphemeralVaultUser({
          id: payload.id,
          email: payload.email,
          displayName: payload.displayName || "User",
          e2bApiKey: typeof payload.e2bApiKey === "string" ? payload.e2bApiKey : "",
          e2bApiKeyHint: payload.e2bApiKeyHint ?? null,
          gdriveToken: typeof payload.gdriveToken === "string" ? payload.gdriveToken : "",
          defaults: sanitizeDefaults(payload.defaults),
          createdAt: payload.createdAt || new Date().toISOString(),
        });
        return {
          user,
          e2bApiKey: decryptUserE2bKey(user),
          gdriveToken: decryptUserGdriveToken(user),
          source: "vault",
        };
      }
    }
  }

  return null;
}

/**
 * Resolves the effective E2B API key & Google Drive token for any API call:
 * explicit request value overrides; otherwise falls back to the signed-in account's encrypted vault.
 */
export async function resolveEffectiveCredentials(
  req: Request,
  suppliedApiKey?: unknown,
  suppliedGdriveToken?: unknown,
): Promise<{
  apiKey: string;
  gdriveToken: string;
  auth: RequestAuth | null;
}> {
  const auth = await getRequestAuth(req);
  const reqKey = typeof suppliedApiKey === "string" ? suppliedApiKey.trim() : "";
  const reqGd = typeof suppliedGdriveToken === "string" ? suppliedGdriveToken.trim() : "";
  return {
    apiKey: reqKey || auth?.e2bApiKey || "",
    gdriveToken: reqGd || auth?.gdriveToken || "",
    auth,
  };
}

/**
 * Prevents one account from accessing or controlling another account's sandbox job.
 * Unowned guest jobs (userId === null) remain accessible for backward compatibility & guest flows.
 */
export function canAccessJob(job: Pick<Job, "userId">, auth: RequestAuth | null): boolean {
  if (!job.userId) return true;
  return Boolean(auth && auth.user.id === job.userId);
}

// ---------------------------------------------------------------------------
// Simple in-memory rate limiter for auth endpoints (per IP, sliding window)
// ---------------------------------------------------------------------------

const gRate = globalThis as typeof globalThis & {
  __fetchAgentAuthRate?: Map<string, number[]>;
};

export function checkAuthRateLimit(req: Request, bucket: string, maxRequests = 20, windowMs = 10 * 60_000): boolean {
  if (!gRate.__fetchAgentAuthRate) gRate.__fetchAgentAuthRate = new Map();
  const fwd = req.headers.get("x-forwarded-for");
  const ip = fwd ? fwd.split(",")[0].trim() : req.headers.get("x-real-ip") ?? "local";
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const cutoff = now - windowMs;
  const arr = (gRate.__fetchAgentAuthRate.get(key) ?? []).filter((t) => t > cutoff);
  if (arr.length >= maxRequests) {
    gRate.__fetchAgentAuthRate.set(key, arr);
    return false;
  }
  arr.push(now);
  gRate.__fetchAgentAuthRate.set(key, arr);
  if (gRate.__fetchAgentAuthRate.size > 5000) {
    // Keep memory bounded
    for (const [k, v] of gRate.__fetchAgentAuthRate) {
      if (v.length === 0 || v[v.length - 1] <= cutoff) gRate.__fetchAgentAuthRate.delete(k);
    }
  }
  return true;
}
