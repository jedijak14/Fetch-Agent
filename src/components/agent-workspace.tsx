"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowUp,
  Check,
  CloudUpload,
  FileText,
  FolderArchive,
  Globe,
  Infinity as InfinityIcon,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  LogIn,
  Menu,
  MessageSquare,
  PanelRight,
  PanelRightClose,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  ACTIVE_STATUSES,
  formatBytes,
  toFallbackSnapshot,
  type AuthStorageInfo,
  type ChatSummary,
  type ChatThread,
  type ClientJob,
  type ClientUser,
  type CloudDestination,
  type DeliveryMode,
  type HistoryItem,
} from "@/lib/client-types";
import { parseGoogleDriveUrl } from "@/lib/gdrive";
import { groupArchiveSets, parseBulkLinks } from "@/lib/rar-utils";
import type { FoundLink, ScanResult } from "@/lib/scan";
import { ArchiveSetsCard, type ActiveSelection } from "./archive-sets-card";
import { AuthModal, getUserInitials } from "./auth-modal";
import { readSavedGDriveToken, type CloudFormMode } from "./cloud-dest-fields";
import { ExecutionCard } from "./execution-card";
import { PlanCard, type LaunchPayload } from "./plan-card";
import { SandboxInspector, type InspectorTab } from "./sandbox-inspector";
import { SettingsModal, type AgentDefaults } from "./settings-modal";

const LOCAL_JOBS_KEY = "fetch_agent_jobs_v1";
const LOCAL_CHATS_PREFIX = "fetch_agent_chats_v1:";
const MAX_CACHED_JOBS = 30;
const MAX_CACHED_CHATS = 50;
const MAX_CACHED_LOG_CHARS = 40_000;

function randomChatId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function jobsStorageKey(userId: string | null): string {
  return userId ? `${LOCAL_JOBS_KEY}:${userId}` : LOCAL_JOBS_KEY;
}

function chatsStorageKey(userId: string | null): string {
  return `${LOCAL_CHATS_PREFIX}${userId ?? "guest"}`;
}

