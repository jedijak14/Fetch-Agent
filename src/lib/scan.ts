import * as cheerio from "cheerio";
import { fetchPage } from "./safe-fetch";
import {
  ARCHIVE_EXT_RE,
  TORRENT_EXT_RE,
  extractFilenameFromUrl,
  groupArchiveSets,
  isArchiveUrl,
  magnetDisplayName,
  naturalCompare,
  type ArchiveSet,
} from "./rar-utils";

export type LinkKind = "rar" | "magnet" | "torrent" | "other";

export type FoundLink = {
  url: string;
  text: string;
  name: string;
  kind: LinkKind;
  sourcePage: string;
};

export type ScanResult = {
  pageUrl: string;
  title: string;
  pagesScanned: number;
  links: FoundLink[];
  archiveSets: ArchiveSet<FoundLink>[];
  warnings: string[];
};

function decodeRaw(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/\\u0026/gi, "&")
    .replace(/\\\//g, "/")
    .replace(/&#x2F;/gi, "/")
    .replace(/[)\],.;]+$/, "");
}

function classify(url: string, text: string): LinkKind {
  if (url.toLowerCase().startsWith("magnet:")) return "magnet";
  if (TORRENT_EXT_RE.test(url)) return "torrent";
  if (isArchiveUrl(url, text)) return "rar";
  return "other";
}

