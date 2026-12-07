import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, lt } from "drizzle-orm";
import { ensurePgSchema, getDb, hasDatabaseUrl } from "./index";
import { chats, jobs, sessions, users, type Chat, type User } from "./schema";
import {
  decryptSecret,
  encryptSecret,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  maskApiKey,
  normalizeEmail,
  verifyPassword,
} from "@/lib/auth-crypto";
import {
  parseJsonSafe,
  type AccountDefaults,
  type ChatSummary,
  type ChatThread,
  type ClientUser,
} from "@/lib/client-types";

export const DEFAULT_ACCOUNT_DEFAULTS: AccountDefaults = {
  endlessMode: true,
  windowMinutes: 58,
  concurrency: 3,
};

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_CHATS_PER_USER = 100;
const MAX_CHAT_JSON_BYTES = 1_500_000; // 1.5 MB per chat thread
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SerializedLocalUser = {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  e2bApiKeyEnc: string | null;
  e2bApiKeyHint: string | null;
  gdriveTokenEnc: string | null;
  hasGdriveToken: boolean;
  defaultsJson: string | null;
  createdAt: string;
  updatedAt: string;
};

type SerializedLocalSession = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
};

type SerializedLocalChat = {
  id: string;
  userId: string;
  title: string;
  preview: string | null;
  activeJobId: string | null;
  messageCount: number;
  messagesJson: string;
  createdAt: string;
  updatedAt: string;
};

type LocalAccountsState = {
  users: Record<string, SerializedLocalUser>;
  sessions: Record<string, SerializedLocalSession>;
  chats: Record<string, SerializedLocalChat>;
};

const g = globalThis as typeof globalThis & {
  __fetchAgentAccountsCache?: LocalAccountsState;
  __fetchAgentAccountsLock?: Promise<void>;
  __fetchAgentAccountsPath?: string;
};

function resolveAccountsFile(): string {
  if (g.__fetchAgentAccountsPath) return g.__fetchAgentAccountsPath;
  const preferred = process.env.FETCH_AGENT_DATA_DIR
    ? path.join(process.env.FETCH_AGENT_DATA_DIR, "accounts.json")
    : path.join(process.cwd(), ".data", "accounts.json");
  g.__fetchAgentAccountsPath = preferred;
  return preferred;
}

async function withAccountsLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = g.__fetchAgentAccountsLock ?? Promise.resolve();
  let release!: () => void;
  g.__fetchAgentAccountsLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function loadLocalAccounts(): Promise<LocalAccountsState> {
  if (g.__fetchAgentAccountsCache) return g.__fetchAgentAccountsCache;
  const file = resolveAccountsFile();
  try {
    const raw = await readFile(file, "utf-8");
    const parsed = JSON.parse(raw) as Partial<LocalAccountsState>;
    if (parsed && typeof parsed === "object") {
      const normalized: LocalAccountsState = {
        users: parsed.users && typeof parsed.users === "object" ? parsed.users : {},
        sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
        chats: parsed.chats && typeof parsed.chats === "object" ? parsed.chats : {},
      };
      g.__fetchAgentAccountsCache = normalized;
      return normalized;
    }
  } catch {
    /* fresh store */
  }
  const empty: LocalAccountsState = { users: {}, sessions: {}, chats: {} };
  g.__fetchAgentAccountsCache = empty;
  return empty;
}

async function saveLocalAccounts(state: LocalAccountsState): Promise<void> {
  let file = resolveAccountsFile();
  const payload = JSON.stringify(state);
  try {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, payload, { encoding: "utf-8", mode: 0o600 });
    await rename(tmp, file);
  } catch {
    file = "/tmp/fetch-agent-accounts.json";
    g.__fetchAgentAccountsPath = file;
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, payload, { encoding: "utf-8", mode: 0o600 });
    await rename(tmp, file);
  }
}

function toUserRecord(s: SerializedLocalUser): User {
  return {
    ...s,
    createdAt: new Date(s.createdAt),
    updatedAt: new Date(s.updatedAt),
  };
}

function toChatRecord(s: SerializedLocalChat): Chat {
  return {
    ...s,
    createdAt: new Date(s.createdAt),
    updatedAt: new Date(s.updatedAt),
  };
}

