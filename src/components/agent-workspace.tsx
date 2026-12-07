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
  CloudUpload,
  FileText,
  FolderArchive,
  Globe,
  Infinity as InfinityIcon,
  KeyRound,
  Layers,
  Loader2,
  Menu,
  PanelRight,
  PanelRightClose,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  ACTIVE_STATUSES,
  formatBytes,
  type ClientJob,
  type CloudDestination,
  type DeliveryMode,
  type HistoryItem,
} from "@/lib/client-types";
import { groupArchiveSets, parseBulkLinks } from "@/lib/rar-utils";
import type { FoundLink, ScanResult } from "@/lib/scan";
import { ArchiveSetsCard, type ActiveSelection } from "./archive-sets-card";
import { ExecutionCard } from "./execution-card";
import { PlanCard, type LaunchPayload } from "./plan-card";
import { SandboxInspector, type InspectorTab } from "./sandbox-inspector";
import { SettingsModal, type AgentDefaults } from "./settings-modal";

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
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("terminal");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [storageBackend, setStorageBackend] = useState<"postgres" | "local" | null>(null);

  // Credentials & defaults (in-memory + optional sessionStorage)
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
  const [planError, setPlanError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [expandedUserMsgs, setExpandedUserMsgs] = useState<Record<string, boolean>>({});

  // Jobs state
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<ClientJob | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const threadEndRef = useRef<HTMLDivElement>(null);
  const planRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const tickCounterRef = useRef(0);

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

  // Check health / storage backend
  useEffect(() => {
    fetch("/api/health", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { backend?: "postgres" | "local" }) => {
        if (d.backend) setStorageBackend(d.backend);
      })
      .catch(() => undefined);
  }, []);

  // Load run history
  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch("/api/jobs", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { jobs: HistoryItem[] };
        setHistory(data.jobs ?? []);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/jobs", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { jobs?: HistoryItem[] } | null) => {
        if (!cancelled && data?.jobs) setHistory(data.jobs);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Refresh active job (with automatic serverless heartbeat fallback!)
  const refreshActiveJob = useCallback(async () => {
    if (!activeJobId) return;
    try {
      const useTick =
        activeJob &&
        ACTIVE_STATUSES.includes(activeJob.status) &&
        activeJob.serverTracked === false &&
        Boolean(apiKey.trim()) &&
        tickCounterRef.current % 2 === 0;
      tickCounterRef.current++;

      const res = useTick
        ? await fetch(`/api/jobs/${activeJobId}/tick`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ apiKey }),
            cache: "no-store",
          })
        : await fetch(`/api/jobs/${activeJobId}`, { cache: "no-store" });

      if (res.ok) {
        const data = (await res.json()) as { job: ClientJob };
        setActiveJob(data.job);
      }
    } catch {
      /* ignore transient */
    }
  }, [activeJobId, activeJob, apiKey]);

  const activeStatus = activeJob?.status;
  const shouldPoll = Boolean(activeJobId && (!activeStatus || ACTIVE_STATUSES.includes(activeStatus)));

  useEffect(() => {
    if (!shouldPoll) return;
    const immediate = window.setTimeout(() => {
      void refreshActiveJob();
    }, 0);
    const t = window.setInterval(() => {
      void refreshActiveJob();
    }, 2500);
    return () => {
      window.clearTimeout(immediate);
      window.clearInterval(t);
    };
  }, [shouldPoll, refreshActiveJob]);

  useEffect(() => {
    if (!activeStatus || ACTIVE_STATUSES.includes(activeStatus)) return;
    let cancelled = false;
    fetch("/api/jobs", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { jobs?: HistoryItem[] } | null) => {
        if (!cancelled && data?.jobs) setHistory(data.jobs);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeStatus]);

  // Keyboard shortcut Cmd/Ctrl+K -> new task
  const startNewTask = useCallback(() => {
    setMessages([]);
    setSelection(null);
    setActiveJobId(null);
    setActiveJob(null);
    setPlanError(null);
    setActionError(null);
    setPreferredDeliveryMode("sandbox");
    setSidebarOpen(false);
    setTimeout(() => textareaRef.current?.focus(), 60);
  }, []);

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

  // Select a historical run from sidebar
  const openHistoryJob = useCallback(async (item: HistoryItem) => {
    setSidebarOpen(false);
    setSelection(null);
    setPlanError(null);
    setActionError(null);
    setActiveJobId(item.id);
    setActiveJob(null);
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
      if (res.ok) setActiveJob(((await res.json()) as { job: ClientJob }).job);
    } catch {
      /* ignore */
    }
  }, []);

  const deleteHistoryJob = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/jobs/${id}`, { method: "DELETE" });
        if (res.ok) {
          setHistory((h) => h.filter((x) => x.id !== id));
          if (activeJobId === id) {
            startNewTask();
          }
        }
      } catch {
        /* ignore */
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

  // Sandbox control handlers
  const handlePause = useCallback(async () => {
    if (!activeJobId) return;
    setBusyAction("pause");
    setActionError(null);
    try {
      const res = await fetch(`/api/jobs/${activeJobId}/pause`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) setActionError(data.error ?? "Failed to pause sandbox.");
      else await refreshActiveJob();
    } catch {
      setActionError("Network error while pausing sandbox.");
    } finally {
      setBusyAction(null);
      void loadHistory();
    }
  }, [activeJobId, apiKey, refreshActiveJob, loadHistory]);

  const handleResume = useCallback(
    async (opts?: {
      relayDest?: CloudDestination;
      password?: string;
      urlOverrides?: Record<string, string>;
    }) => {
      if (!activeJobId) return;
      if (!apiKey.trim()) {
        setSettingsOpen(true);
        return;
      }
      setBusyAction("resume");
      setActionError(null);
      try {
        const res = await fetch(`/api/jobs/${activeJobId}/resume`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiKey,
            password: opts?.password ?? "",
            relayDest: opts?.relayDest,
            urlOverrides: opts?.urlOverrides,
          }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) setActionError(data.error ?? "Could not resume sandbox.");
        else {
          setActiveJob((j) => (j ? { ...j, status: "running", error: null } : j));
          await refreshActiveJob();
        }
      } catch {
        setActionError("Network error while resuming sandbox.");
      } finally {
        setBusyAction(null);
      }
    },
    [activeJobId, apiKey, refreshActiveJob],
  );

  const handleHandoff = useCallback(
    async (opts?: { relayDest?: CloudDestination; password?: string }) => {
      if (!activeJobId) return;
      if (!apiKey.trim()) {
        setSettingsOpen(true);
        return;
      }
      setBusyAction("handoff");
      setActionError(null);
      try {
        const res = await fetch(`/api/jobs/${activeJobId}/handoff`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiKey,
            password: opts?.password ?? "",
            relayDest: opts?.relayDest,
          }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) setActionError(data.error ?? "Could not hand off job.");
        else {
          setActiveJob((j) => (j ? { ...j, status: "running", error: null } : j));
          await refreshActiveJob();
        }
      } catch {
        setActionError("Network error during handoff.");
      } finally {
        setBusyAction(null);
      }
    },
    [activeJobId, apiKey, refreshActiveJob],
  );

  const handleStop = useCallback(async () => {
    if (!activeJobId) return;
    setBusyAction("stop");
    setActionError(null);
    try {
      await fetch(`/api/jobs/${activeJobId}/stop`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey }),
      });
      await refreshActiveJob();
      void loadHistory();
    } finally {
      setBusyAction(null);
    }
  }, [activeJobId, apiKey, refreshActiveJob, loadHistory]);

  const handleUpload = useCallback(
    async (dest: CloudDestination) => {
      if (!activeJobId) return;
      setBusyAction("upload");
      setActionError(null);
      try {
        const res = await fetch(`/api/jobs/${activeJobId}/upload`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ apiKey, ...dest }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) setActionError(data.error ?? "Could not start cloud upload.");
        else {
          setActiveJob((j) => (j ? { ...j, status: "uploading", error: null } : j));
          setInspectorOpen(true);
          setInspectorTab("terminal");
        }
      } catch {
        setActionError("Network error starting cloud upload.");
      } finally {
        setBusyAction(null);
      }
    },
    [activeJobId, apiKey],
  );

  // Launch a new sandbox task from PlanCard
  const handleLaunch = useCallback(
    async (payload: LaunchPayload) => {
      setPlanError(null);
      setActionError(null);
      if (!apiKey.trim()) {
        setSettingsOpen(true);
        return;
      }
      setLaunching(true);
      try {
        const res = await fetch("/api/jobs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiKey,
            type: payload.selection.type,
            urls: payload.selection.urls,
            nameHints: payload.selection.nameHints,
            label: payload.selection.label,
            pageUrl: payload.selection.pageUrl,
            client: payload.client,
            password: payload.password,
            customHeaders: payload.customHeaders,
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
        const data = (await res.json()) as { id?: string; error?: string };
        if (!res.ok || !data.id) {
          setPlanError(data.error ?? "Could not launch sandbox job.");
          return;
        }
        setSelection(null);
        setActiveJob(null);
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
        setPlanError("Network error while creating sandbox job.");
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
            "/scan <url> — scan a single page for archives, magnets, and .torrent files",
            "/deep <url> — crawl up to 24 linked pages on the same host",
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

      // Check for explicit /deep or /scan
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

      if (totalDirect > 0) {
        const wantsRelay = /\b(relay|r2|s3|b2|drive|100\s*gb|cloud)\b/i.test(text);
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
    if (activeJob) return activeJob.sourceLabel;
    if (selection) return selection.label;
    return "New fetch task";
  }, [activeJob, selection]);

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

        <div className="p-3">
          <button
            type="button"
            onClick={startNewTask}
            className="flex w-full items-center justify-between rounded-xl border border-white/[0.09] bg-white/[0.03] px-3 py-2 text-xs font-medium text-zinc-100 transition hover:border-emerald-500/40 hover:bg-emerald-500/[0.07]"
          >
            <span className="inline-flex items-center gap-2">
              <Plus className="h-3.5 w-3.5 text-emerald-400" />
              New task
            </span>
            <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
              ⌘K
            </kbd>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-2.5 pb-3">
          <p className="px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Recent runs
          </p>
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
        </div>

        {/* Bottom Settings / Key Card */}
        <div className="border-t border-white/[0.06] p-2.5">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex w-full items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-left transition hover:border-white/[0.15] hover:bg-white/[0.04]"
          >
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.05]">
              <KeyRound className={`h-3.5 w-3.5 ${apiKey.trim() ? "text-emerald-400" : "text-amber-400"}`} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-zinc-200">
                {apiKey.trim() ? "E2B key connected" : "Add E2B API key"}
              </p>
              <p className="truncate text-[10px] text-zinc-500">
                {defaults.endlessMode ? `Endless · ${defaults.windowMinutes}m cycles` : `${defaults.windowMinutes}m TTL`} · {defaults.concurrency}× conc.
              </p>
            </div>
            <Settings2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          </button>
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
              className="hidden items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-300 transition hover:border-emerald-500/40 sm:inline-flex"
            >
              <InfinityIcon className={`h-3 w-3 ${defaults.endlessMode ? "text-emerald-400" : "text-zinc-500"}`} />
              {defaults.endlessMode ? "Endless Mode" : "Single-shot"}
            </button>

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
                  Scan a download page, drop a <code className="font-mono text-zinc-300">.txt</code> manifest, or paste up to{" "}
                  <span className="text-zinc-200">2,000 multi-part .rar / .7z files</span> or magnets. Runs inside your own E2B sandbox with automatic pause/resume past the 1-hour limit.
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
                            busyAction={busyAction}
                            actionError={actionError}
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
                      onOpenSettings={() => setSettingsOpen(true)}
                      defaultEndless={defaults.endlessMode}
                      defaultWindow={defaults.windowMinutes}
                      defaultConcurrency={defaults.concurrency}
                      defaultDeliveryMode={preferredDeliveryMode}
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
                placeholder="Paste a webpage URL, magnet link, or 1–2,000 .rar URLs… (or /help)"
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
              Only download content you have the right to access · API keys &amp; cloud credentials live strictly in memory.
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
        setDefaults={setDefaults}
        storageBackend={storageBackend}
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