export function extractLinksFromHtml(
  html: string,
  pageUrl: string,
): { links: FoundLink[]; title: string; base: string } {
  const $ = cheerio.load(html);
  const title = $("title").first().text().trim();
  const baseHref = $("base[href]").first().attr("href");
  let base = pageUrl;
  if (baseHref) {
    try {
      base = new URL(baseHref, pageUrl).toString();
    } catch {
      /* ignore bad <base> */
    }
  }
  const found = new Map<string, FoundLink>();

  const add = (href: string | undefined, text: string) => {
    if (!href) return;
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith("#") || /^(javascript|mailto|tel|data):/i.test(trimmed)) return;
    let abs: string;
    if (/^magnet:/i.test(trimmed)) {
      abs = trimmed;
    } else {
      try {
        abs = new URL(trimmed, base).toString();
      } catch {
        return;
      }
      if (!/^https?:/i.test(abs)) return;
    }
    const cleanText = text.replace(/\s+/g, " ").trim().slice(0, 180);
    const kind = classify(abs, cleanText);
    const existing = found.get(abs);
    if (existing) {
      if (!existing.text && cleanText) existing.text = cleanText;
      if (existing.kind === "other" && kind !== "other") {
        existing.kind = kind;
        existing.name =
          kind === "magnet" ? magnetDisplayName(abs) : extractFilenameFromUrl(abs, cleanText);
      }
      return;
    }
    found.set(abs, {
      url: abs,
      text: cleanText,
      kind,
      name:
        kind === "magnet"
          ? magnetDisplayName(abs)
          : kind === "other"
            ? cleanText || extractFilenameFromUrl(abs)
            : extractFilenameFromUrl(abs, cleanText),
      sourcePage: pageUrl,
    });
  };

  $("a[href], area[href]").each((_, el) => {
    const label =
      $(el).attr("download") ||
      $(el).text() ||
      $(el).attr("title") ||
      $(el).attr("aria-label") ||
      "";
    add($(el).attr("href"), label);
  });

  $("[data-href], [data-url], [data-link], [data-download], [data-magnet], [data-file]").each(
    (_, el) => {
      for (const attr of [
        "data-href",
        "data-url",
        "data-link",
        "data-download",
        "data-magnet",
        "data-file",
      ]) {
        const v = $(el).attr(attr);
        if (v) add(v, $(el).text() || $(el).attr("title") || "");
      }
    },
  );

  $("source[src], link[href]").each((_, el) => {
    const v = $(el).attr("src") ?? $(el).attr("href");
    if (v && (ARCHIVE_EXT_RE.test(v) || TORRENT_EXT_RE.test(v))) add(v, "");
  });

  // Raw scan: links hidden inside scripts, JSON blobs, <pre>, <textarea>, or plain text.
  for (const m of html.matchAll(/magnet:\?[^\s"'<>\\]+/gi)) add(decodeRaw(m[0]), "");
  for (const m of html.matchAll(
    /https?:\/\/[^\s"'<>\\]+?\.(?:part\d+\.rar|rar|r\d{2,3}|[s-z]\d{2}|7z(?:\.\d{3})?|zip\.\d{3}|z\d{2}|torrent)(?:\?[^\s"'<>\\]*)?/gi,
  )) {
    add(decodeRaw(m[0]), "");
  }

  return { links: [...found.values()], title, base };
}

function looksLikeFile(url: string): boolean {
  try {
    const p = new URL(url).pathname;
    return /\.(?:[a-z0-9]{2,5})$/i.test(p) && !/\.(?:html?|php|aspx?|jsp|txt)$/i.test(p);
  } catch {
    return true;
  }
}

export async function scanSite(rawUrl: string, deep: boolean): Promise<ScanResult> {
  const warnings: string[] = [];
  const first = await fetchPage(rawUrl, { maxBytes: 8 * 1024 * 1024, timeoutMs: 20_000 });
  const root = extractLinksFromHtml(first.body, first.url);
  const all = new Map<string, FoundLink>();
  for (const l of root.links) all.set(l.url, l);
  let pagesScanned = 1;

  if (deep) {
    const origin = new URL(first.url).origin;
    const score = (l: FoundLink) =>
      /download|dl\b|get|file|mirror|part|torrent|magnet|rar|7z|archive|link|paste|direct/i.test(
        `${l.text} ${l.url}`,
      )
        ? 0
        : 1;
    const candidates = root.links
      .filter(
        (l) =>
          l.kind === "other" &&
          l.url.startsWith(origin) &&
          !looksLikeFile(l.url) &&
          l.url !== first.url,
      )
      .map((l) => ({ l, s: score(l) }))
      .sort((a, b) => a.s - b.s)
      .map((x) => x.l.url.split("#")[0]);
    const queue = [...new Set(candidates)].slice(0, 24);

    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const target = queue[cursor++];
        try {
          const page = await fetchPage(target, { timeoutMs: 10_000, maxBytes: 3 * 1024 * 1024 });
          pagesScanned++;
          for (const l of extractLinksFromHtml(page.body, page.url).links) {
            const existing = all.get(l.url);
            if (!existing || (existing.kind === "other" && l.kind !== "other")) {
              all.set(l.url, l);
            }
          }
        } catch {
          warnings.push(`Skipped ${target}`);
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker()]);
  }

  const order: Record<LinkKind, number> = { rar: 0, magnet: 1, torrent: 2, other: 3 };
  const links = [...all.values()].sort((a, b) => {
    if (order[a.kind] !== order[b.kind]) return order[a.kind] - order[b.kind];
    return naturalCompare(a.name, b.name);
  });

  const rarLinks = links.filter((l) => l.kind === "rar");
  const archiveSets = groupArchiveSets(rarLinks);

  for (const set of archiveSets) {
    if (set.missingParts.length > 0) {
      const sample = set.missingParts.slice(0, 6).join(", ");
      const more = set.missingParts.length > 6 ? ` (+${set.missingParts.length - 6} more)` : "";
      warnings.push(
        `Archive set "${set.displayName}" may be missing part(s): ${sample}${more}.`,
      );
    }
  }

  const others = links.filter((l) => l.kind === "other");
  if (others.length > 400) {
    warnings.push(`Showing the first 400 of ${others.length} other links.`);
  }
  const trimmed = [...links.filter((l) => l.kind !== "other"), ...others.slice(0, 400)];

  return {
    pageUrl: first.url,
    title: root.title,
    pagesScanned,
    links: trimmed,
    archiveSets,
    warnings,
  };
}