export function sanitizeDefaults(raw: unknown): AccountDefaults {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_ACCOUNT_DEFAULTS };
  const r = raw as Partial<AccountDefaults>;
  return {
    endlessMode: typeof r.endlessMode === "boolean" ? r.endlessMode : true,
    windowMinutes:
      typeof r.windowMinutes === "number" && Number.isFinite(r.windowMinutes)
        ? Math.min(Math.max(Math.round(r.windowMinutes), 5), 1440)
        : 58,
    concurrency:
      typeof r.concurrency === "number" && Number.isFinite(r.concurrency)
        ? Math.min(Math.max(Math.round(r.concurrency), 1), 6)
        : 3,
  };
}

export function serializeClientUser(user: User): ClientUser {
  const parsedDefaults = parseJsonSafe<Partial<AccountDefaults>>(user.defaultsJson);
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    hasE2bApiKey: Boolean(user.e2bApiKeyEnc),
    e2bApiKeyHint: user.e2bApiKeyHint ?? null,
    hasGdriveToken: Boolean(user.hasGdriveToken && user.gdriveTokenEnc),
    defaults: sanitizeDefaults(parsedDefaults),
    createdAt: user.createdAt.toISOString(),
  };
}

export function decryptUserE2bKey(user: User): string {
  return decryptSecret(user.e2bApiKeyEnc, "e2b") ?? "";
}

export function decryptUserGdriveToken(user: User): string {
  return decryptSecret(user.gdriveTokenEnc, "gdrive") ?? "";
}

export function serializeChatSummary(chat: Chat): ChatSummary {
  return {
    id: chat.id,
    title: chat.title,
    preview: chat.preview ?? null,
    activeJobId: chat.activeJobId ?? null,
    messageCount: chat.messageCount,
    createdAt: chat.createdAt.toISOString(),
    updatedAt: chat.updatedAt.toISOString(),
  };
}

export function serializeChatThread(chat: Chat): ChatThread {
  const parsed = parseJsonSafe<unknown[]>(chat.messagesJson);
  return {
    ...serializeChatSummary(chat),
    messages: Array.isArray(parsed) ? parsed : [],
  };
}

export async function createUser(input: {
  email: string;
  password: string;
  displayName?: string;
  e2bApiKey?: string;
  gdriveToken?: string;
  defaults?: Partial<AccountDefaults>;
}): Promise<{ ok: true; user: User } | { ok: false; error: string; status: number }> {
  const email = normalizeEmail(input.email);
  const rawName = (input.displayName ?? "").trim().replace(/\s+/g, " ").slice(0, 64);
  const displayName = rawName || email.split("@")[0].slice(0, 48) || "User";
  const passwordHash = hashPassword(input.password);
  const trimmedKey = (input.e2bApiKey ?? "").trim();
  const e2bApiKeyEnc = trimmedKey ? encryptSecret(trimmedKey, "e2b") : null;
  const e2bApiKeyHint = trimmedKey ? maskApiKey(trimmedKey) : null;
  const trimmedGd = (input.gdriveToken ?? "").trim();
  const gdriveTokenEnc = trimmedGd ? encryptSecret(trimmedGd, "gdrive") : null;
  const hasGdriveToken = Boolean(gdriveTokenEnc);
  const defaultsJson = JSON.stringify(sanitizeDefaults(input.defaults));

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const db = getDb();
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
      return { ok: false, error: "An account with that email already exists.", status: 409 };
    }
    try {
      const [row] = await db
        .insert(users)
        .values({
          email,
          displayName,
          passwordHash,
          e2bApiKeyEnc,
          e2bApiKeyHint,
          gdriveTokenEnc,
          hasGdriveToken,
          defaultsJson,
        })
        .returning();
      return { ok: true, user: row };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/unique|duplicate/i.test(msg)) {
        return { ok: false, error: "An account with that email already exists.", status: 409 };
      }
      throw err;
    }
  }

  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const dup = Object.values(state.users).find((u) => u.email === email);
    if (dup) {
      return { ok: false, error: "An account with that email already exists.", status: 409 };
    }
    const now = new Date().toISOString();
    const id = randomUUID();
    const rec: SerializedLocalUser = {
      id,
      email,
      displayName,
      passwordHash,
      e2bApiKeyEnc,
      e2bApiKeyHint,
      gdriveTokenEnc,
      hasGdriveToken,
      defaultsJson,
      createdAt: now,
      updatedAt: now,
    };
    state.users[id] = rec;
    await saveLocalAccounts(state);
    return { ok: true, user: toUserRecord(rec) };
  });
}

