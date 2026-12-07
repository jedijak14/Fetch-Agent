"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileArchive,
  Globe,
  Link2,
  Magnet,
  Plus,
  Search,
} from "lucide-react";
import type { SourceType } from "@/lib/client-types";
import { groupArchiveSets, type ArchiveSet } from "@/lib/rar-utils";
import type { FoundLink } from "@/lib/scan";

export type ActiveSelection = {
  type: SourceType;
  urls: string[];
  label: string;
  pageUrl: string;
  nameHints: Record<string, string>;
  missingPartsCount: number;
};

const FORMAT_LABELS: Record<string, string> = {
  "part-rar": "RAR split (.partN.rar)",
  "classic-rar": "RAR classic (.rar + .rNN)",
  "split-7z": "7-Zip split (.7z.NNN)",
  "split-zip": "ZIP split (.zip.NNN)",
  "split-num": "Numeric split (.NNN)",
  gdrive: "Google Drive file",
  "gdrive-folder": "Google Drive folder",
  "direct-file": "Direct file",
  single: "Archive",
};

export function ArchiveSetsCard({
  toolName,
  pageUrl,
  title,
  pagesScanned,
  links,
  warnings,
  selection,
  onSelect,
  onPromoteOtherLink,
  onContinueToPlan,
  isSample,
}: {
  toolName: "scan_site" | "parse_links";
  pageUrl?: string;
  title?: string;
  pagesScanned?: number;
  links: FoundLink[];
  warnings: string[];
  selection: ActiveSelection | null;
  onSelect: (next: ActiveSelection | null) => void;
  onPromoteOtherLink?: (link: FoundLink) => void;
  onContinueToPlan?: () => void;
  isSample?: boolean;
}) {
  const [expandedSets, setExpandedSets] = useState<Record<string, boolean>>({});
  const [setFilter, setSetFilter] = useState<Record<string, string>>({});
  const [showOthers, setShowOthers] = useState(false);
  const [otherQuery, setOtherQuery] = useState("");

  const rarLinks = useMemo(() => links.filter((l) => l.kind === "rar"), [links]);
  const magnets = useMemo(() => links.filter((l) => l.kind === "magnet"), [links]);
  const torrents = useMemo(() => links.filter((l) => l.kind === "torrent"), [links]);
  const others = useMemo(() => links.filter((l) => l.kind === "other"), [links]);

  const archiveSets = useMemo(() => groupArchiveSets(rarLinks), [rarLinks]);

  const nameHints = useMemo(() => {
    const map: Record<string, string> = {};
    for (const l of rarLinks) map[l.url] = l.name || l.text;
    return map;
  }, [rarLinks]);

  const selectedSet = useMemo(() => new Set(selection?.urls ?? []), [selection]);

  function selectAllRars() {
    if (rarLinks.length === 0) return;
    const allSelected = selection?.type === "rar" && rarLinks.every((r) => selectedSet.has(r.url));
    if (allSelected) {
      onSelect(null);
      return;
    }
    const missingTotal = archiveSets.reduce((sum, s) => sum + s.missingParts.length, 0);
    onSelect({
      type: "rar",
      urls: rarLinks.map((r) => r.url),
      label:
        archiveSets.length === 1
          ? archiveSets[0].displayName
          : `${archiveSets[0]?.displayName ?? rarLinks[0].name} (+${archiveSets.length - 1} sets)`,
      pageUrl: pageUrl ?? "",
      nameHints,
      missingPartsCount: missingTotal,
    });
  }

  function toggleArchiveSet(set: ArchiveSet<FoundLink>) {
    const setUrls = set.items.map((i) => i.url);
    const currentUrls = selection?.type === "rar" ? selection.urls : [];
    const cur = new Set(currentUrls);
    const allIn = setUrls.every((u) => cur.has(u));
    if (allIn) {
      setUrls.forEach((u) => cur.delete(u));
    } else {
      setUrls.forEach((u) => cur.add(u));
    }
    const nextUrls = [...cur];
    if (nextUrls.length === 0) {
      onSelect(null);
      return;
    }
    onSelect({
      type: "rar",
      urls: nextUrls,
      label: set.displayName,
      pageUrl: pageUrl ?? "",
      nameHints,
      missingPartsCount: allIn ? 0 : set.missingParts.length,
    });
  }

  function toggleSingleVolume(item: FoundLink, parentSet: ArchiveSet<FoundLink>) {
    const cur = new Set(selection?.type === "rar" ? selection.urls : []);
    if (cur.has(item.url)) cur.delete(item.url);
    else cur.add(item.url);
    const nextUrls = [...cur];
    if (nextUrls.length === 0) {
      onSelect(null);
      return;
    }
    onSelect({
      type: "rar",
      urls: nextUrls,
      label: parentSet.displayName,
      pageUrl: pageUrl ?? "",
      nameHints,
      missingPartsCount: parentSet.missingParts.length,
    });
  }

  function selectSingle(type: "magnet" | "torrent", item: FoundLink) {
    onSelect({
      type,
      urls: [item.url],
      label: item.name,
      pageUrl: pageUrl ?? "",
      nameHints: {},
      missingPartsCount: 0,
    });
  }

  const host = useMemo(() => {
    if (!pageUrl) return null;
    try {
      return new URL(pageUrl).host;
    } catch {
      return pageUrl;
    }
  }, [pageUrl]);

  const filteredOthers = useMemo(() => {
    const q = otherQuery.trim().toLowerCase();
    if (!q) return others;
    return others.filter(
      (l) => l.url.toLowerCase().includes(q) || l.text.toLowerCase().includes(q) || l.name.toLowerCase().includes(q),
    );
  }, [others, otherQuery]);

  const hasTargets = rarLinks.length > 0 || magnets.length > 0 || torrents.length > 0;
  const rarAllSelected =
    selection?.type === "rar" && rarLinks.length > 0 && rarLinks.every((r) => selectedSet.has(r.url));

  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#121216]">
      {/* Tool-call Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.02] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-emerald-500/15 text-emerald-400">
            {toolName === "scan_site" ? <Globe className="h-3 w-3" /> : <Link2 className="h-3 w-3" />}
          </span>
          <code className="font-mono text-[11px] font-medium text-zinc-200">{toolName}</code>
          {isSample && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              Sample manifest
            </span>
          )}
          {host && (
            <span className="truncate text-[11px] text-zinc-500" title={pageUrl}>
              {host}
              {pagesScanned && pagesScanned > 1 ? ` · ${pagesScanned} pages` : ""}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          {rarLinks.length > 0 && (
            <span className="rounded-full bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] text-zinc-200">
              {rarLinks.length} archive{rarLinks.length === 1 ? "" : "s"}
            </span>
          )}
          {magnets.length > 0 && (
            <span className="rounded-full bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] text-zinc-200">
              {magnets.length} magnet
            </span>
          )}
          {torrents.length > 0 && (
            <span className="rounded-full bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] text-zinc-200">
              {torrents.length} .torrent
            </span>
          )}
        </div>
      </div>

      <div className="space-y-4 p-4">
        {title && <p className="truncate text-xs text-zinc-400">Page title: &ldquo;{title}&rdquo;</p>}

        {!hasTargets && (
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/[0.06] px-3.5 py-3 text-xs text-amber-200/90">
            No <code className="font-mono">.rar</code>, <code className="font-mono">.r00</code>,{" "}
            <code className="font-mono">.7z</code>, magnet, or <code className="font-mono">.torrent</code> links
            matched automatically. Try enabling <span className="font-medium text-amber-100">Deep scan</span>,
            pasting direct download URLs in the composer, or promoting an opaque link below.
          </div>
        )}

        {/* Grouped Multi-Volume Archive Sets */}
        {archiveSets.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <Archive className="h-3.5 w-3.5 text-emerald-400" />
                Detected archive sets ({archiveSets.length})
              </p>
              {rarLinks.length > 1 && (
                <button
                  type="button"
                  onClick={selectAllRars}
                  className="text-[11px] font-medium text-emerald-400 transition hover:text-emerald-300"
                >
                  {rarAllSelected ? "Clear selection" : `Select all ${rarLinks.length} volumes`}
                </button>
              )}
            </div>

            <div className="space-y-2">
              {archiveSets.map((set) => {
                const selectedInSet =
                  selection?.type === "rar"
                    ? set.items.filter((i) => selectedSet.has(i.url)).length
                    : 0;
                const fullSelected = selectedInSet === set.items.length && set.items.length > 0;
                const partialSelected = selectedInSet > 0 && !fullSelected;
                const isOpen = Boolean(expandedSets[set.id]);
                const q = (setFilter[set.id] ?? "").trim().toLowerCase();
                const visibleItems = q
                  ? set.items.filter((i) => i.name.toLowerCase().includes(q) || i.url.toLowerCase().includes(q))
                  : set.items;

                return (
                  <div
                    key={set.id}
                    className={`overflow-hidden rounded-xl border transition ${
                      fullSelected
                        ? "border-emerald-500/40 bg-emerald-500/[0.06]"
                        : partialSelected
                          ? "border-emerald-500/25 bg-emerald-500/[0.03]"
                          : "border-white/[0.07] bg-[#09090b]/70 hover:border-white/[0.14]"
                    }`}
                  >
                    <div className="flex items-center gap-3 px-3.5 py-2.5">
                      <button
                        type="button"
                        onClick={() => toggleArchiveSet(set)}
                        aria-label={`Select ${set.displayName}`}
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                          fullSelected
                            ? "border-emerald-500 bg-emerald-500 text-zinc-950"
                            : partialSelected
                              ? "border-emerald-500/70 bg-emerald-500/30 text-emerald-200"
                              : "border-white/25 bg-transparent hover:border-white/50"
                        }`}
                      >
                        {(fullSelected || partialSelected) && <Check className="h-3 w-3 stroke-[3]" />}
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-mono text-xs font-medium text-zinc-100" title={set.displayName}>
                            {set.displayName}
                          </span>
                          <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                            {set.items.length} {set.items.length === 1 ? "file" : "parts"}
                          </span>
                          <span className="text-[10px] text-zinc-500">
                            {FORMAT_LABELS[set.format] ?? "Archive"}
                          </span>
                        </div>

                        {set.isMultiPart && set.minPart !== null && set.maxPart !== null && (
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="font-mono text-zinc-500">
                              seq {set.format === "classic-rar" ? ".rar→" : "#"}{set.minPart}..{set.maxPart}
                            </span>
                            {selectedInSet > 0 && selectedInSet < set.items.length && (
                              <span className="text-emerald-400">{selectedInSet} selected</span>
                            )}
                            {!set.hasFirstVolume && (
                              <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300">
                                <AlertTriangle className="h-2.5 w-2.5" />
                                Missing part 1
                              </span>
                            )}
                            {set.missingParts.length > 0 && (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                                <AlertTriangle className="h-2.5 w-2.5" />
                                Missing part{set.missingParts.length === 1 ? "" : "s"}:{" "}
                                {set.missingParts.slice(0, 5).join(", ")}
                                {set.missingParts.length > 5 ? ` +${set.missingParts.length - 5}` : ""}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {set.items.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setExpandedSets((m) => ({ ...m, [set.id]: !m[set.id] }))}
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
                          aria-expanded={isOpen}
                        >
                          {isOpen ? (
                            <>
                              Hide <ChevronDown className="h-3.5 w-3.5" />
                            </>
                          ) : (
                            <>
                              Inspect <ChevronRight className="h-3.5 w-3.5" />
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    {isOpen && (
                      <div className="border-t border-white/[0.06] bg-[#09090b] p-2.5">
                        {set.items.length > 12 && (
                          <div className="relative mb-2">
                            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-500" />
                            <input
                              value={setFilter[set.id] ?? ""}
                              onChange={(e) => setSetFilter((m) => ({ ...m, [set.id]: e.target.value }))}
                              placeholder={`Filter ${set.items.length} volumes…`}
                              className="w-full rounded-lg border border-white/[0.08] bg-[#121216] py-1.5 pl-8 pr-3 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                            />
                          </div>
                        )}
                        <ul className="max-h-56 divide-y divide-white/[0.04] overflow-auto pr-1">
                          {visibleItems.slice(0, 300).map((item) => {
                            const checked = selection?.type === "rar" && selectedSet.has(item.url);
                            return (
                              <li key={item.url}>
                                <label className="flex cursor-pointer items-center gap-2.5 rounded px-2 py-1.5 text-[11px] hover:bg-white/[0.04]">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleSingleVolume(item, set)}
                                    className="h-3.5 w-3.5 accent-emerald-500"
                                  />
                                  <FileArchive className="h-3 w-3 shrink-0 text-zinc-500" />
                                  <span className="truncate font-mono text-zinc-200">{item.name}</span>
                                  <span className="ml-auto hidden truncate font-mono text-[10px] text-zinc-600 sm:block" title={item.url}>
                                    {item.url.slice(0, 48)}
                                  </span>
                                </label>
                              </li>
                            );
                          })}
                          {visibleItems.length > 300 && (
                            <li className="px-2 py-2 text-center text-[11px] text-zinc-500">
                              Showing first 300 of {visibleItems.length} volumes (all {set.items.length} are included when selected).
                            </li>
                          )}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Magnets & Torrents */}
        {(magnets.length > 0 || torrents.length > 0) && (
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
              <Magnet className="h-3.5 w-3.5 text-emerald-400" />
              Torrent &amp; magnet sources ({magnets.length + torrents.length})
            </p>
            <div className="space-y-1.5">
              {[
                ...magnets.map((l) => ({ type: "magnet" as const, l })),
                ...torrents.map((l) => ({ type: "torrent" as const, l })),
              ].map(({ type, l }) => {
                const active = selection?.type === type && selection.urls[0] === l.url;
                return (
                  <button
                    key={l.url}
                    type="button"
                    onClick={() => selectSingle(type, l)}
                    className={`flex w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                      active
                        ? "border-emerald-500/40 bg-emerald-500/[0.07]"
                        : "border-white/[0.07] bg-[#09090b]/70 hover:border-white/[0.14]"
                    }`}
                  >
                    <span
                      className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                        active ? "border-emerald-400 bg-emerald-400" : "border-zinc-600"
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-zinc-100">{l.name}</p>
                      <p className="truncate font-mono text-[10px] text-zinc-500">
                        {type === "magnet"
                          ? l.url.match(/btih:[a-z0-9]+/i)?.[0] ?? l.url.slice(0, 64)
                          : l.url}
                      </p>
                    </div>
                    <span className="shrink-0 rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-400">
                      {type}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Warnings */}
        {warnings.length > 0 && (
          <div className="space-y-1 rounded-xl border border-amber-500/20 bg-amber-500/[0.04] px-3 py-2 text-[11px] text-amber-300/90">
            {warnings.slice(0, 4).map((w, i) => (
              <p key={i} className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                <span>{w}</span>
              </p>
            ))}
          </div>
        )}

        {/* Footer row: Other links toggle + Configure Plan button */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {others.length > 0 ? (
            <button
              type="button"
              onClick={() => setShowOthers((v) => !v)}
              className="text-[11px] text-zinc-400 transition hover:text-zinc-200"
              aria-expanded={showOthers}
            >
              {showOthers ? "Hide" : "Inspect"} {others.length} other page links
            </button>
          ) : (
            <span />
          )}

          {selection && onContinueToPlan && (
            <button
              type="button"
              onClick={onContinueToPlan}
              className="rounded-lg bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 transition hover:bg-emerald-500/25"
            >
              Configure plan ({selection.urls.length} selected) →
            </button>
          )}
        </div>

        {showOthers && others.length > 0 && (
          <div className="space-y-2 border-t border-white/[0.06] pt-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-500" />
              <input
                value={otherQuery}
                onChange={(e) => setOtherQuery(e.target.value)}
                placeholder="Filter other links (promote opaque redirect links to archives)…"
                className="w-full rounded-lg border border-white/[0.08] bg-[#09090b] py-1.5 pl-8 pr-3 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>
            <ul className="max-h-52 divide-y divide-white/[0.04] overflow-auto rounded-xl border border-white/[0.06] bg-[#09090b]">
              {filteredOthers.slice(0, 150).map((l) => (
                <li key={l.url} className="flex items-center gap-2 px-3 py-2 text-[11px]">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-zinc-200">{l.text || l.name}</p>
                    <p className="truncate font-mono text-[10px] text-zinc-500">{l.url}</p>
                  </div>
                  {onPromoteOtherLink && (
                    <button
                      type="button"
                      onClick={() => onPromoteOtherLink(l)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] text-zinc-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
                      title="Treat this link as an archive download"
                    >
                      <Plus className="h-3 w-3" /> Add as RAR
                    </button>
                  )}
                  <a
                    href={l.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 p-1 text-zinc-500 hover:text-zinc-200"
                    aria-label="Open link in new tab"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </li>
              ))}
              {filteredOthers.length === 0 && (
                <li className="px-3 py-3 text-center text-[11px] text-zinc-500">No links match.</li>
              )}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
