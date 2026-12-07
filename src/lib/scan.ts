import * as cheerio from "cheerio";
import { parseGoogleDriveUrl } from "./gdrive";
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
  // Google Drive file & folder links embedded in pages/scripts/plain text
  for (const m of html.matchAll(
    /https?:\/\/(?:drive\.google\.com\/(?:file(?:\/u\/\d+)?\/d\/[A-Za-z0-9_-]{10,}|drive(?:\/u\/\d+)?\/folders\/[A-Za-z0-9_-]{10,}|(?:u\/\d+\/)?(?:uc|open)\?[^\s"'<>\\]*id=[A-Za-z0-9_-]{10,})|drive\.usercontent\.google\.com\/download\?[^\s"'<>\\]*id=[A-Za-z0-9_-]{10,}|docs\.google\.com\/uc\?[^\s"'<>\\]*id=[A-Za-z0-9_-]{10,})[^\s"'<>\\]*/gi,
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

  // Special-case direct Google Drive file & shared folder URLs
  const gd = parseGoogleDriveUrl(rawUrl);
  if (gd) {
    if (gd.kind === "file") {
      let fileTitle = `gdrive_${gd.id.slice(0, 12)}`;
      try {
        const probe = await fetchPage(gd.canonicalUrl, { maxBytes: 512 * 1024, timeoutMs: 10_000 });
        const $ = cheerio.load(probe.body);
        const rawTitle = $("title").first().text().replace(/\s*-\s*Google Drive\s*$/i, "").trim();
        if (rawTitle && !/google drive|meet google|sign in|virus scan/i.test(rawTitle)) {
          fileTitle = rawTitle;
        }
      } catch {
        /* sandbox will still resolve real filename from Content-Disposition */
      }
      const item: FoundLink = {
        url: rawUrl.trim(),
        text: fileTitle,
        name: fileTitle,
        kind: "rar",
        sourcePage: rawUrl.trim(),
      };
      return {
        pageUrl: rawUrl.trim(),
        title: `${fileTitle} (Google Drive)`,
        pagesScanned: 1,
        links: [item],
        archiveSets: groupArchiveSets([item]),
        warnings: [],
      };
    }

    // Shared folder: try public embeddedfolderview first to enumerate individual files
    const rk = gd.resourceKey ? `&resourcekey=${encodeURIComponent(gd.resourceKey)}` : "";
    const embedUrl = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(gd.id)}${rk}#list`;
    const folderItems = new Map<string, FoundLink>();
    let folderTitle = `Google Drive folder (${gd.id.slice(0, 10)}…)`;
    try {
      const embed = await fetchPage(embedUrl, { maxBytes: 4 * 1024 * 1024, timeoutMs: 15_000 });
      const $ = cheerio.load(embed.body);
      const t = $("title").first().text().trim();
      if (t && !/error|sign in|google drive/i.test(t)) folderTitle = t;

      $("a[href]").each((_, el) => {
        const href = $(el).attr("href") ?? "";
        const ref = parseGoogleDriveUrl(href);
        if (!ref || ref.id === gd.id) return;
        const label =
          $(el).find(".flip-entry-title").text().trim() ||
          $(el).text().replace(/\s+/g, " ").trim() ||
          `gdrive_${ref.id.slice(0, 12)}`;
        if (!folderItems.has(ref.id)) {
          folderItems.set(ref.id, {
            url: href,
            text: label,
            name: label,
            kind: "rar",
            sourcePage: rawUrl.trim(),
          });
        }
      });
    } catch {
      /* fall back to direct folder item below */
    }

    if (folderItems.size > 0) {
      const listed = [...folderItems.values()].sort((a, b) => naturalCompare(a.name, b.name));
      const sets = groupArchiveSets(listed);
      for (const set of sets) {
        if (set.missingParts.length > 0) {
          warnings.push(
            `Archive set "${set.displayName}" may be missing part(s): ${set.missingParts.slice(0, 6).join(", ")}${
              set.missingParts.length > 6 ? ` (+${set.missingParts.length - 6} more)` : ""
            }.`,
          );
        }
      }
      return {
        pageUrl: rawUrl.trim(),
        title: folderTitle,
        pagesScanned: 1,
        links: listed,
        archiveSets: sets,
        warnings,
      };
    }

    // Fallback: pass folder URL straight to E2B sandbox (gdown / rclone handles large/private folders)
    const fallbackItem: FoundLink = {
      url: rawUrl.trim(),
      text: folderTitle,
      name: `gdrive_folder_${gd.id.slice(0, 12)}`,
      kind: "rar",
      sourcePage: rawUrl.trim(),
    };
    warnings.push(
      "Could not list individual files without auth — queued the whole Google Drive folder to download directly inside the E2B sandbox (gdown / rclone).",
    );
    return {
      pageUrl: rawUrl.trim(),
      title: folderTitle,
      pagesScanned: 1,
      links: [fallbackItem],
      archiveSets: groupArchiveSets([fallbackItem]),
      warnings,
    };
  }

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