export async function authenticateUser(emailRaw: string, password: string): Promise<User | null> {
  const email = normalizeEmail(emailRaw);
  let user: User | null = null;
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const [row] = await getDb().select().from(users).where(eq(users.email, email)).limit(1);
    user = row ?? null;
  } else {
    user = await withAccountsLock(async () => {
      const state = await loadLocalAccounts();
      const found = Object.values(state.users).find((u) => u.email === email);
      return found ? toUserRecord(found) : null;
    });
  }

  const valid = verifyPassword(password, user?.passwordHash ?? null);
  return valid && user ? user : null;
}

export async function getUserById(id: string): Promise<User | null> {
  if (!UUID_RE.test(id)) return null;
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const [row] = await getDb().select().from(users).where(eq(users.id, id)).limit(1);
    return row ?? null;
  }
  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const u = state.users[id];
    return u ? toUserRecord(u) : null;
  });
}

/**
 * Rehydrates a local-only shadow user record from a verified encrypted serverless vault cookie
 * when running on ephemeral Vercel Lambdas without Postgres. Never called when DATABASE_URL is set.
 */
export async function upsertEphemeralVaultUser(snap: {
  id: string;
  email: string;
  displayName: string;
  e2bApiKey: string;
  e2bApiKeyHint: string | null;
  gdriveToken: string;
  defaults: AccountDefaults;
  createdAt: string;
}): Promise<User> {
  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const existing = state.users[snap.id];
    if (existing) return toUserRecord(existing);
    const now = new Date().toISOString();
    const rec: SerializedLocalUser = {
      id: snap.id,
      email: normalizeEmail(snap.email),
      displayName: snap.displayName || "User",
      // Non-matchable placeholder hash (only session vault can access until Postgres is attached)
      passwordHash: "vault-only",
      e2bApiKeyEnc: snap.e2bApiKey ? encryptSecret(snap.e2bApiKey, "e2b") : null,
      e2bApiKeyHint: snap.e2bApiKey ? maskApiKey(snap.e2bApiKey) : snap.e2bApiKeyHint,
      gdriveTokenEnc: snap.gdriveToken ? encryptSecret(snap.gdriveToken, "gdrive") : null,
      hasGdriveToken: Boolean(snap.gdriveToken),
      defaultsJson: JSON.stringify(sanitizeDefaults(snap.defaults)),
      createdAt: snap.createdAt || now,
      updatedAt: now,
    };
    state.users[snap.id] = rec;
    await saveLocalAccounts(state);
    return toUserRecord(rec);
  });
}

export async function updateUserProfile(
  userId: string,
  patch: {
    displayName?: string;
    defaults?: Partial<AccountDefaults>;
    e2bApiKey?: string | null; // undefined = untouched, null/"" = clear, non-empty = save encrypted
    gdriveToken?: string | null;
  },
): Promise<User | null> {
  if (!UUID_RE.test(userId)) return null;

  const updates: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
  if (patch.displayName !== undefined) {
    const cleaned = patch.displayName.trim().replace(/\s+/g, " ").slice(0, 64);
    if (cleaned) updates.displayName = cleaned;
  }
  if (patch.defaults !== undefined) {
    updates.defaultsJson = JSON.stringify(sanitizeDefaults(patch.defaults));
  }
  if (patch.e2bApiKey !== undefined) {
    const k = typeof patch.e2bApiKey === "string" ? patch.e2bApiKey.trim() : "";
    updates.e2bApiKeyEnc = k ? encryptSecret(k, "e2b") : null;
    updates.e2bApiKeyHint = k ? maskApiKey(k) : null;
  }
  if (patch.gdriveToken !== undefined) {
    const t = typeof patch.gdriveToken === "string" ? patch.gdriveToken.trim() : "";
    updates.gdriveTokenEnc = t ? encryptSecret(t, "gdrive") : null;
    updates.hasGdriveToken = Boolean(t);
  }

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const [row] = await getDb()
      .update(users)
      .set(updates)
      .where(eq(users.id, userId))
      .returning();
    return row ?? null;
  }

  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const existing = state.users[userId];
    if (!existing) return null;
    if (updates.displayName !== undefined) existing.displayName = updates.displayName;
    if (updates.defaultsJson !== undefined) existing.defaultsJson = updates.defaultsJson;
    if (updates.e2bApiKeyEnc !== undefined) existing.e2bApiKeyEnc = updates.e2bApiKeyEnc;
    if (updates.e2bApiKeyHint !== undefined) existing.e2bApiKeyHint = updates.e2bApiKeyHint;
    if (updates.gdriveTokenEnc !== undefined) existing.gdriveTokenEnc = updates.gdriveTokenEnc;
    if (updates.hasGdriveToken !== undefined) existing.hasGdriveToken = updates.hasGdriveToken;
    existing.updatedAt = new Date().toISOString();
    await saveLocalAccounts(state);
    return toUserRecord(existing);
  });
}