function readCachedJobs(userId: string | null = null): Record<string, ClientJob> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(jobsStorageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ClientJob>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveCachedJob(job: ClientJob, userId: string | null = null) {
  if (typeof window === "undefined") return;
  try {
    const map = readCachedJobs(userId);
    map[job.id] = {
      ...job,
      logs: job.logs.length > MAX_CACHED_LOG_CHARS ? job.logs.slice(-MAX_CACHED_LOG_CHARS) : job.logs,
    };
    const keys = Object.keys(map);
    if (keys.length > MAX_CACHED_JOBS) {
      keys
        .sort((a, b) => (map[a].createdAt ?? "").localeCompare(map[b].createdAt ?? ""))
        .slice(0, keys.length - MAX_CACHED_JOBS)
        .forEach((k) => delete map[k]);
    }
    localStorage.setItem(jobsStorageKey(userId), JSON.stringify(map));
  } catch {
    /* ignore storage quota */
  }
}

function removeCachedJob(id: string, userId: string | null = null) {
  if (typeof window === "undefined") return;
  try {
    const map = readCachedJobs(userId);
    if (map[id]) {
      delete map[id];
      localStorage.setItem(jobsStorageKey(userId), JSON.stringify(map));
    }
  } catch {
    /* ignore */
  }
}

function readCachedChats(userId: string | null): Record<string, ChatThread> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(chatsStorageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ChatThread>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function trimMessagesForLocal(msgs: unknown[]): unknown[] {
  return msgs
    .filter((m) => m && typeof m === "object" && (m as { kind?: string }).kind !== "scanning")
    .slice(-80)
    .map((m) => {
      const rec = { ...(m as Record<string, unknown>) };
      if (rec.role === "user" && typeof rec.text === "string" && rec.text.length > 15_000) {
        rec.text = rec.text.slice(0, 15_000) + "\n… [truncated in local cache]";
      }
      if (rec.kind === "links" && Array.isArray(rec.links) && rec.links.length > 200) {
        rec.links = rec.links.slice(0, 200);
      }
      return rec;
    });
}

function saveCachedChat(thread: ChatThread, userId: string | null) {
  if (typeof window === "undefined") return;
  try {
    const map = readCachedChats(userId);
    map[thread.id] = {
      ...thread,
      messages: trimMessagesForLocal(thread.messages),
    };
    const keys = Object.keys(map);
    if (keys.length > MAX_CACHED_CHATS) {
      keys
        .sort((a, b) => (map[a].updatedAt ?? "").localeCompare(map[b].updatedAt ?? ""))
        .slice(0, keys.length - MAX_CACHED_CHATS)
        .forEach((k) => delete map[k]);
    }
    localStorage.setItem(chatsStorageKey(userId), JSON.stringify(map));
  } catch {
    /* ignore storage quota */
  }
}

function removeCachedChat(chatId: string, userId: string | null) {
  if (typeof window === "undefined") return;
  try {
    const map = readCachedChats(userId);
    if (map[chatId]) {
      delete map[chatId];
      localStorage.setItem(chatsStorageKey(userId), JSON.stringify(map));
    }
  } catch {
    /* ignore */
  }
}

function chatThreadToSummary(t: ChatThread): ChatSummary {
  return {
    id: t.id,
    title: t.title,
    preview: t.preview,
    activeJobId: t.activeJobId,
    messageCount: t.messageCount,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

function mergeChatsWithCache(serverItems: ChatSummary[], userId: string | null): ChatSummary[] {
  const byId = new Map<string, ChatSummary>();
  for (const t of Object.values(readCachedChats(userId))) {
    byId.set(t.id, chatThreadToSummary(t));
  }
  for (const s of serverItems) {
    const prev = byId.get(s.id);
    if (!prev || (s.updatedAt ?? "") >= (prev.updatedAt ?? "")) {
      byId.set(s.id, s);
    }
  }
  return [...byId.values()]
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    .slice(0, 80);
}

function formatRelativeShort(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 60_000) return "now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function clientJobToHistoryItem(j: ClientJob): HistoryItem {
  return {
    id: j.id,
    status: j.status,
    sourceType: j.sourceType,
    sourceLabel: j.sourceLabel,
    resultName: j.resultName,
    resultSize: j.resultSize,
    cycleCount: j.cycleCount,
    endlessMode: j.endlessMode,
    deliveryMode: j.deliveryMode,
    totalVolumes: j.progress?.totalVolumes ?? j.manifest?.entries.length ?? (j.sourceType === "rar" ? 0 : 1),
    completedVolumes: j.progress?.completedVolumes ?? 0,
    relayedVolumes: j.progress?.relayedVolumes ?? 0,
    failedVolumes: j.progress?.failedVolumes ?? 0,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
}

function mergeHistoryWithCache(serverItems: HistoryItem[], userId: string | null = null): HistoryItem[] {
  const byId = new Map<string, HistoryItem>();
  const cached = readCachedJobs(userId);
  for (const job of Object.values(cached)) {
    byId.set(job.id, clientJobToHistoryItem(job));
  }
  for (const item of serverItems) {
    const prev = byId.get(item.id);
    if (!prev || (item.updatedAt ?? "") >= (prev.updatedAt ?? "")) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()]
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
    .slice(0, 30);
}

function deriveChatTitle(
  msgs: ChatMessage[],
  job: ClientJob | null,
  sel: ActiveSelection | null,
): string {
  if (job?.resultName) return job.resultName.slice(0, 80);
  if (job?.sourceLabel) return job.sourceLabel.slice(0, 80);
  if (sel?.label) return sel.label.slice(0, 80);
  const firstUser = msgs.find((m) => m.role === "user");
  if (firstUser && firstUser.role === "user") {
    const raw = (firstUser.collapsedSummary || firstUser.text || "").trim().replace(/\s+/g, " ");
    if (raw) {
      try {
        const u = new URL(raw);
        if (u.hostname.includes("drive.google.com")) {
          return u.pathname.includes("/folders/") ? "Google Drive folder" : "Google Drive file";
        }
        return `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 64);
      } catch {
        return raw.slice(0, 64);
      }
    }
  }
  const firstLink = msgs.find((m) => m.role === "assistant" && m.kind === "links");
  if (firstLink && firstLink.role === "assistant" && firstLink.kind === "links" && firstLink.title) {
    return firstLink.title.slice(0, 80);
  }
  return "New fetch task";
}

function deriveChatPreview(msgs: ChatMessage[]): string | null {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === "user") {
      const t = (m.collapsedSummary || m.text || "").trim().replace(/\s+/g, " ");
      if (t) return t.slice(0, 100);
    } else if (m.kind === "text" && m.body.trim()) {
      return m.body.replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
    } else if (m.kind === "links" && m.title) {
      return m.title.slice(0, 100);
    } else if (m.kind === "execution") {
      return "Sandbox run";
    }
  }
  return null;
}

type ChatMessage =
  | { id: string; role: "user"; text: string; collapsedSummary?: string; timestamp: string }
  | {
      id: string;
      role: "assistant";
      kind: "text";
      title?: string;
      body: string;
      bullets?: string[];
      actions?: { label: string; action: "settings" | "sample" | "upload_txt" | "relay_mode" }[];
      timestamp: string;
    }
  | { id: string; role: "assistant"; kind: "scanning"; url: string; deep: boolean; timestamp: string }
  | {
      id: string;
      role: "assistant";
      kind: "links";
      toolName: "scan_site" | "parse_links";
      pageUrl?: string;
      title?: string;
      pagesScanned?: number;
      links: FoundLink[];
      warnings: string[];
      isSample?: boolean;
      timestamp: string;
    }
  | {
      id: string;
      role: "assistant";
      kind: "execution";
      jobId: string;
      timestamp: string;
    };

function uid(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function statusDotClass(status: string): string {
  switch (status) {
    case "running":
      return "bg-emerald-400 animate-pulse";
    case "cycling":
      return "bg-amber-400 animate-pulse";
    case "paused":
      return "bg-amber-400";
    case "uploading":
      return "bg-sky-400 animate-pulse";
    case "ready":
    case "delivered":
      return "bg-emerald-400";
    case "failed":
      return "bg-rose-400";
    default:
      return "bg-zinc-600";
  }
}

function buildSampleManifest(): string {
  const lines: string[] = [];
  for (let i = 1; i <= 80; i++) {
    if (i === 14) continue; // Intentional gap to showcase automatic missing-volume detection!
    const p = String(i).padStart(2, "0");
    lines.push(`https://cdn.example.com/releases/open-world-assets-v2.part${p}.rar`);
  }
  return lines.join("\n");
}

function BrandMark() {
  return (
    <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10">
      <svg viewBox="0 0 20 20" className="h-4 w-4 text-emerald-400" fill="none" aria-hidden="true">
        <path
          d="M10 3v9m0 0l-3.5-3.5M10 12l3.5-3.5M4 15.5h12"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

export function AgentWorkspace() {
  // Navigation & layout
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<"chats" | "runs">("chats");
  const [chatSearch, setChatSearch] = useState("");
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("terminal");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<"login" | "register">("login");
  const [storageBackend, setStorageBackend] = useState<"postgres" | "local" | null>(null);
  const [storageInfo, setStorageInfo] = useState<AuthStorageInfo | null>(null);

  // Account state
  const [user, setUser] = useState<ClientUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  // Saved chats state
  const [savedChats, setSavedChats] = useState<ChatSummary[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [activeChatRenamed, setActiveChatRenamed] = useState(false);
  const [activeChatTitleOverride, setActiveChatTitleOverride] = useState<string | null>(null);
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editingChatTitle, setEditingChatTitle] = useState("");
  const [loadingChatId, setLoadingChatId] = useState<string | null>(null);

  // Credentials & defaults (session-only OR encrypted on account)
  const [apiKey, setApiKey] = useState("");
  const [rememberKey, setRememberKey] = useState(true);
  const [defaults, setDefaults] = useState<AgentDefaults>({
    endlessMode: true,
    windowMinutes: 58,
    concurrency: 3,
  });

  // Conversation state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [composer, setComposer] = useState("");
  const [deepScan, setDeepScan] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [selection, setSelection] = useState<ActiveSelection | null>(null);
  const [preferredDeliveryMode, setPreferredDeliveryMode] = useState<DeliveryMode>("sandbox");
  const [preferredCloudMode, setPreferredCloudMode] = useState<CloudFormMode>("gdrive");
  const [planError, setPlanError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [expandedUserMsgs, setExpandedUserMsgs] = useState<Record<string, boolean>>({});

  // Jobs state
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<ClientJob | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tickWarning, setTickWarning] = useState<string | null>(null);
  const [syncingSandboxes, setSyncingSandboxes] = useState(false);

  const threadEndRef = useRef<HTMLDivElement>(null);
  const planRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const activeJobRef = useRef<ClientJob | null>(null);
  const apiKeyRef = useRef<string>("");
  const userRef = useRef<ClientUser | null>(null);
  const activeChatIdRef = useRef<string | null>(null);
  const skipNextChatSaveRef = useRef(false);
  const pollInFlightRef = useRef(false);
  const tickCounterRef = useRef(0);

  const hasSavedApiKey = Boolean(user?.hasE2bApiKey);
  const hasAnyApiKey = Boolean(apiKey.trim() || hasSavedApiKey);

  useEffect(() => {
    activeJobRef.current = activeJob;
    if (activeJob) saveCachedJob(activeJob, userRef.current?.id ?? null);
  }, [activeJob]);

  useEffect(() => {
    apiKeyRef.current = apiKey;
  }, [apiKey]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    activeChatIdRef.current = activeChatId;
  }, [activeChatId]);

  // Load saved session key & defaults after hydration
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const savedKey = sessionStorage.getItem("e2b_key");
        if (savedKey) setApiKey(savedKey);
        const savedDefs = localStorage.getItem("fetch_agent_defaults");
        if (savedDefs) {
          const parsed = JSON.parse(savedDefs) as Partial<AgentDefaults>;
          setDefaults((d) => ({
            endlessMode: parsed.endlessMode ?? d.endlessMode,
            windowMinutes: parsed.windowMinutes ?? d.windowMinutes,
            concurrency: parsed.concurrency ?? d.concurrency,
          }));
        }
      } catch {
        /* ignore */
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    try {
      if (rememberKey && apiKey) sessionStorage.setItem("e2b_key", apiKey);
      if (!rememberKey) sessionStorage.removeItem("e2b_key");
    } catch {
      /* ignore */
    }
  }, [apiKey, rememberKey]);

  useEffect(() => {
    try {
      localStorage.setItem("fetch_agent_defaults", JSON.stringify(defaults));
    } catch {
      /* ignore */
    }
  }, [defaults]);

  const handleDefaultsChange = useCallback((next: AgentDefaults) => {
    setDefaults(next);
    if (userRef.current) {
      void fetch("/api/account", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaults: next }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { user?: ClientUser; storage?: AuthStorageInfo } | null) => {
          if (d?.user) setUser(d.user);
          if (d?.storage) setStorageInfo(d.storage);
        })
        .catch(() => undefined);
    }
  }, []);

  const handleSaveAccountKey = useCallback(async (nextKey: string | null) => {
    const res = await fetch("/api/account", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ e2bApiKey: nextKey }),
    });
    const data = (await res.json()) as {
      user?: ClientUser;
      storage?: AuthStorageInfo;
      error?: string;
    };
    if (!res.ok || !data.user) {
      throw new Error(data.error ?? "Could not update saved API key.");
    }
    setUser(data.user);
    if (data.storage) setStorageInfo(data.storage);
    if (nextKey) {
      try {
        sessionStorage.removeItem("e2b_key");
      } catch {
        /* ignore */
      }
    }
  }, []);

  // Check current signed-in session + storage backend & load scoped history/chats
  const loadChatsForUser = useCallback(async (uidValue: string | null, syncLocalUp = false) => {
    const localMap = readCachedChats(uidValue);
    if (!uidValue) {
      setSavedChats(mergeChatsWithCache([], null));
      return;
    }
    try {
      const localList = Object.values(localMap);
      if (syncLocalUp && localList.length > 0) {
        const syncRes = await fetch("/api/chats", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            sync: localList.slice(0, 25).map((c) => ({
              id: c.id,
              title: c.title,
              messages: c.messages,
              activeJobId: c.activeJobId,
            })),
          }),
          cache: "no-store",
        });
        if (syncRes.ok) {
          const data = (await syncRes.json()) as { chats?: ChatSummary[] };
          setSavedChats(mergeChatsWithCache(data.chats ?? [], uidValue));
          return;
        }
      }
      const res = await fetch("/api/chats", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { chats?: ChatSummary[] };
        setSavedChats(mergeChatsWithCache(data.chats ?? [], uidValue));
        return;
      }
    } catch {
      /* fall back to local cache */
    }
    setSavedChats(mergeChatsWithCache([], uidValue));
  }, []);

  // Load run history (merged with non-secret browser cache scoped to account)
  const loadHistory = useCallback(async (overrideUid?: string | null) => {
    const uidValue = overrideUid !== undefined ? overrideUid : (userRef.current?.id ?? null);
    try {
      const res = await fetch("/api/jobs", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { jobs: HistoryItem[] };
        setHistory(mergeHistoryWithCache(data.jobs ?? [], uidValue));
        return;
      }
    } catch {
      /* ignore */
    }
    setHistory(mergeHistoryWithCache([], uidValue));
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(async (data: { user?: ClientUser | null; storage?: AuthStorageInfo } | null) => {
        if (cancelled) return;
        const authed = data?.user ?? null;
        setUser(authed);
        userRef.current = authed;
        if (data?.storage) {
          setStorageInfo(data.storage);
          setStorageBackend(data.storage.backend);
        }
        if (authed?.defaults) {
          setDefaults(authed.defaults);
        }
        setAuthChecked(true);
        await Promise.all([
          loadChatsForUser(authed?.id ?? null, false),
          loadHistory(authed?.id ?? null),
        ]);
      })
      .catch(async () => {
        if (cancelled) return;
        setAuthChecked(true);
        setSavedChats(mergeChatsWithCache([], null));
        await loadHistory(null);
      });
    return () => {
      cancelled = true;
    };
  }, [loadChatsForUser, loadHistory]);

  // Auto-save active chat thread (debounced) to browser cache AND account database
  useEffect(() => {
    if (!authChecked) return;
    if (skipNextChatSaveRef.current) {
      skipNextChatSaveRef.current = false;
      return;
    }
    const persistable = messages.filter((m) => !(m.role === "assistant" && m.kind === "scanning"));
    if (persistable.length === 0) return;

    const timer = window.setTimeout(() => {
      const uidValue = userRef.current?.id ?? null;
      let cid = activeChatIdRef.current;
      if (!cid) {
        cid = randomChatId();
        activeChatIdRef.current = cid;
        setActiveChatId(cid);
      }
      const existingCached = readCachedChats(uidValue)[cid];
      const computedTitle =
        activeChatRenamed && activeChatTitleOverride
          ? activeChatTitleOverride
          : deriveChatTitle(persistable, activeJobRef.current, selection);
      const preview = deriveChatPreview(persistable);
      const now = nowIso();
      const thread: ChatThread = {
        id: cid,
        title: computedTitle,
        preview,
        activeJobId: activeJobId ?? null,
        messageCount: persistable.length,
        messages: persistable,
        createdAt: existingCached?.createdAt ?? now,
        updatedAt: now,
      };
      saveCachedChat(thread, uidValue);
      setSavedChats((prev) => {
        const rest = prev.filter((c) => c.id !== cid);
        return [chatThreadToSummary(thread), ...rest].slice(0, 80);
      });

      if (uidValue) {
        void fetch("/api/chats", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: cid,
            title: computedTitle,
            messages: persistable,
            activeJobId: activeJobId ?? null,
            preserveExistingTitle: activeChatRenamed,
          }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((d: { chat?: ChatSummary } | null) => {
            if (!d?.chat) return;
            setSavedChats((prev) => {
              const rest = prev.filter((c) => c.id !== d.chat!.id);
              return [d.chat!, ...rest].slice(0, 80);
            });
          })
          .catch(() => undefined);
      }
    }, 650);

    return () => window.clearTimeout(timer);
  }, [
    authChecked,
    messages,
    activeJobId,
    activeJob?.sourceLabel,
    activeJob?.resultName,
    selection,
    activeChatRenamed,
    activeChatTitleOverride,
  ]);

  // Single-flight sandbox poller using refs (prevents infinite re-poll loops!).
  // Automatically falls back to POST /api/jobs/[id]/tick with non-secret fallbackJob when
  // Vercel routes to a cold/different Lambda instance or background follower is no longer tracked.
  const refreshActiveJob = useCallback(async (forceDirectTick = false) => {
    if (!activeJobId || pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    try {
      const uidValue = userRef.current?.id ?? null;
      const cur = activeJobRef.current?.id === activeJobId
        ? activeJobRef.current
        : readCachedJobs(uidValue)[activeJobId] ?? null;
      const key = apiKeyRef.current.trim();
      const hasKey = Boolean(key || userRef.current?.hasE2bApiKey);
      const canTick = Boolean(hasKey && cur?.sandboxId && ACTIVE_STATUSES.includes(cur.status));
      const useTickDirectly =
        forceDirectTick ||
        (canTick && cur?.serverTracked === false && tickCounterRef.current % 2 === 0);
      tickCounterRef.current++;

      const callTick = async () => {
        const res = await fetch(`/api/jobs/${activeJobId}/tick`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiKey: key || undefined,
            fallbackJob: cur ? toFallbackSnapshot(cur) : null,
          }),
          cache: "no-store",
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          if (res.status === 404 && cur) {
            setTickWarning("Waiting to reconnect to E2B sandbox…");
          } else {
            setTickWarning(errData.error ?? `Sync failed (HTTP ${res.status})`);
          }
          return;
        }
        const data = (await res.json()) as { job: ClientJob; tickWarning?: string };
        setTickWarning(data.tickWarning ?? null);
        setActiveJob(data.job);
        saveCachedJob(data.job, uidValue);
      };

      if (useTickDirectly && canTick) {
        await callTick();
        return;
      }

      const res = await fetch(`/api/jobs/${activeJobId}`, { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { job: ClientJob };
        // If server returned a fresher record (or ours wasn't set), update state cleanly
        setActiveJob((prev) => {
          if (
            prev &&
            prev.id === data.job.id &&
            prev.sandboxId &&
            !data.job.sandboxId
          ) {
            return { ...data.job, sandboxId: prev.sandboxId };
          }
          return data.job;
        });
        setTickWarning(null);
        // If server isn't actively tracking this job and we just loaded it, immediately sync via E2B
        if (
          data.job.serverTracked === false &&
          ACTIVE_STATUSES.includes(data.job.status) &&
          data.job.sandboxId &&
          hasKey &&
          forceDirectTick
        ) {
          await callTick();
        }
        return;
      }

      // 404 on GET happens on stateless serverless deployments (Vercel without Postgres)
      // when routed to a fresh container — seamlessly rehydrate & tick straight against E2B!
      if (res.status === 404 && cur) {
        if (cur.sandboxId && hasKey) {
          await callTick();
        } else {
          setActiveJob((prev) => prev ?? cur);
          if (ACTIVE_STATUSES.includes(cur.status) && !hasKey) {
            setTickWarning("Add your E2B API key in Settings to sync live sandbox status.");
          }
        }
      } else if (!res.ok) {
        setTickWarning(`Could not reach job API (HTTP ${res.status}). Retrying…`);
      }
    } catch {
      setTickWarning("Temporary network hiccup while syncing sandbox. Retrying…");
    } finally {
      pollInFlightRef.current = false;
    }
  }, [activeJobId]);

  const activeStatus = activeJob?.status;
  const shouldPoll = Boolean(activeJobId && (!activeStatus || ACTIVE_STATUSES.includes(activeStatus)));

  useEffect(() => {
    if (!shouldPoll || !activeJobId) return;
    // Only do an immediate fetch if we don't already have the job hydrated
    const delay = activeJobRef.current?.id === activeJobId ? 3000 : 100;
    const kick = window.setTimeout(() => {
      void refreshActiveJob(false);
    }, delay);
    const interval = window.setInterval(() => {
      void refreshActiveJob(false);
    }, 3500);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(interval);
    };
  }, [activeJobId, shouldPoll, refreshActiveJob]);

  useEffect(() => {
    if (!activeStatus || ACTIVE_STATUSES.includes(activeStatus)) return;
    let cancelled = false;
    const uidValue = userRef.current?.id ?? null;
    fetch("/api/jobs", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { jobs?: HistoryItem[] } | null) => {
        if (!cancelled) setHistory(mergeHistoryWithCache(data?.jobs ?? [], uidValue));
      })
      .catch(() => {
        if (!cancelled) setHistory(mergeHistoryWithCache([], uidValue));
      });
    return () => {
      cancelled = true;
    };
  }, [activeStatus]);

  // Keyboard shortcut Cmd/Ctrl+K -> new task / new chat
  const startNewTask = useCallback(() => {
    skipNextChatSaveRef.current = true;
    activeChatIdRef.current = null;
    setActiveChatId(null);
    setActiveChatRenamed(false);
    setActiveChatTitleOverride(null);
    setMessages([]);
    setSelection(null);
    setActiveJobId(null);
    setActiveJob(null);
    setPlanError(null);
    setActionError(null);
    setTickWarning(null);
    setPreferredDeliveryMode("sandbox");
    setPreferredCloudMode("gdrive");
    setSidebarOpen(false);
    setTimeout(() => textareaRef.current?.focus(), 60);
  }, []);

  // Account auth lifecycle callbacks
  const handleAuthenticated = useCallback(
    (authedUser: ClientUser, info: AuthStorageInfo) => {
      setUser(authedUser);
      userRef.current = authedUser;
      setStorageInfo(info);
      setStorageBackend(info.backend);
      if (authedUser.defaults) setDefaults(authedUser.defaults);
      if (authedUser.hasE2bApiKey) {
        setApiKey("");
        try {
          sessionStorage.removeItem("e2b_key");
        } catch {
          /* ignore */
        }
      }

      // Preserve the active open conversation inside the newly signed-in account!
      const currentPersistable = messages.filter(
        (m) => !(m.role === "assistant" && m.kind === "scanning"),
      );
      if (currentPersistable.length > 0) {
        const cid = activeChatIdRef.current ?? randomChatId();
        activeChatIdRef.current = cid;
        setActiveChatId(cid);
        const now = nowIso();
        const thread: ChatThread = {
          id: cid,
          title: deriveChatTitle(currentPersistable, activeJobRef.current, selection),
          preview: deriveChatPreview(currentPersistable),
          activeJobId: activeJobId ?? null,
          messageCount: currentPersistable.length,
          messages: currentPersistable,
          createdAt: now,
          updatedAt: now,
        };
        saveCachedChat(thread, authedUser.id);
      }

      void loadChatsForUser(authedUser.id, true);
      void loadHistory(authedUser.id);
    },
    [activeJobId, loadChatsForUser, loadHistory, messages, selection],
  );

  const handleSignedOut = useCallback(() => {
    setUser(null);
    userRef.current = null;
    setApiKey("");
    try {
      sessionStorage.removeItem("e2b_key");
    } catch {
      /* ignore */
    }
    startNewTask();
    void loadChatsForUser(null, false);
    void loadHistory(null);
  }, [loadChatsForUser, loadHistory, startNewTask]);

  // Open a previously saved chat thread (restores messages + reconnects any linked sandbox job!)
  const openSavedChat = useCallback(async (summary: ChatSummary) => {
    setSidebarOpen(false);
    setSelection(null);
    setPlanError(null);
    setActionError(null);
    setTickWarning(null);
    setEditingChatId(null);

    const uidValue = userRef.current?.id ?? null;
    const localThread = readCachedChats(uidValue)[summary.id] ?? null;

    const applyThread = async (thread: ChatThread) => {
      skipNextChatSaveRef.current = true;
      activeChatIdRef.current = thread.id;
      setActiveChatId(thread.id);
      setActiveChatRenamed(true);
      setActiveChatTitleOverride(thread.title);
      const msgs = Array.isArray(thread.messages) ? (thread.messages as ChatMessage[]) : [];
      setMessages(msgs);

      const linkedJobId =
        thread.activeJobId ??
        ([...msgs]
          .reverse()
          .find((m) => m.role === "assistant" && m.kind === "execution") as
          | { jobId: string }
          | undefined)?.jobId ??
        null;

      if (linkedJobId) {
        const cachedJob = readCachedJobs(uidValue)[linkedJobId] ?? null;
        setActiveJobId(linkedJobId);
        setActiveJob(cachedJob);
        setInspectorOpen(true);
        try {
          const r = await fetch(`/api/jobs/${linkedJobId}`, { cache: "no-store" });
          if (r.ok) {
            const loaded = ((await r.json()) as { job: ClientJob }).job;
            setActiveJob(loaded);
            saveCachedJob(loaded, uidValue);
          } else if (
            r.status === 404 &&
            cachedJob?.sandboxId &&
            (apiKeyRef.current.trim() || userRef.current?.hasE2bApiKey)
          ) {
            const tr = await fetch(`/api/jobs/${linkedJobId}/tick`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                apiKey: apiKeyRef.current.trim() || undefined,
                fallbackJob: toFallbackSnapshot(cachedJob),
              }),
              cache: "no-store",
            });
            if (tr.ok) {
              const td = (await tr.json()) as { job: ClientJob; tickWarning?: string };
              setActiveJob(td.job);
              saveCachedJob(td.job, uidValue);
              setTickWarning(td.tickWarning ?? null);
            }
          }
        } catch {
          /* cached job already displayed */
        }
      } else {
        setActiveJobId(null);
        setActiveJob(null);
      }
    };

    if (localThread) {
      await applyThread(localThread);
    }

    if (uidValue) {
      setLoadingChatId(summary.id);
      try {
        const res = await fetch(`/api/chats/${summary.id}`, { cache: "no-store" });
        if (res.ok) {
          const data = (await res.json()) as { chat?: ChatThread };
          if (data.chat && (!localThread || data.chat.updatedAt >= localThread.updatedAt)) {
            saveCachedChat(data.chat, uidValue);
            await applyThread(data.chat);
          }
        }
      } catch {
        /* local fallback already displayed */
      } finally {
        setLoadingChatId(null);
      }
    }
  }, []);

  const commitRenameChat = useCallback(async (chatId: string, rawTitle: string) => {
    const title = rawTitle.trim().slice(0, 140);
    setEditingChatId(null);
    if (!title) return;
    const uidValue = userRef.current?.id ?? null;
    const cached = readCachedChats(uidValue)[chatId];
    if (cached) {
      saveCachedChat({ ...cached, title, updatedAt: nowIso() }, uidValue);
    }
    setSavedChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, title } : c)));
    if (activeChatIdRef.current === chatId) {
      setActiveChatRenamed(true);
      setActiveChatTitleOverride(title);
    }
    if (uidValue) {
      try {
        await fetch(`/api/chats/${chatId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title }),
        });
      } catch {
        /* kept locally */
      }
    }
  }, []);

  const deleteSavedChat = useCallback(
    async (chatId: string) => {
      const uidValue = userRef.current?.id ?? null;
      removeCachedChat(chatId, uidValue);
      setSavedChats((prev) => prev.filter((c) => c.id !== chatId));
      if (activeChatIdRef.current === chatId) {
        startNewTask();
      }
      if (uidValue) {
        try {
          await fetch(`/api/chats/${chatId}`, { method: "DELETE" });
        } catch {
          /* already removed locally */
        }
      }
    },
    [startNewTask],
  );

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        startNewTask();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [startNewTask]);

  // Auto-resize composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [composer]);

  const scrollToBottom = useCallback(() => {
    setTimeout(() => threadEndRef.current?.scrollIntoView({ behavior: "smooth" }), 60);
  }, []);

  const pushMessage = useCallback(
    (msg: ChatMessage) => {
      setMessages((prev) => [...prev, msg]);
      scrollToBottom();
    },
    [scrollToBottom],
  );

  // Select a historical run from sidebar (with instant local cache fallback + E2B tick!)
  const openHistoryJob = useCallback(async (item: HistoryItem) => {
    setSidebarOpen(false);
    setSelection(null);
    setPlanError(null);
    setActionError(null);
    setTickWarning(null);
    const uidValue = userRef.current?.id ?? null;
    const cached = readCachedJobs(uidValue)[item.id] ?? null;
    skipNextChatSaveRef.current = true;
    activeChatIdRef.current = null;
    setActiveChatId(null);
    setActiveChatRenamed(false);
    setActiveChatTitleOverride(null);
    setActiveJobId(item.id);
    setActiveJob(cached);
    setMessages([
      {
        id: uid(),
        role: "assistant",
        kind: "text",
        body: `Loaded run **${item.sourceLabel}** (${item.sourceType.toUpperCase()} · ${item.status}).`,
        timestamp: item.createdAt,
      },
      {
        id: uid(),
        role: "assistant",
        kind: "execution",
        jobId: item.id,
        timestamp: item.createdAt,
      },
    ]);
    setInspectorOpen(true);
    try {
      const res = await fetch(`/api/jobs/${item.id}`, { cache: "no-store" });
      if (res.ok) {
        const loaded = ((await res.json()) as { job: ClientJob }).job;
        setActiveJob(loaded);
        saveCachedJob(loaded, uidValue);
      } else if (
        res.status === 404 &&
        cached?.sandboxId &&
        (apiKeyRef.current.trim() || userRef.current?.hasE2bApiKey)
      ) {
        const tickRes = await fetch(`/api/jobs/${item.id}/tick`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiKey: apiKeyRef.current.trim() || undefined,
            fallbackJob: toFallbackSnapshot(cached),
          }),
          cache: "no-store",
        });
        if (tickRes.ok) {
          const data = (await tickRes.json()) as { job: ClientJob; tickWarning?: string };
          setActiveJob(data.job);
          saveCachedJob(data.job, uidValue);
          setTickWarning(data.tickWarning ?? null);
        }
      }
    } catch {
      /* cached view already displayed */
    }
  }, []);

  // Reattach to any live or paused E2B sandbox by ID (even across devices/cold starts!)
  const attachSandbox = useCallback(
    async (sandboxId: string) => {
      const key = apiKeyRef.current.trim();
      const hasKey = Boolean(key || userRef.current?.hasE2bApiKey);
      if (!hasKey) {
        setSettingsOpen(true);
        throw new Error("Enter your E2B API key first (or save one to your account).");
      }
      const res = await fetch("/api/sandboxes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: key || undefined, attachSandboxId: sandboxId.trim() }),
      });
      const data = (await res.json()) as { job?: ClientJob; error?: string };
      if (!res.ok || !data.job) {
        throw new Error(data.error ?? "Could not attach to that E2B sandbox.");
      }
      saveCachedJob(data.job, userRef.current?.id ?? null);
      setSelection(null);
      setPlanError(null);
      setActionError(null);
      setTickWarning(null);
      setActiveJob(data.job);
      setActiveJobId(data.job.id);
      setInspectorOpen(true);
      setInspectorTab("terminal");
      setMessages([
        {
          id: uid(),
          role: "assistant",
          kind: "text",
          body: `Reconnected directly to E2B sandbox \`${data.job.sandboxId}\` (**${data.job.sourceLabel}** · ${data.job.status}).`,
          timestamp: nowIso(),
        },
        {
          id: uid(),
          role: "assistant",
          kind: "execution",
          jobId: data.job.id,
          timestamp: nowIso(),
        },
      ]);
      void loadHistory();
    },
    [loadHistory],
  );

  const syncLiveSandboxes = useCallback(async () => {
    const key = apiKeyRef.current.trim();
    const hasKey = Boolean(key || userRef.current?.hasE2bApiKey);
    if (!hasKey) {
      setSettingsOpen(true);
      return;
    }
    setSyncingSandboxes(true);
    try {
      const res = await fetch("/api/sandboxes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: key || undefined }),
      });
      const data = (await res.json()) as {
        sandboxes?: { sandboxId: string; state: string; label: string; jobId: string | null }[];
        error?: string;
      };
      if (!res.ok) {
        setActionError(data.error ?? "Could not list E2B sandboxes.");
        return;
      }
      const list = data.sandboxes ?? [];
      if (list.length === 0) {
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "text",
          body: "Checked your E2B account — no running or paused `fetch-agent` sandboxes were found right now.",
          timestamp: nowIso(),
        });
      } else if (list.length === 1) {
        await attachSandbox(list[0].sandboxId);
      } else {
        setSettingsOpen(true);
      }
    } finally {
      setSyncingSandboxes(false);
    }
  }, [attachSandbox, pushMessage]);

  const deleteHistoryJob = useCallback(
    async (id: string) => {
      removeCachedJob(id, userRef.current?.id ?? null);
      setHistory((h) => h.filter((x) => x.id !== id));
      if (activeJobId === id) {
        startNewTask();
      }
      try {
        await fetch(`/api/jobs/${id}`, { method: "DELETE" });
      } catch {
        /* already removed locally */
      }
    },
    [activeJobId, startNewTask],
  );

  // Run website scan
  const runScan = useCallback(
    async (rawUrl: string, deep: boolean) => {
      const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      const scanMsgId = uid();
      setMessages((prev) => [
        ...prev,
        { id: scanMsgId, role: "assistant", kind: "scanning", url, deep, timestamp: nowIso() },
      ]);
      scrollToBottom();

      try {
        const res = await fetch("/api/scan", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url, deep }),
        });
        const data = (await res.json()) as ScanResult & { error?: string };
        if (!res.ok) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === scanMsgId
                ? {
                    id: scanMsgId,
                    role: "assistant",
                    kind: "text",
                    title: "Scan failed",
                    body: data.error ?? "Could not scan that website.",
                    bullets: [
                      "If the site blocks automated requests or sits behind Cloudflare/login, paste the direct .rar / magnet links straight into the composer instead.",
                      "You can also drop a .txt file with hundreds of URLs at once.",
                    ],
                    timestamp: nowIso(),
                  }
                : m,
            ),
          );
          return;
        }

        const rars = data.links.filter((l) => l.kind === "rar");
        const magnets = data.links.filter((l) => l.kind === "magnet");
        const torrents = data.links.filter((l) => l.kind === "torrent");
        const sets = groupArchiveSets(rars);

        setMessages((prev) =>
          prev.map((m) =>
            m.id === scanMsgId
              ? {
                  id: scanMsgId,
                  role: "assistant",
                  kind: "links",
                  toolName: "scan_site",
                  pageUrl: data.pageUrl,
                  title: data.title,
                  pagesScanned: data.pagesScanned,
                  links: data.links,
                  warnings: data.warnings,
                  timestamp: nowIso(),
                }
              : m,
          ),
        );

        // Auto-select if there's an obvious single archive set or single magnet/torrent
        if (rars.length > 0) {
          const hints: Record<string, string> = {};
          for (const r of rars) hints[r.url] = r.name || r.text;
          const primary = sets[0];
          if (sets.length === 1 && primary) {
            setSelection({
              type: "rar",
              urls: primary.items.map((i) => i.url),
              label: primary.displayName,
              pageUrl: data.pageUrl,
              nameHints: hints,
              missingPartsCount: primary.missingParts.length,
            });
          }
        } else if (magnets.length === 1) {
          setSelection({
            type: "magnet",
            urls: [magnets[0].url],
            label: magnets[0].name,
            pageUrl: data.pageUrl,
            nameHints: {},
            missingPartsCount: 0,
          });
        } else if (torrents.length === 1) {
          setSelection({
            type: "torrent",
            urls: [torrents[0].url],
            label: torrents[0].name,
            pageUrl: data.pageUrl,
            nameHints: {},
            missingPartsCount: 0,
          });
        }
        scrollToBottom();
      } catch {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === scanMsgId
              ? {
                  id: scanMsgId,
                  role: "assistant",
                  kind: "text",
                  title: "Network error",
                  body: "Couldn't reach the Fetch-Agent scan API. Check your connection and try again.",
                  timestamp: nowIso(),
                }
              : m,
          ),
        );
      }
    },
    [scrollToBottom],
  );

  // Merge or insert bulk parsed links cleanly
  const ingestBulkText = useCallback(
    (rawText: string, opts: { isSample?: boolean; deliveryHint?: DeliveryMode } = {}) => {
      const parsed = parseBulkLinks(rawText);
      const found: FoundLink[] = [
        ...parsed.rars.map((r) => ({
          url: r.url,
          name: r.name,
          text: r.name,
          kind: "rar" as const,
          sourcePage: "pasted",
        })),
        ...parsed.magnets.map((m) => ({
          url: m.url,
          name: m.name,
          text: m.name,
          kind: "magnet" as const,
          sourcePage: "pasted",
        })),
        ...parsed.torrents.map((t) => ({
          url: t.url,
          name: t.name,
          text: t.name,
          kind: "torrent" as const,
          sourcePage: "pasted",
        })),
        ...parsed.pages.map((p) => ({
          url: p.url,
          name: p.name,
          text: p.url,
          kind: "other" as const,
          sourcePage: "pasted",
        })),
      ];

      // Check if we can merge new archive volumes into the most recent links card (e.g. user pasted a missing part14.rar!)
      const lastLinksIdx = [...messages].reverse().findIndex((m) => m.role === "assistant" && m.kind === "links");
      const actualIdx = lastLinksIdx >= 0 ? messages.length - 1 - lastLinksIdx : -1;
      const shouldMerge =
        !opts.isSample &&
        actualIdx >= 0 &&
        parsed.rars.length > 0 &&
        parsed.rars.length <= 20 &&
        !activeJobId;

      if (shouldMerge) {
        const target = messages[actualIdx];
        if (target.role === "assistant" && target.kind === "links") {
          const seen = new Set(target.links.map((l) => l.url));
          const added = found.filter((f) => !seen.has(f.url));
          if (added.length > 0) {
            const merged = [...target.links, ...added];
            const mergedRars = merged.filter((l) => l.kind === "rar");
            const sets = groupArchiveSets(mergedRars);
            const warnings: string[] = [];
            for (const s of sets) {
              if (s.missingParts.length > 0) {
                warnings.push(
                  `Archive set "${s.displayName}" is missing part(s): ${s.missingParts.slice(0, 6).join(", ")}${
                    s.missingParts.length > 6 ? ` (+${s.missingParts.length - 6} more)` : ""
                  }.`,
                );
              }
            }
            setMessages((prev) =>
              prev.map((m, idx) =>
                idx === actualIdx && m.role === "assistant" && m.kind === "links"
                  ? { ...m, links: merged, warnings }
                  : m,
              ),
            );
            const hints: Record<string, string> = {};
            for (const r of mergedRars) hints[r.url] = r.name;
            const totalMissing = sets.reduce((sum, s) => sum + s.missingParts.length, 0);
            setSelection({
              type: "rar",
              urls: mergedRars.map((r) => r.url),
              label: sets[0]?.displayName ?? mergedRars[0].name,
              pageUrl: target.pageUrl ?? "",
              nameHints: hints,
              missingPartsCount: totalMissing,
            });
            pushMessage({
              id: uid(),
              role: "assistant",
              kind: "text",
              body: `Merged **${added.length}** new link${added.length === 1 ? "" : "s"} into the active manifest (${mergedRars.length} total volumes${
                totalMissing === 0 ? " — sequence complete, 0 missing parts!" : ` · ${totalMissing} missing part(s) remaining`
              }).`,
              timestamp: nowIso(),
            });
            return;
          }
        }
      }

      const rarLinks = found.filter((l) => l.kind === "rar");
      const sets = groupArchiveSets(rarLinks);
      const warnings: string[] = [];
      if (parsed.duplicatesSkipped > 0) {
        warnings.push(`Deduplicated ${parsed.duplicatesSkipped} duplicate URL(s).`);
      }
      for (const s of sets) {
        if (s.missingParts.length > 0) {
          warnings.push(
            `Archive set "${s.displayName}" may be missing part(s): ${s.missingParts.slice(0, 6).join(", ")}${
              s.missingParts.length > 6 ? ` (+${s.missingParts.length - 6} more)` : ""
            }.`,
          );
        }
      }

      if (opts.deliveryHint) setPreferredDeliveryMode(opts.deliveryHint);

      pushMessage({
        id: uid(),
        role: "assistant",
        kind: "links",
        toolName: "parse_links",
        links: found,
        warnings,
        isSample: opts.isSample,
        timestamp: nowIso(),
      });

      if (rarLinks.length > 0) {
        const hints: Record<string, string> = {};
        for (const r of rarLinks) hints[r.url] = r.name;
        const missingTotal = sets.reduce((sum, s) => sum + s.missingParts.length, 0);
        setSelection({
          type: "rar",
          urls: rarLinks.map((r) => r.url),
          label:
            sets.length === 1
              ? sets[0].displayName
              : `${sets[0]?.displayName ?? rarLinks[0].name} (+${sets.length - 1} sets)`,
          pageUrl: "",
          nameHints: hints,
          missingPartsCount: missingTotal,
        });
      } else if (parsed.magnets.length > 0) {
        setSelection({
          type: "magnet",
          urls: [parsed.magnets[0].url],
          label: parsed.magnets[0].name,
          pageUrl: "",
          nameHints: {},
          missingPartsCount: 0,
        });
      } else if (parsed.torrents.length > 0) {
        setSelection({
          type: "torrent",
          urls: [parsed.torrents[0].url],
          label: parsed.torrents[0].name,
          pageUrl: "",
          nameHints: {},
          missingPartsCount: 0,
        });
      }
    },
    [messages, activeJobId, pushMessage],
  );

  // Sandbox control handlers (all attach non-secret fallbackJob for stateless serverless safety!)
  const getFallback = useCallback(() => {
    const cur = activeJobRef.current;
    return cur ? toFallbackSnapshot(cur) : null;
  }, []);

  const handlePause = useCallback(async () => {
    if (!activeJobId) return;
    setBusyAction("pause");
    setActionError(null);
    try {
      const res = await fetch(`/api/jobs/${activeJobId}/pause`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey, fallbackJob: getFallback() }),
      });
      const data = (await res.json()) as { job?: ClientJob; error?: string };
      if (!res.ok) setActionError(data.error ?? "Failed to pause sandbox.");
      else if (data.job) {
        setActiveJob(data.job);
        saveCachedJob(data.job, userRef.current?.id ?? null);
      } else {
        await refreshActiveJob(true);
      }
    } catch {
      setActionError("Network error while pausing sandbox.");
    } finally {
      setBusyAction(null);
      void loadHistory();
    }
  }, [activeJobId, apiKey, getFallback, refreshActiveJob, loadHistory]);

  const handleResume = useCallback(
    async (opts?: {
      relayDest?: CloudDestination;
      password?: string;
      urlOverrides?: Record<string, string>;
    }) => {
      if (!activeJobId) return;
      if (!apiKey.trim() && !userRef.current?.hasE2bApiKey) {
        setSettingsOpen(true);
        return;
      }
      setBusyAction("resume");
      setActionError(null);
      setTickWarning(null);
      try {
        const res = await fetch(`/api/jobs/${activeJobId}/resume`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiKey: apiKey.trim() || undefined,
            password: opts?.password ?? "",
            gdriveToken: readSavedGDriveToken() || undefined,
            relayDest: opts?.relayDest,
            urlOverrides: opts?.urlOverrides,
            fallbackJob: getFallback(),
          }),
        });
        const data = (await res.json()) as { job?: ClientJob; error?: string };
        if (!res.ok) setActionError(data.error ?? "Could not resume sandbox.");
        else if (data.job) {
          setActiveJob(data.job);
          saveCachedJob(data.job, userRef.current?.id ?? null);
        } else {
          setActiveJob((j) => (j ? { ...j, status: "running", error: null } : j));
          await refreshActiveJob(true);
        }
      } catch {
        setActionError("Network error while resuming sandbox.");
      } finally {
        setBusyAction(null);
      }
    },
    [activeJobId, apiKey, getFallback, refreshActiveJob],
  );

  const handleHandoff = useCallback(
    async (opts?: { relayDest?: CloudDestination; password?: string }) => {
      if (!activeJobId) return;
      if (!apiKey.trim() && !userRef.current?.hasE2bApiKey) {
        setSettingsOpen(true);
        return;
      }
      setBusyAction("handoff");
      setActionError(null);
      setTickWarning(null);
      try {
        const res = await fetch(`/api/jobs/${activeJobId}/handoff`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiKey: apiKey.trim() || undefined,
            password: opts?.password ?? "",
            gdriveToken: readSavedGDriveToken() || undefined,
            relayDest: opts?.relayDest,
            fallbackJob: getFallback(),
          }),
        });
        const data = (await res.json()) as { job?: ClientJob; error?: string };
        if (!res.ok) setActionError(data.error ?? "Could not hand off job.");
        else if (data.job) {
          setActiveJob(data.job);
          saveCachedJob(data.job, userRef.current?.id ?? null);
        } else {
          setActiveJob((j) => (j ? { ...j, status: "running", error: null } : j));
          await refreshActiveJob(true);
        }
      } catch {
        setActionError("Network error during handoff.");
      } finally {
        setBusyAction(null);
      }
    },
    [activeJobId, apiKey, getFallback, refreshActiveJob],
  );

  const handleStop = useCallback(async () => {
    if (!activeJobId) return;
    setBusyAction("stop");
    setActionError(null);
    setTickWarning(null);
    try {
      const res = await fetch(`/api/jobs/${activeJobId}/stop`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim() || undefined, fallbackJob: getFallback() }),
      });
      const data = (await res.json().catch(() => ({}))) as { job?: ClientJob };
      if (data.job) {
        setActiveJob(data.job);
        saveCachedJob(data.job, userRef.current?.id ?? null);
      } else {
        await refreshActiveJob(false);
      }
      void loadHistory();
    } finally {
      setBusyAction(null);
    }
  }, [activeJobId, apiKey, getFallback, refreshActiveJob, loadHistory]);

  const handleUpload = useCallback(
    async (dest: CloudDestination) => {
      if (!activeJobId) return;
      setBusyAction("upload");
      setActionError(null);
      setTickWarning(null);
      try {
        const res = await fetch(`/api/jobs/${activeJobId}/upload`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiKey: apiKey.trim() || undefined,
            ...dest,
            fallbackJob: getFallback(),
          }),
        });
        const data = (await res.json()) as { job?: ClientJob; error?: string };
        if (!res.ok) setActionError(data.error ?? "Could not start cloud upload.");
        else {
          if (data.job) {
            setActiveJob(data.job);
            saveCachedJob(data.job, userRef.current?.id ?? null);
          } else {
            setActiveJob((j) => (j ? { ...j, status: "uploading", error: null } : j));
          }
          setInspectorOpen(true);
          setInspectorTab("terminal");
        }
      } catch {
        setActionError("Network error starting cloud upload.");
      } finally {
        setBusyAction(null);
      }
    },
    [activeJobId, apiKey, getFallback],
  );

  // Launch a new sandbox task from PlanCard (server returns hydrated ClientJob WITH sandboxId!)
  const handleLaunch = useCallback(
    async (payload: LaunchPayload) => {
      setPlanError(null);
      setActionError(null);
      setTickWarning(null);
      if (!apiKey.trim() && !userRef.current?.hasE2bApiKey) {
        setSettingsOpen(true);
        return;
      }
      setLaunching(true);
      try {
        const res = await fetch("/api/jobs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiKey: apiKey.trim() || undefined,
            type: payload.selection.type,
            urls: payload.selection.urls,
            nameHints: payload.selection.nameHints,
            label: payload.selection.label,
            pageUrl: payload.selection.pageUrl,
            client: payload.client,
            password: payload.password,
            customHeaders: payload.customHeaders,
            gdriveToken: payload.gdriveToken || readSavedGDriveToken() || undefined,
            endlessMode: payload.endlessMode,
            windowMinutes: payload.windowMinutes,
            concurrency: payload.concurrency,
            bundleMode: payload.bundleMode,
            deliveryMode: payload.deliveryMode,
            relayWatermarkMb: payload.relayWatermarkMb,
            relayExtractSingle: payload.relayExtractSingle,
            relayDest: payload.relayDest,
            volumeName: payload.volumeName,
          }),
        });
        const data = (await res.json()) as { id?: string; job?: ClientJob; error?: string };
        if (!res.ok || !data.id) {
          setPlanError(data.error ?? "Could not launch sandbox job.");
          return;
        }
        setSelection(null);
        if (data.job) {
          saveCachedJob(data.job, userRef.current?.id ?? null);
          setActiveJob(data.job);
        } else {
          setActiveJob(null);
        }
        setActiveJobId(data.id);
        setInspectorOpen(true);
        setInspectorTab("terminal");
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "execution",
          jobId: data.id,
          timestamp: nowIso(),
        });
        void loadHistory();
      } catch {
        setPlanError("Network error while provisioning E2B sandbox. Check your connection and try again.");
      } finally {
        setLaunching(false);
      }
    },
    [apiKey, pushMessage, loadHistory],
  );

  // Promote an opaque link inside a links card to a RAR archive
  const promoteOtherLink = useCallback(
    (msgId: string, link: FoundLink) => {
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== msgId || m.role !== "assistant" || m.kind !== "links") return m;
          const updated = m.links.map((l) =>
            l.url === link.url ? { ...l, kind: "rar" as const } : l,
          );
          return { ...m, links: updated };
        }),
      );
      setSelection((sel) => {
        const cur = sel?.type === "rar" ? sel.urls : [];
        if (cur.includes(link.url)) return sel;
        return {
          type: "rar",
          urls: [...cur, link.url],
          label: sel?.label ?? link.name,
          pageUrl: sel?.pageUrl ?? "",
          nameHints: { ...(sel?.nameHints ?? {}), [link.url]: link.name || link.text },
          missingPartsCount: sel?.missingPartsCount ?? 0,
        };
      });
    },
    [],
  );

  // Main Agent Prompt / Command router
  const submitInput = useCallback(
    async (rawInput: string, opts: { isSample?: boolean; sourceLabel?: string } = {}) => {
      const text = rawInput.trim();
      if (!text) return;
      setComposer("");
      setPlanError(null);

      const lineCount = text.split(/\r?\n/).filter((l) => l.trim()).length;
      const collapsedSummary =
        opts.sourceLabel ??
        (lineCount > 4
          ? `Pasted ${lineCount} lines (${text.split(/\r?\n/)[0].slice(0, 64)}…)`
          : undefined);

      pushMessage({
        id: uid(),
        role: "user",
        text,
        collapsedSummary,
        timestamp: nowIso(),
      });

      const lower = text.toLowerCase();

      // Slash commands
      if (lower === "/help" || lower === "help") {
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "text",
          title: "Available commands & inputs",
          body: "Paste any download page URL, magnet URI, `.torrent` URL, or up to **2,000** multi-part `.rar` / `.r00` / `.7z.001` links directly (or drop a `.txt` list anywhere on this window).",
          bullets: [
            "/scan <url> — scan a page or shared Google Drive folder for links",
            "/deep <url> — crawl up to 24 linked pages on the same host",
            "/attach <sandboxId> — reconnect directly to an existing E2B sandbox",
            "/pause — snapshot the active sandbox now ($0/hr compute billing while paused)",
            "/resume — wake a paused sandbox snapshot with a fresh runtime window",
            "/status — report active job progress, cycle count, and disk headroom",
            "/stop — cancel and permanently destroy the active sandbox",
            "/sample — load an 80-part .rar test manifest (with 1 missing part gap)",
          ],
          timestamp: nowIso(),
        });
        return;
      }

      if (lower === "/sample") {
        ingestBulkText(buildSampleManifest(), { isSample: true });
        return;
      }

      if (lower === "/pause") {
        if (!activeJobId) {
          pushMessage({
            id: uid(),
            role: "assistant",
            kind: "text",
            body: "There is no active sandbox to pause right now.",
            timestamp: nowIso(),
          });
          return;
        }
        await handlePause();
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "text",
          body: "Checkpoint pause triggered. Your files remain preserved in the snapshot with **$0/hr** compute billing until you run `/resume`.",
          timestamp: nowIso(),
        });
        return;
      }

      if (lower === "/resume") {
        if (!activeJobId) {
          pushMessage({
            id: uid(),
            role: "assistant",
            kind: "text",
            body: "No paused job is loaded. Select a paused run from the sidebar first.",
            timestamp: nowIso(),
          });
          return;
        }
        await handleResume();
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "text",
          body: "Waking sandbox snapshot into a fresh runtime window and resuming from saved checkpoints.",
          timestamp: nowIso(),
        });
        return;
      }

      if (lower === "/stop" || lower === "/cancel") {
        if (!activeJobId) {
          pushMessage({
            id: uid(),
            role: "assistant",
            kind: "text",
            body: "No active sandbox is loaded.",
            timestamp: nowIso(),
          });
          return;
        }
        await handleStop();
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "text",
          body: "Sandbox destroyed and marked closed.",
          timestamp: nowIso(),
        });
        return;
      }

      if (lower === "/status") {
        if (!activeJob) {
          pushMessage({
            id: uid(),
            role: "assistant",
            kind: "text",
            body: "No task is currently loaded. Paste a URL or link list to begin.",
            timestamp: nowIso(),
          });
          return;
        }
        const p = activeJob.progress;
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "text",
          title: `Status: ${activeJob.status.toUpperCase()}`,
          body: `**${activeJob.sourceLabel}** — Cycle #${activeJob.cycleCount} (${activeJob.endlessMode ? "Endless Mode ON" : "single-shot"}).`,
          bullets: [
            `Volumes: ${p?.completedVolumes ?? 0} / ${p?.totalVolumes ?? 1} done${
              p?.relayedVolumes ? `, ${p.relayedVolumes} relayed to cloud` : ""
            }${p?.failedVolumes ? `, ${p.failedVolumes} failed` : ""}`,
            `Downloaded: ${formatBytes(p?.downloadedBytes)} · Free sandbox disk: ${formatBytes(p?.diskFreeBytes)}`,
            `Sandbox ID: ${activeJob.sandboxId ?? "pending"}`,
          ],
          timestamp: nowIso(),
        });
        return;
      }

      // Check for explicit /attach, /deep, or /scan
      const attachCmd = text.match(/^\/attach\s+(\S+)/i);
      if (attachCmd) {
        try {
          await attachSandbox(attachCmd[1]);
        } catch (e) {
          pushMessage({
            id: uid(),
            role: "assistant",
            kind: "text",
            title: "Could not attach to sandbox",
            body: e instanceof Error ? e.message : "Failed to reconnect to that E2B sandbox.",
            timestamp: nowIso(),
          });
        }
        return;
      }
      const deepCmd = text.match(/^\/deep\s+(\S+)/i);
      if (deepCmd) {
        await runScan(deepCmd[1], true);
        return;
      }
      const scanCmd = text.match(/^\/scan\s+(\S+)/i);
      if (scanCmd) {
        await runScan(scanCmd[1], false);
        return;
      }

      // Parse URLs & magnets from the input
      const parsed = parseBulkLinks(text);
      const totalDirect = parsed.rars.length + parsed.magnets.length + parsed.torrents.length;

      // Single pasted Google Drive folder URL -> run scanSite first to enumerate files inside (falls back to whole folder)
      if (
        parsed.rars.length === 1 &&
        parsed.magnets.length === 0 &&
        parsed.torrents.length === 0 &&
        parsed.pages.length === 0
      ) {
        const gdRef = parseGoogleDriveUrl(parsed.rars[0].url);
        if (gdRef?.kind === "folder") {
          await runScan(parsed.rars[0].url, false);
          return;
        }
      }

      if (totalDirect > 0) {
        const wantsGDriveDest = /\b(to\s+(?:google\s*)?drive|to\s+gdrive|upload\s+to\s+drive|relay.*drive)\b/i.test(text);
        const wantsS3Dest = /\b(r2|s3|b2|backblaze|cloudflare)\b/i.test(text);
        const wantsRelay = wantsGDriveDest || wantsS3Dest || /\b(relay|100\s*gb|cloud)\b/i.test(text);
        if (wantsS3Dest && !wantsGDriveDest) setPreferredCloudMode("s3");
        else setPreferredCloudMode("gdrive");
        ingestBulkText(text, {
          isSample: opts.isSample,
          deliveryHint: wantsRelay ? "relay" : undefined,
        });
        return;
      }

      if (parsed.pages.length === 1) {
        const wantsDeep = deepScan || /\bdeep\b|\bcrawl\b|\ball pages\b/i.test(text);
        await runScan(parsed.pages[0].url, wantsDeep);
        return;
      }

      if (parsed.pages.length > 1) {
        // Multiple opaque HTTP URLs (possibly redirect/mirror download links without .rar extension!)
        ingestBulkText(text);
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "text",
          body: `I found **${parsed.pages.length}** URLs without an explicit \`.rar\` extension. Expand **"Inspect other page links"** above to promote opaque redirect URLs as archive volumes (Fetch-Agent reads HTTP \`Content-Disposition\` headers inside the sandbox automatically).`,
          timestamp: nowIso(),
        });
        return;
      }

      // Check bare domain like "example.com/downloads"
      const bareDomain = text.match(/\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z]{2,}(?:\/[^\s]*)?)\b/i);
      if (bareDomain && !/\s(limit|hour|bypass|relay|how|what|why)\b/i.test(lower)) {
        const wantsDeep = deepScan || /\bdeep\b/i.test(text);
        await runScan(`https://${bareDomain[1]}`, wantsDeep);
        return;
      }

      // Informational questions about 1-hour limit, huge archives, multi-RAR errors, or relay
      if (/(hour|limit|timeout|bypass|endless|cycle|pause|resume|huge|100\s*gb|200\s*gb|disk|relay|rar|error)/i.test(lower)) {
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "text",
          title: "How Fetch-Agent handles huge multi-hour & 100GB+ .rar downloads",
          body: "E2B enforces a **1-hour continuous runtime** ceiling on Hobby (24h on Pro) — not a 1-hour total lifetime — plus a ~10–25 GiB local disk limit. Fetch-Agent addresses both cleanly:",
          bullets: [
            "Endless Mode (auto pause/resume): Sandboxes launch with E2B's native lifecycle { onTimeout: 'pause', autoResume: true } and proactively checkpoint + pause at minute 53, wait 2.5s, and resume with a fresh 60-minute runtime clock — repeating indefinitely for 4h, 12h, or 48h downloads.",
            "Multi-RAR fixes: Raised the old 30-volume cap to 2,000 volumes, moved URLs from env vars to manifest.tsv (eliminates ARG_MAX/E2BIG crashes), added natural sorting, missing-part gap detection, 1–6× parallel downloads with byte-range resume (curl -C -), exponential backoff retries, immediate HTML/error validation, and multi-set 7-Zip extraction.",
            "100GB+ disk ceiling (Cloud Relay): Attach an S3, Cloudflare R2, Backblaze B2, or rclone remote (Drive/MEGA/SFTP) upfront. Whenever free disk drops below your watermark (e.g. 3 GB), completed volumes stream straight to cloud storage and wipe locally so total archive size is effectively unlimited.",
            "Partial failure safety: If part 73 of 150 fails or expires, the sandbox auto-pauses at $0/hr instead of destroying your 149 finished parts. Swap the bad URL in the Volumes tab and click Retry.",
          ],
          actions: [
            { label: "Try 80-part .rar sample", action: "sample" },
            { label: "Configure E2B key & defaults", action: "settings" },
            { label: "Upload .txt link list", action: "upload_txt" },
          ],
          timestamp: nowIso(),
        });
        return;
      }

      // Default gentle guide
      pushMessage({
        id: uid(),
        role: "assistant",
        kind: "text",
        body: "Paste a **website URL** to scan, a **magnet / `.torrent` link**, or a list of **`.rar` / `.7z` URLs** (up to 2,000 volumes). Type `/help` for slash commands.",
        actions: [
          { label: "Try 80-part .rar sample", action: "sample" },
          { label: "Upload .txt list", action: "upload_txt" },
        ],
        timestamp: nowIso(),
      });
    },
    [
      activeJob,
      activeJobId,
      attachSandbox,
      deepScan,
      handlePause,
      handleResume,
      handleStop,
      ingestBulkText,
      pushMessage,
      runScan,
    ],
  );

  // Handle .txt file upload or drag-and-drop
  const handleFileImport = useCallback(
    async (file: File) => {
      if (file.size > 5 * 1024 * 1024) {
        pushMessage({
          id: uid(),
          role: "assistant",
          kind: "text",
          body: "Link list file is larger than 5 MB. Please upload a plain `.txt` list of URLs.",
          timestamp: nowIso(),
        });
        return;
      }
      const content = await file.text();
      await submitInput(content, { sourceLabel: `Imported ${file.name} (${formatBytes(file.size)})` });
    },
    [pushMessage, submitInput],
  );

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFileImport(file);
    } else {
      const droppedText = e.dataTransfer.getData("text/plain");
      if (droppedText.trim()) setComposer((c) => (c ? `${c}\n${droppedText}` : droppedText));
    }
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (composer.trim()) void submitInput(composer);
    }
  };

  const threadTitle = useMemo(() => {
    if (activeChatRenamed && activeChatTitleOverride) return activeChatTitleOverride;
    if (activeJob) return activeJob.sourceLabel;
    if (selection) return selection.label;
    if (messages.length > 0) return deriveChatTitle(messages, activeJob, selection);
    return "New fetch task";
  }, [activeChatRenamed, activeChatTitleOverride, activeJob, messages, selection]);

  const historyStatusById = useMemo(() => {
    const m = new Map<string, string>();
    for (const h of history) m.set(h.id, h.status);
    if (activeJob) m.set(activeJob.id, activeJob.status);
    return m;
  }, [history, activeJob]);

  const filteredChats = useMemo(() => {
    const q = chatSearch.trim().toLowerCase();
    if (!q) return savedChats;
    return savedChats.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.preview ?? "").toLowerCase().includes(q),
    );
  }, [savedChats, chatSearch]);

  const activeFailedCount = activeJob?.progress?.failedVolumes ?? 0;

  return (
    <div
      className="relative flex h-dvh w-full overflow-hidden bg-[#09090b] text-zinc-100"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {/* Drag-and-drop overlay */}
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-emerald-500/70 bg-[#121216] px-10 py-8 text-center">
            <Upload className="h-8 w-8 text-emerald-400" />
            <p className="text-sm font-semibold text-zinc-100">Drop your .txt link list</p>
            <p className="text-xs text-zinc-400">Up to 2,000 .rar / .7z / magnet URLs parsed instantly</p>
          </div>
        </div>
      )}

      {/* Hidden file picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.lst,.csv,.urls,.m3u,text/plain"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFileImport(f);
          e.target.value = "";
        }}
      />

      {/* Mobile sidebar backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-xs lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* LEFT SIDEBAR */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[264px] shrink-0 flex-col border-r border-white/[0.07] bg-[#0c0c0f] transition-transform duration-200 lg:static lg:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-12 items-center justify-between border-b border-white/[0.06] px-3.5">
          <div className="flex items-center gap-2.5">
            <BrandMark />
            <div className="leading-none">
              <p className="text-sm font-semibold tracking-tight text-zinc-100">Fetch-Agent</p>
              <p className="mt-0.5 text-[10px] text-zinc-500">E2B Archive Runtime</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded-lg p-1 text-zinc-500 hover:text-zinc-200 lg:hidden"
            aria-label="Close sidebar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2 p-3 pb-2">
          <button
            type="button"
            onClick={startNewTask}
            className="flex w-full items-center justify-between rounded-xl border border-white/[0.09] bg-white/[0.03] px-3 py-2 text-xs font-medium text-zinc-100 transition hover:border-emerald-500/40 hover:bg-emerald-500/[0.07]"
          >
            <span className="inline-flex items-center gap-2">
              <Plus className="h-3.5 w-3.5 text-emerald-400" />
              New chat
            </span>
            <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
              ⌘K
            </kbd>
          </button>

          {/* Chats | Runs switcher */}
          <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/[0.06] bg-[#09090b] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setSidebarTab("chats")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1 font-medium transition ${
                sidebarTab === "chats"
                  ? "bg-white/[0.09] text-zinc-100"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              <MessageSquare className="h-3 w-3" />
              Chats
              {savedChats.length > 0 && (
                <span className="font-mono text-[9px] text-zinc-400">{savedChats.length}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSidebarTab("runs")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1 font-medium transition ${
                sidebarTab === "runs"
                  ? "bg-white/[0.09] text-zinc-100"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              <Layers className="h-3 w-3" />
              Runs
              {history.length > 0 && (
                <span className="font-mono text-[9px] text-zinc-400">{history.length}</span>
              )}
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-2.5 pb-3">
          {sidebarTab === "chats" ? (
            <>
              <div className="flex items-center justify-between px-2 pb-1.5 pt-1">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  {user ? "Saved chats" : "Local chats"}
                </p>
                {!user && savedChats.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setAuthModalMode("register");
                      setAuthModalOpen(true);
                    }}
                    className="text-[10px] text-emerald-400 hover:text-emerald-300"
                  >
                    Sync account
                  </button>
                )}
              </div>

              {savedChats.length >= 4 && (
                <div className="relative mb-2 px-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3 w-3 -translate-y-1/2 text-zinc-600" />
                  <input
                    type="text"
                    value={chatSearch}
                    onChange={(e) => setChatSearch(e.target.value)}
                    placeholder="Filter chats…"
                    aria-label="Filter saved chats"
                    className="w-full rounded-lg border border-white/[0.07] bg-[#09090b] py-1 pl-7 pr-2 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-500/40 focus:outline-none"
                  />
                </div>
              )}

              {filteredChats.length === 0 ? (
                <p className="px-2 py-4 text-[11px] leading-relaxed text-zinc-600">
                  {savedChats.length === 0
                    ? user
                      ? "Your conversations & scan results will save automatically to your account."
                      : "Start a chat — or sign in to save your E2B API key and previous chats to your account."
                    : "No chats match that filter."}
                </p>
              ) : (
                <ul className="space-y-0.5">
                  {filteredChats.map((c) => {
                    const selected = activeChatId === c.id;
                    const isEditing = editingChatId === c.id;
                    const jobStatus = c.activeJobId ? historyStatusById.get(c.activeJobId) : undefined;
                    return (
                      <li key={c.id} className="group relative">
                        {isEditing ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void commitRenameChat(c.id, editingChatTitle);
                            }}
                            className="flex items-center gap-1 rounded-xl bg-white/[0.08] px-2 py-1.5"
                          >
                            <input
                              autoFocus
                              type="text"
                              value={editingChatTitle}
                              onChange={(e) => setEditingChatTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") setEditingChatId(null);
                              }}
                              maxLength={140}
                              className="min-w-0 flex-1 bg-transparent text-xs text-zinc-100 focus:outline-none"
                            />
                            <button
                              type="submit"
                              aria-label="Save chat title"
                              className="rounded p-0.5 text-emerald-400 hover:bg-white/10"
                            >
                              <Check className="h-3 w-3" />
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => void openSavedChat(c)}
                              className={`flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                                selected
                                  ? "bg-white/[0.08] text-zinc-100"
                                  : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                              }`}
                            >
                              {loadingChatId === c.id ? (
                                <Loader2 className="mt-1 h-2.5 w-2.5 shrink-0 animate-spin text-emerald-400" />
                              ) : jobStatus ? (
                                <span
                                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${statusDotClass(jobStatus)}`}
                                />
                              ) : (
                                <MessageSquare className="mt-1 h-3 w-3 shrink-0 text-zinc-600" />
                              )}
                              <div className="min-w-0 flex-1 pr-9">
                                <p className="truncate text-xs font-medium text-zinc-200">
                                  {c.title}
                                </p>
                                <p className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-500">
                                  <span className="truncate">
                                    {c.preview ?? `${c.messageCount} msg`}
                                  </span>
                                  <span className="shrink-0 font-mono text-[9px] text-zinc-600">
                                    {formatRelativeShort(c.updatedAt)}
                                  </span>
                                </p>
                              </div>
                            </button>
                            <div className="absolute right-1.5 top-2 flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingChatId(c.id);
                                  setEditingChatTitle(c.title);
                                }}
                                aria-label={`Rename ${c.title}`}
                                className="rounded p-1 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200"
                              >
                                <Pencil className="h-2.5 w-2.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void deleteSavedChat(c.id);
                                }}
                                aria-label={`Delete ${c.title}`}
                                className="rounded p-1 text-zinc-500 hover:bg-white/[0.08] hover:text-rose-400"
                              >
                                <Trash2 className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center justify-between px-2 pb-1.5 pt-1">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Recent runs
                </p>
                <button
                  type="button"
                  onClick={() => void syncLiveSandboxes()}
                  disabled={syncingSandboxes}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-500 transition hover:bg-white/[0.06] hover:text-emerald-300 disabled:opacity-40"
                  title="Discover & reconnect to running or paused E2B sandboxes"
                >
                  <RefreshCw className={`h-2.5 w-2.5 ${syncingSandboxes ? "animate-spin" : ""}`} />
                  Sync E2B
                </button>
              </div>
              {history.length === 0 ? (
                <p className="px-2 py-4 text-[11px] leading-relaxed text-zinc-600">
                  Your sandbox runs will appear here with volume progress &amp; pause/resume checkpoints.
                </p>
              ) : (
                <ul className="space-y-0.5">
                  {history.map((h) => {
                    const selected = activeJobId === h.id;
                    const isRunning = ACTIVE_STATUSES.includes(h.status);
                    return (
                      <li key={h.id} className="group relative">
                        <button
                          type="button"
                          onClick={() => void openHistoryJob(h)}
                          className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                            selected
                              ? "bg-white/[0.08] text-zinc-100"
                              : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                          }`}
                        >
                          <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${statusDotClass(h.status)}`} />
                          <div className="min-w-0 flex-1 pr-4">
                            <p className="truncate text-xs font-medium text-zinc-200">
                              {h.resultName ?? h.sourceLabel}
                            </p>
                            <p className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-zinc-500">
                              <span className="uppercase">{h.sourceType}</span>
                              {h.totalVolumes > 1 && (
                                <span>
                                  {h.completedVolumes}/{h.totalVolumes}
                                </span>
                              )}
                              {h.cycleCount > 1 && <span className="text-emerald-400/80">C{h.cycleCount}</span>}
                              {h.deliveryMode === "relay" && <span className="text-sky-400/80">relay</span>}
                            </p>
                          </div>
                        </button>
                        {!isRunning && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteHistoryJob(h.id);
                            }}
                            aria-label={`Remove ${h.sourceLabel}`}
                            className="absolute right-2 top-2 rounded p-1 text-zinc-600 opacity-0 transition hover:bg-white/[0.08] hover:text-rose-400 group-hover:opacity-100"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>

        {/* Bottom Account & Settings Cards */}
        <div className="space-y-1.5 border-t border-white/[0.06] p-2.5">
          <div className="flex items-center gap-1.5">
            {user ? (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.02] px-2.5 py-2 text-left transition hover:border-emerald-500/35 hover:bg-white/[0.05]"
              >
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                  {getUserInitials(user)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-zinc-100">{user.displayName}</p>
                  <p className="flex items-center gap-1 truncate text-[10px] text-zinc-500">
                    {user.hasE2bApiKey ? (
                      <>
                        <Lock className="h-2.5 w-2.5 shrink-0 text-emerald-400" />
                        <span className="truncate font-mono text-emerald-400/90">
                          {user.e2bApiKeyHint ?? "Key saved"}
                        </span>
                      </>
                    ) : (
                      <span className="truncate text-amber-400/90">No saved E2B key</span>
                    )}
                  </p>
                </div>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAuthModalMode("login");
                  setAuthModalOpen(true);
                }}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.07] px-3 py-2 text-left transition hover:border-emerald-500/45 hover:bg-emerald-500/[0.12]"
              >
                <LogIn className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-emerald-200">Sign in</p>
                  <p className="truncate text-[10px] text-emerald-300/70">Save key &amp; chats</p>
                </div>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="Sandbox & E2B settings"
              aria-label="Open sandbox settings"
              className="flex h-[46px] w-[40px] shrink-0 items-center justify-center rounded-xl border border-white/[0.07] bg-white/[0.02] text-zinc-400 transition hover:border-white/[0.18] hover:bg-white/[0.06] hover:text-zinc-100"
            >
              <Settings2 className="h-4 w-4" />
            </button>
          </div>

          {!user && (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[10px] text-zinc-500 transition hover:bg-white/[0.04] hover:text-zinc-300"
            >
              <KeyRound className={`h-3 w-3 shrink-0 ${hasAnyApiKey ? "text-emerald-400" : "text-amber-400"}`} />
              <span className="truncate">
                {hasAnyApiKey ? "Session E2B key ready" : "Guest mode · add E2B key"}
              </span>
            </button>
          )}
        </div>
      </aside>

      {/* CENTER CONVERSATION PANE */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-white/[0.06] bg-[#09090b]/90 px-4 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 lg:hidden"
              aria-label="Open sidebar"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-xs font-medium text-zinc-200">{threadTitle}</h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="hidden items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-300 transition hover:border-emerald-500/40 md:inline-flex"
            >
              <InfinityIcon className={`h-3 w-3 ${defaults.endlessMode ? "text-emerald-400" : "text-zinc-500"}`} />
              {defaults.endlessMode ? "Endless Mode" : "Single-shot"}
            </button>

            {user ? (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-emerald-500/40 hover:bg-white/[0.07]"
                title={`${user.displayName} (${user.email})`}
              >
                <span className="flex h-4 w-4 items-center justify-center rounded bg-emerald-500/20 text-[9px] font-semibold text-emerald-300">
                  {getUserInitials(user)}
                </span>
                <span className="hidden max-w-[100px] truncate sm:inline">{user.displayName}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAuthModalMode("login");
                  setAuthModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/20"
              >
                <LogIn className="h-3 w-3" />
                <span>Sign in</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                inspectorOpen
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                  : "border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.07]"
              }`}
              aria-label="Toggle sandbox inspector"
            >
              {inspectorOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" />
              ) : (
                <PanelRight className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">Inspector</span>
              {activeFailedCount > 0 && (
                <span className="rounded-full bg-rose-500/25 px-1.5 font-mono text-[10px] text-rose-300">
                  {activeFailedCount}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Scrollable Message Thread */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {messages.length === 0 ? (
            /* EMPTY / WELCOME STATE */
            <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-5 py-12">
              <div className="mb-8 space-y-3">
                <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/[0.07] px-3 py-1 text-[11px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Autonomous E2B Archive Agent
                </div>
                <h2 className="text-3xl font-semibold tracking-tight text-zinc-100 sm:text-4xl">
                  What should I fetch?
                </h2>
                <p className="max-w-xl text-sm leading-relaxed text-zinc-400">
                  Scan a download page, paste direct <span className="text-zinc-200">Google Drive files or folders</span>, drop a <code className="font-mono text-zinc-300">.txt</code> manifest, or paste up to{" "}
                  <span className="text-zinc-200">2,000 multi-part .rar / .7z files</span> or magnets. Runs inside your own E2B sandbox with automatic pause/resume past the 1-hour limit and direct Google Drive / S3 delivery.
                </p>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => void submitInput("/sample", { sourceLabel: "Test sample 80-part .rar manifest" })}
                  className="group flex flex-col items-start rounded-2xl border border-white/[0.08] bg-[#121216] p-4 text-left transition hover:border-emerald-500/40 hover:bg-[#15151a]"
                >
                  <Layers className="mb-2.5 h-4 w-4 text-emerald-400" />
                  <p className="text-xs font-semibold text-zinc-100">Test 80-part .rar set</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                    Preview natural sorting, grouping &amp; missing-volume gap detection.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void submitInput("How do I bypass the 1 hour E2B limit for a 150GB archive?")
                  }
                  className="group flex flex-col items-start rounded-2xl border border-white/[0.08] bg-[#121216] p-4 text-left transition hover:border-sky-500/40 hover:bg-[#15151a]"
                >
                  <CloudUpload className="mb-2.5 h-4 w-4 text-sky-400" />
                  <p className="text-xs font-semibold text-zinc-100">100GB+ &amp; ∞ runtime</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                    See how Endless Mode cycling &amp; Cloud Relay eliminate time and disk caps.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="group flex flex-col items-start rounded-2xl border border-white/[0.08] bg-[#121216] p-4 text-left transition hover:border-white/20 hover:bg-[#15151a]"
                >
                  <FileText className="mb-2.5 h-4 w-4 text-zinc-300" />
                  <p className="text-xs font-semibold text-zinc-100">Import .txt link list</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                    Load hundreds of direct .rar URLs at once — or drag &amp; drop here.
                  </p>
                </button>
              </div>

              <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] text-zinc-500">
                <span className="inline-flex items-center gap-1.5">
                  <FolderArchive className="h-3.5 w-3.5 text-zinc-600" />
                  manifest.tsv (no ARG_MAX errors)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <InfinityIcon className="h-3.5 w-3.5 text-zinc-600" />
                  Auto pause/resume @ 53m
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-zinc-600" />
                  Byte-range resume &amp; partial retry
                </span>
              </div>
            </div>
          ) : (
            /* ACTIVE THREAD */
            <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6">
              {messages.map((m) => {
                if (m.role === "user") {
                  const isLong = Boolean(m.collapsedSummary);
                  const expanded = Boolean(expandedUserMsgs[m.id]);
                  return (
                    <div key={m.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-md border border-white/[0.09] bg-zinc-900 px-4 py-2.5 text-xs leading-relaxed text-zinc-100">
                        {isLong && !expanded ? (
                          <div className="flex items-center gap-2.5">
                            <span className="font-medium">{m.collapsedSummary}</span>
                            <button
                              type="button"
                              onClick={() => setExpandedUserMsgs((x) => ({ ...x, [m.id]: true }))}
                              className="shrink-0 text-[11px] text-emerald-400 hover:underline"
                            >
                              Show raw
                            </button>
                          </div>
                        ) : (
                          <>
                            <p className="whitespace-pre-wrap break-all font-sans">{m.text}</p>
                            {isLong && (
                              <button
                                type="button"
                                onClick={() => setExpandedUserMsgs((x) => ({ ...x, [m.id]: false }))}
                                className="mt-1.5 text-[11px] text-zinc-400 hover:underline"
                              >
                                Collapse
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                }

                if (m.kind === "text") {
                  return (
                    <div key={m.id} className="flex items-start gap-3">
                      <div className="mt-0.5 shrink-0">
                        <BrandMark />
                      </div>
                      <div className="min-w-0 flex-1 space-y-2.5 pt-0.5 text-xs leading-relaxed text-zinc-300">
                        {m.title && <p className="text-sm font-semibold text-zinc-100">{m.title}</p>}
                        <RichInlineText text={m.body} />
                        {m.bullets && m.bullets.length > 0 && (
                          <ul className="space-y-1.5 rounded-xl border border-white/[0.07] bg-[#121216] p-3.5 text-xs text-zinc-300">
                            {m.bullets.map((b, i) => (
                              <li key={i} className="flex items-start gap-2">
                                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-emerald-400" />
                                <span className="leading-relaxed">{b}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {m.actions && m.actions.length > 0 && (
                          <div className="flex flex-wrap gap-2 pt-0.5">
                            {m.actions.map((a) => (
                              <button
                                key={a.label}
                                type="button"
                                onClick={() => {
                                  if (a.action === "settings") setSettingsOpen(true);
                                  if (a.action === "sample")
                                    void submitInput("/sample", {
                                      sourceLabel: "Test sample 80-part .rar manifest",
                                    });
                                  if (a.action === "upload_txt") fileInputRef.current?.click();
                                  if (a.action === "relay_mode") setPreferredDeliveryMode("relay");
                                }}
                                className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] font-medium text-zinc-200 transition hover:border-emerald-500/40 hover:text-emerald-300"
                              >
                                {a.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }

                if (m.kind === "scanning") {
                  return (
                    <div key={m.id} className="flex items-start gap-3">
                      <div className="mt-0.5 shrink-0">
                        <BrandMark />
                      </div>
                      <div className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#121216] px-4 py-3 text-xs text-zinc-300">
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-emerald-400" />
                        <div className="min-w-0">
                          <p className="font-medium text-zinc-100">
                            Running <code className="font-mono text-emerald-300">scan_site</code>
                            {m.deep ? " (deep crawl up to 24 pages)" : ""}…
                          </p>
                          <p className="truncate font-mono text-[11px] text-zinc-500">{m.url}</p>
                        </div>
                      </div>
                    </div>
                  );
                }

                if (m.kind === "links") {
                  return (
                    <div key={m.id} className="flex items-start gap-3">
                      <div className="mt-0.5 shrink-0">
                        <BrandMark />
                      </div>
                      <div className="min-w-0 flex-1">
                        <ArchiveSetsCard
                          toolName={m.toolName}
                          pageUrl={m.pageUrl}
                          title={m.title}
                          pagesScanned={m.pagesScanned}
                          links={m.links}
                          warnings={m.warnings}
                          selection={selection}
                          onSelect={setSelection}
                          onPromoteOtherLink={(l) => promoteOtherLink(m.id, l)}
                          onContinueToPlan={() =>
                            planRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
                          }
                          isSample={m.isSample}
                        />
                      </div>
                    </div>
                  );
                }

                if (m.kind === "execution") {
                  return (
                    <div key={m.id} className="flex items-start gap-3">
                      <div className="mt-0.5 shrink-0">
                        <BrandMark />
                      </div>
                      <div className="min-w-0 flex-1">
                        {activeJob && activeJob.id === m.jobId ? (
                          <ExecutionCard
                            job={activeJob}
                            apiKey={apiKey}
                            hasSavedApiKey={hasSavedApiKey}
                            onOpenSettings={() => setSettingsOpen(true)}
                            onOpenInspector={(t) => {
                              setInspectorTab(t);
                              setInspectorOpen(true);
                            }}
                            onPause={() => void handlePause()}
                            onResume={(o) => void handleResume(o)}
                            onHandoff={(o) => void handleHandoff(o)}
                            onStop={() => void handleStop()}
                            onUpload={(dest) => void handleUpload(dest)}
                            onRefresh={() => void refreshActiveJob(true)}
                            busyAction={busyAction}
                            actionError={actionError}
                            tickWarning={tickWarning}
                          />
                        ) : (
                          <div className="flex items-center gap-2.5 rounded-2xl border border-white/[0.08] bg-[#121216] px-4 py-4 text-xs text-zinc-400">
                            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                            Connecting to sandbox job…
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }

                return null;
              })}

              {/* Active Execution Plan Card appears smoothly once a source is selected */}
              {selection && (
                <div ref={planRef} className="flex items-start gap-3">
                  <div className="mt-0.5 shrink-0">
                    <BrandMark />
                  </div>
                  <div className="min-w-0 flex-1">
                    <PlanCard
                      selection={selection}
                      apiKey={apiKey}
                      hasSavedApiKey={hasSavedApiKey}
                      savedKeyHint={user?.e2bApiKeyHint ?? null}
                      onOpenSettings={() => setSettingsOpen(true)}
                      defaultEndless={defaults.endlessMode}
                      defaultWindow={defaults.windowMinutes}
                      defaultConcurrency={defaults.concurrency}
                      defaultDeliveryMode={preferredDeliveryMode}
                      defaultCloudMode={preferredCloudMode}
                      onLaunch={(p) => void handleLaunch(p)}
                      launching={launching}
                      error={planError}
                    />
                  </div>
                </div>
              )}

              <div ref={threadEndRef} />
            </div>
          )}
        </div>

        {/* BOTTOM PINNED AGENT COMPOSER */}
        <div className="shrink-0 bg-gradient-to-t from-[#09090b] via-[#09090b] to-transparent px-4 pb-3 pt-2 sm:px-6">
          <div className="mx-auto max-w-3xl">
            <div className="overflow-hidden rounded-2xl border border-white/[0.11] bg-[#121216] shadow-xl shadow-black/40 transition focus-within:border-emerald-500/50 focus-within:ring-2 focus-within:ring-emerald-500/10">
              <textarea
                ref={textareaRef}
                rows={1}
                value={composer}
                onChange={(e) => setComposer(e.target.value)}
                onKeyDown={onComposerKeyDown}
                placeholder="Paste a Google Drive link, webpage URL, magnet, or 1–2,000 .rar URLs… (or /help)"
                aria-label="Agent prompt or download links"
                className="block max-h-40 w-full resize-none bg-transparent px-4 pb-2 pt-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-400 transition hover:bg-white/[0.07] hover:text-zinc-200"
                    title="Import a .txt file containing URLs"
                  >
                    <Upload className="h-3 w-3" />
                    <span className="hidden sm:inline">.txt list</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDeepScan((v) => !v)}
                    aria-pressed={deepScan}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                      deepScan
                        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                        : "border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-200"
                    }`}
                    title="Follow up to 24 linked pages on the same host when scanning"
                  >
                    <Globe className="h-3 w-3" />
                    Deep scan
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <span className="hidden font-mono text-[10px] text-zinc-600 sm:inline">
                    Enter to send · /help
                  </span>
                  <button
                    type="button"
                    disabled={!composer.trim()}
                    onClick={() => void submitInput(composer)}
                    aria-label="Send to Fetch-Agent"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500 text-zinc-950 transition hover:bg-emerald-400 disabled:bg-white/[0.07] disabled:text-zinc-600"
                  >
                    <ArrowUp className="h-4 w-4 stroke-[2.5]" />
                  </button>
                </div>
              </div>
            </div>
            <p className="mt-2 text-center text-[10px] text-zinc-600">
              Only download content you have the right to access ·{" "}
              {user
                ? "Signed in — chats auto-save & API keys are encrypted with AES-256-GCM."
                : "Sign in to save your encrypted E2B API key & previous chats."}
            </p>
          </div>
        </div>
      </div>

      {/* RIGHT SANDBOX INSPECTOR */}
      {inspectorOpen && (
        <>
          <div
            className="fixed inset-0 z-30 bg-black/60 backdrop-blur-xs xl:hidden"
            onClick={() => setInspectorOpen(false)}
          />
          <div className="fixed inset-y-0 right-0 z-40 w-[min(420px,92vw)] xl:static xl:w-[400px] xl:shrink-0">
            <SandboxInspector
              job={activeJob}
              tab={inspectorTab}
              setTab={setInspectorTab}
              onClose={() => setInspectorOpen(false)}
              onRetryWithOverrides={(overrides) => void handleResume({ urlOverrides: overrides })}
              busyAction={busyAction}
            />
          </div>
        </>
      )}

      {/* SETTINGS MODAL */}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        apiKey={apiKey}
        setApiKey={setApiKey}
        rememberKey={rememberKey}
        setRememberKey={setRememberKey}
        defaults={defaults}
        setDefaults={handleDefaultsChange}
        storageBackend={storageBackend}
        user={user}
        onOpenAuth={(m) => {
          setAuthModalMode(m);
          setAuthModalOpen(true);
        }}
        onSaveAccountKey={handleSaveAccountKey}
        onAttachSandbox={attachSandbox}
      />

      {/* ACCOUNT / AUTH MODAL */}
      <AuthModal
        key={`${user?.id ?? "guest"}-${authModalMode}-${authModalOpen ? "open" : "closed"}`}
        open={authModalOpen}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
        user={user}
        storageInfo={storageInfo}
        sessionApiKey={apiKey}
        defaults={defaults}
        onAuthenticated={handleAuthenticated}
        onUserUpdated={(u, info) => {
          setUser(u);
          userRef.current = u;
          if (info) setStorageInfo(info);
        }}
        onSignedOut={handleSignedOut}
      />
    </div>
  );
}

/** Tiny safe inline formatter for **bold** and `code` spans inside assistant replies. */
function RichInlineText({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <p className="leading-relaxed text-zinc-300">
      {parts.map((part, i) => {
        if (part.startsWith("**") && part.endsWith("**")) {
          return (
            <strong key={i} className="font-semibold text-zinc-100">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith("`") && part.endsWith("`")) {
          return (
            <code
              key={i}
              className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[11px] text-emerald-300"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </p>
  );
}