export async function updateUserPassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await getUserById(userId);
  if (!user) return { ok: false, error: "Account not found." };
  if (user.passwordHash === "vault-only") {
    return {
      ok: false,
      error: "Connect a Postgres DATABASE_URL to change passwords permanently across serverless restarts.",
    };
  }
  if (!verifyPassword(currentPassword, user.passwordHash)) {
    return { ok: false, error: "Current password is incorrect." };
  }
  const nextHash = hashPassword(newPassword);

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    await getDb()
      .update(users)
      .set({ passwordHash: nextHash, updatedAt: new Date() })
      .where(eq(users.id, userId));
    return { ok: true };
  }

  await withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    if (state.users[userId]) {
      state.users[userId].passwordHash = nextHash;
      state.users[userId].updatedAt = new Date().toISOString();
      await saveLocalAccounts(state);
    }
  });
  return { ok: true };
}

export async function deleteUserAccount(userId: string): Promise<void> {
  if (!UUID_RE.test(userId)) return;
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const db = getDb();
    await db.delete(jobs).where(eq(jobs.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
    return;
  }
  await withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    delete state.users[userId];
    for (const [sid, s] of Object.entries(state.sessions)) {
      if (s.userId === userId) delete state.sessions[sid];
    }
    for (const [cid, c] of Object.entries(state.chats)) {
      if (c.userId === userId) delete state.chats[cid];
    }
    await saveLocalAccounts(state);
  });
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const db = getDb();
    // Opportunistically prune expired sessions for this user
    await db
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, new Date())))
      .catch(() => undefined);
    await db.insert(sessions).values({ userId, tokenHash, expiresAt });
    return { token, expiresAt };
  }

  await withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const nowMs = Date.now();
    for (const [k, s] of Object.entries(state.sessions)) {
      if (Date.parse(s.expiresAt) <= nowMs) delete state.sessions[k];
    }
    const id = randomUUID();
    state.sessions[tokenHash] = {
      id,
      userId,
      tokenHash,
      expiresAt: expiresAt.toISOString(),
      createdAt: new Date(nowMs).toISOString(),
    };
    await saveLocalAccounts(state);
  });
  return { token, expiresAt };
}

export async function getSessionUser(token: string | null | undefined): Promise<User | null> {
  if (!token || token.length < 16) return null;
  const tokenHash = hashSessionToken(token);

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const db = getDb();
    const [sess] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, tokenHash))
      .limit(1);
    if (!sess) return null;
    if (sess.expiresAt.getTime() <= Date.now()) {
      await db.delete(sessions).where(eq(sessions.id, sess.id)).catch(() => undefined);
      return null;
    }
    const [u] = await db.select().from(users).where(eq(users.id, sess.userId)).limit(1);
    return u ?? null;
  }

  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const sess = state.sessions[tokenHash];
    if (!sess) return null;
    if (Date.parse(sess.expiresAt) <= Date.now()) {
      delete state.sessions[tokenHash];
      await saveLocalAccounts(state);
      return null;
    }
    const u = state.users[sess.userId];
    return u ? toUserRecord(u) : null;
  });
}

export async function deleteSession(token: string | null | undefined): Promise<void> {
  if (!token) return;
  const tokenHash = hashSessionToken(token);

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    await getDb().delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    return;
  }

  await withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    if (state.sessions[tokenHash]) {
      delete state.sessions[tokenHash];
      await saveLocalAccounts(state);
    }
  });
}

// ---------------------------------------------------------------------------
// Saved Chats
// ---------------------------------------------------------------------------

function sanitizeMessagesForStorage(messages: unknown[]): {
  json: string;
  count: number;
  preview: string | null;
} {
  // Drop transient "scanning" spinner messages before persisting
  const filtered = messages.filter((m) => {
    if (!m || typeof m !== "object") return false;
    const rec = m as Record<string, unknown>;
    return rec.kind !== "scanning";
  });

  // Extract a crisp short preview from the last meaningful message
  let preview: string | null = null;
  for (let i = filtered.length - 1; i >= 0; i--) {
    const rec = filtered[i] as Record<string, unknown>;
    if (rec.role === "user") {
      const txt =
        typeof rec.collapsedSummary === "string" && rec.collapsedSummary
          ? rec.collapsedSummary
          : typeof rec.text === "string"
            ? rec.text
            : "";
      if (txt.trim()) {
        preview = txt.trim().replace(/\s+/g, " ").slice(0, 120);
        break;
      }
    } else if (rec.kind === "text" && typeof rec.body === "string" && rec.body.trim()) {
      preview = rec.body.replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
      break;
    } else if (rec.kind === "links" && typeof rec.title === "string" && rec.title.trim()) {
      preview = rec.title.trim().slice(0, 120);
      break;
    } else if (rec.kind === "execution") {
      preview = "Sandbox execution run";
      break;
    }
  }

  let kept = filtered.slice(-120);
  let json = JSON.stringify(kept);

  // If a chat contains massive 2,000-link pastes/scans, trim oversized raw link bodies gracefully
  if (json.length > MAX_CHAT_JSON_BYTES) {
    kept = kept.map((m) => {
      const rec = { ...(m as Record<string, unknown>) };
      if (rec.role === "user" && typeof rec.text === "string" && rec.text.length > 20_000) {
        rec.text = rec.text.slice(0, 20_000) + "\n… [truncated for saved history]";
      }
      if (rec.kind === "links" && Array.isArray(rec.links) && rec.links.length > 300) {
        rec.links = rec.links.slice(0, 300);
      }
      return rec;
    });
    json = JSON.stringify(kept);
  }
  while (json.length > MAX_CHAT_JSON_BYTES && kept.length > 1) {
    kept = kept.slice(1);
    json = JSON.stringify(kept);
  }
  if (json.length > MAX_CHAT_JSON_BYTES) {
    kept = [];
    json = "[]";
  }

  return { json, count: kept.length, preview };
}

export async function listUserChats(userId: string, limit = 60): Promise<ChatSummary[]> {
  if (!UUID_RE.test(userId)) return [];
  const cap = Math.min(Math.max(limit, 1), MAX_CHATS_PER_USER);

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const rows = await getDb()
      .select({
        id: chats.id,
        title: chats.title,
        preview: chats.preview,
        activeJobId: chats.activeJobId,
        messageCount: chats.messageCount,
        createdAt: chats.createdAt,
        updatedAt: chats.updatedAt,
      })
      .from(chats)
      .where(eq(chats.userId, userId))
      .orderBy(desc(chats.updatedAt))
      .limit(cap);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      preview: r.preview ?? null,
      activeJobId: r.activeJobId ?? null,
      messageCount: r.messageCount,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    return Object.values(state.chats)
      .filter((c) => c.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, cap)
      .map((c) => serializeChatSummary(toChatRecord(c)));
  });
}

export async function getUserChat(userId: string, chatId: string): Promise<ChatThread | null> {
  if (!UUID_RE.test(userId) || !UUID_RE.test(chatId)) return null;

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const [row] = await getDb()
      .select()
      .from(chats)
      .where(and(eq(chats.id, chatId), eq(chats.userId, userId)))
      .limit(1);
    return row ? serializeChatThread(row) : null;
  }

  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const c = state.chats[chatId];
    if (!c || c.userId !== userId) return null;
    return serializeChatThread(toChatRecord(c));
  });
}

export async function upsertUserChat(
  userId: string,
  input: {
    id?: string;
    title: string;
    messages: unknown[];
    activeJobId?: string | null;
    preserveExistingTitle?: boolean;
  },
): Promise<ChatSummary> {
  const id = input.id && UUID_RE.test(input.id) ? input.id : randomUUID();
  const title = (input.title || "Untitled chat").trim().replace(/\s+/g, " ").slice(0, 140) || "Untitled chat";
  const activeJobId =
    typeof input.activeJobId === "string" && UUID_RE.test(input.activeJobId)
      ? input.activeJobId
      : null;
  const { json, count, preview } = sanitizeMessagesForStorage(input.messages);

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const db = getDb();
    const [existing] = await db
      .select({ id: chats.id, userId: chats.userId, title: chats.title })
      .from(chats)
      .where(eq(chats.id, id))
      .limit(1);

    if (existing && existing.userId === userId) {
      const [updated] = await db
        .update(chats)
        .set({
          title: input.preserveExistingTitle ? existing.title : title,
          preview,
          activeJobId,
          messageCount: count,
          messagesJson: json,
          updatedAt: new Date(),
        })
        .where(and(eq(chats.id, id), eq(chats.userId, userId)))
        .returning();
      return serializeChatSummary(updated);
    }

    // Avoid colliding with another user's UUID
    const finalId = existing ? randomUUID() : id;
    const [inserted] = await db
      .insert(chats)
      .values({
        id: finalId,
        userId,
        title,
        preview,
        activeJobId,
        messageCount: count,
        messagesJson: json,
      })
      .returning();
    return serializeChatSummary(inserted);
  }

  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const now = new Date().toISOString();
    const existing = state.chats[id];
    if (existing && existing.userId === userId) {
      existing.title = input.preserveExistingTitle ? existing.title : title;
      existing.preview = preview;
      existing.activeJobId = activeJobId;
      existing.messageCount = count;
      existing.messagesJson = json;
      existing.updatedAt = now;
      await saveLocalAccounts(state);
      return serializeChatSummary(toChatRecord(existing));
    }

    const finalId = existing ? randomUUID() : id;
    const rec: SerializedLocalChat = {
      id: finalId,
      userId,
      title,
      preview,
      activeJobId,
      messageCount: count,
      messagesJson: json,
      createdAt: now,
      updatedAt: now,
    };
    state.chats[finalId] = rec;

    // Trim oldest chats past cap for this user
    const userChats = Object.values(state.chats).filter((c) => c.userId === userId);
    if (userChats.length > MAX_CHATS_PER_USER) {
      userChats
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
        .slice(0, userChats.length - MAX_CHATS_PER_USER)
        .forEach((c) => delete state.chats[c.id]);
    }
    await saveLocalAccounts(state);
    return serializeChatSummary(toChatRecord(rec));
  });
}

export async function renameUserChat(
  userId: string,
  chatId: string,
  newTitle: string,
): Promise<ChatSummary | null> {
  if (!UUID_RE.test(userId) || !UUID_RE.test(chatId)) return null;
  const title = newTitle.trim().replace(/\s+/g, " ").slice(0, 140);
  if (!title) return null;

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const [row] = await getDb()
      .update(chats)
      .set({ title, updatedAt: new Date() })
      .where(and(eq(chats.id, chatId), eq(chats.userId, userId)))
      .returning();
    return row ? serializeChatSummary(row) : null;
  }

  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const c = state.chats[chatId];
    if (!c || c.userId !== userId) return null;
    c.title = title;
    c.updatedAt = new Date().toISOString();
    await saveLocalAccounts(state);
    return serializeChatSummary(toChatRecord(c));
  });
}

export async function deleteUserChat(userId: string, chatId: string): Promise<boolean> {
  if (!UUID_RE.test(userId) || !UUID_RE.test(chatId)) return false;

  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const rows = await getDb()
      .delete(chats)
      .where(and(eq(chats.id, chatId), eq(chats.userId, userId)))
      .returning({ id: chats.id });
    return rows.length > 0;
  }

  return withAccountsLock(async () => {
    const state = await loadLocalAccounts();
    const c = state.chats[chatId];
    if (!c || c.userId !== userId) return false;
    delete state.chats[chatId];
    await saveLocalAccounts(state);
    return true;
  });
}
