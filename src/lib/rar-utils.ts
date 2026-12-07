import { parseGoogleDriveUrl } from "./gdrive.ts";

export type ArchiveFormat =
  | "part-rar"
  | "classic-rar"
  | "split-7z"
  | "split-zip"
  | "split-num"
  | "gdrive"
  | "gdrive-folder"
  | "direct-file"
  | "single";

export type VolumeInfo = {
  stem: string;
  format: ArchiveFormat;
  partNumber: number | null;
  isFirst: boolean;
  extension: string;
};

export type ManifestEntry = {
  index: number;
  id: string;
  name: string;
  url: string;
  stem: string;
  partNumber: number | null;
  format: ArchiveFormat;
};

export type ArchiveLinkLike = {
  url: string;
  name: string;
  text?: string;
  sourcePage?: string;
};

export type ArchiveSet<T extends ArchiveLinkLike = ArchiveLinkLike> = {
  id: string;
  stem: string;
  displayName: string;
  format: ArchiveFormat;
  items: T[];
  isMultiPart: boolean;
  minPart: number | null;
  maxPart: number | null;
  missingParts: number[];
  hasFirstVolume: boolean;
};

export type ParsedBulkResult = {
  rars: { url: string; name: string }[];
  magnets: { url: string; name: string }[];
  torrents: { url: string; name: string }[];
  pages: { url: string; name: string }[];
  duplicatesSkipped: number;
};

// Matches modern .part01.rar, classic .rar/.r00-.r999/.s00-.z99, .7z/.7z.001, .zip.001, .z01-.z99
export const ARCHIVE_EXT_RE =
  /(?:\.part\d+\.rar|\.rar|\.r\d{2,3}|(?:\.[s-z]\d{2})|\.7z(?:\.\d{3})?|\.zip\.\d{3}|\.z\d{2})(?:$|[?#&])/i;

export const RAR_ONLY_RE =
  /(?:\.part\d+\.rar|\.rar|\.r\d{2,3}|\.[s-z]\d{2})(?:$|[?#&])/i;

export const TORRENT_EXT_RE = /\.torrent(?:$|[?#&])/i;

export const SPLIT_NUM_RE = /\.\d{3}(?:$|[?#&])/;

export const DIRECT_FILE_EXT_RE =
  /\.(?:zip|tar\.gz|tgz|tar\.xz|txz|tar\.bz2|tbz2|tar\.zst|tar|gz|bz2|xz|zst|iso|img|dmg|pkg|apk|xapk|ipa|exe|msi|deb|rpm|appimage|bin|cue|nsp|xci|chd|mp4|mkv|webm|mov|avi|mp3|flac|wav|ogg|m4a|pdf|epub|parquet|csv|sql|bak)(?:$|[?#&])/i;

export function isHttpUrl(raw: string): boolean {
  try {
    const p = new URL(raw).protocol;
    return p === "http:" || p === "https:";
  } catch {
    return false;
  }
}

export function isMagnetUrl(raw: string): boolean {
  return /^magnet:\?.*xt=urn:/i.test(raw.trim());
}

export function isTorrentUrl(raw: string): boolean {
  return isHttpUrl(raw) && TORRENT_EXT_RE.test(raw);
}

export function isArchiveUrl(raw: string, textHint = ""): boolean {
  if (!isHttpUrl(raw)) return false;
  if (parseGoogleDriveUrl(raw) !== null) return true;
  if (ARCHIVE_EXT_RE.test(raw)) return true;
  try {
    const u = new URL(raw);
    for (const key of ["file", "filename", "name", "f", "title"]) {
      const v = u.searchParams.get(key);
      if (v && (ARCHIVE_EXT_RE.test(v) || SPLIT_NUM_RE.test(v))) return true;
    }
  } catch {
    return false;
  }
  if (/\.(?:rar|r\d{2,3}|7z(?:\.\d{3})?|part\d+\.rar)\b/i.test(textHint)) return true;
  return false;
}

export function isDirectFileUrl(raw: string): boolean {
  if (!isHttpUrl(raw)) return false;
  if (parseGoogleDriveUrl(raw) !== null) return true;
  if (ARCHIVE_EXT_RE.test(raw) || DIRECT_FILE_EXT_RE.test(raw)) return true;
  try {
    const u = new URL(raw);
    for (const key of ["file", "filename", "name", "f"]) {
      const v = u.searchParams.get(key);
      if (v && (ARCHIVE_EXT_RE.test(v) || DIRECT_FILE_EXT_RE.test(v))) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function safeName(input: string, fallback = "download"): string {
  const cleaned = input
    .normalize("NFKD")
    .replace(/[\r\n\t\0]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._-]+/, "")
    .replace(/_+/g, "_")
    .slice(0, 160);
  return cleaned || fallback;
}

export function extractFilenameFromUrl(url: string, fallbackText = ""): string {
  const gd = parseGoogleDriveUrl(url);
  if (gd) {
    if (fallbackText) {
      const cleaned = fallbackText.replace(/\s+/g, " ").trim();
      const archiveMatch = cleaned.match(
        /([A-Za-z0-9][A-Za-z0-9._ -]{0,140}?\.(?:part\d+\.rar|rar|r\d{2,3}|[s-z]\d{2}|7z(?:\.\d{3})?|zip(?:\.\d{3})?|z\d{2}|tar\.gz|tgz|tar\.xz|iso|img|mp4|mkv|pdf|apk|exe|dmg|bin))/i,
      );
      if (archiveMatch) return archiveMatch[1].trim();
      if (cleaned && !/^https?:\/\//i.test(cleaned) && !/^(download|google drive|gdrive|mirror|link)$/i.test(cleaned)) {
        return cleaned.slice(0, 120);
      }
    }
    const shortId = gd.id.slice(0, 12);
    return gd.kind === "folder" ? `gdrive_folder_${shortId}` : `gdrive_${shortId}`;
  }
  try {
    const u = new URL(url);
    for (const key of ["file", "filename", "name", "f", "download"]) {
      const v = u.searchParams.get(key);
      if (v && /\.[a-z0-9]{2,5}$/i.test(v)) return safeDecode(v.split("/").pop() || v);
    }
    const segments = u.pathname.split("/").filter(Boolean);
    for (let i = segments.length - 1; i >= 0; i--) {
      const seg = safeDecode(segments[i]);
      if (
        ARCHIVE_EXT_RE.test(seg) ||
        TORRENT_EXT_RE.test(seg) ||
        SPLIT_NUM_RE.test(seg) ||
        DIRECT_FILE_EXT_RE.test(seg)
      ) {
        return seg;
      }
    }
    if (fallbackText) {
      const m = fallbackText.match(
        /([A-Za-z0-9][A-Za-z0-9._ -]{0,140}?\.(?:part\d+\.rar|rar|r\d{2,3}|[s-z]\d{2}|7z(?:\.\d{3})?|zip\.\d{3}|z\d{2}|torrent))/i,
      );
      if (m) return m[1].trim();
    }
    const last = segments[segments.length - 1] ?? u.hostname;
    return safeDecode(last);
  } catch {
    return url.slice(0, 80);
  }
}

export function magnetDisplayName(magnet: string): string {
  const m = magnet.match(/[?&]dn=([^&]+)/i);
  if (m) return safeDecode(m[1].replace(/\+/g, " "));
  const h = magnet.match(/btih:([a-z0-9]+)/i);
  return h ? `magnet ${h[1].slice(0, 12)}…` : "magnet link";
}

/**
 * Natural alphanumeric comparison so part2 sorts before part10 and part99 before part100.
 */
export function naturalCompare(a: string, b: string): number {
  const ax = a.toLowerCase().match(/\d+|\D+/g) ?? [a.toLowerCase()];
  const bx = b.toLowerCase().match(/\d+|\D+/g) ?? [b.toLowerCase()];
  const len = Math.min(ax.length, bx.length);
  for (let i = 0; i < len; i++) {
    if (ax[i] === bx[i]) continue;
    const an = /^\d+$/.test(ax[i]);
    const bn = /^\d+$/.test(bx[i]);
    if (an && bn) {
      const diff = Number(ax[i]) - Number(bx[i]);
      if (diff !== 0) return diff;
    }
    return ax[i] < bx[i] ? -1 : 1;
  }
  return ax.length - bx.length;
}

/**
 * Parses a filename into its multi-volume archive set stem & 1-based/0-based sequence number.
 */
export function parseVolumeInfo(filename: string): VolumeInfo {
  const clean = filename.trim().split(/[?#]/)[0];

  // Modern RAR: foo.part01.rar, foo.part001.rar, foo.part1.rar
  const partRar = clean.match(/^(.+?)\.part0*(\d+)\.rar$/i);
  if (partRar) {
    const n = parseInt(partRar[2], 10);
    return {
      stem: partRar[1],
      format: "part-rar",
      partNumber: n,
      isFirst: n === 1,
      extension: clean.slice(partRar[1].length),
    };
  }

  // Split 7z: foo.7z.001
  const split7z = clean.match(/^(.+?)\.7z\.(\d{3,4})$/i);
  if (split7z) {
    const n = parseInt(split7z[2], 10);
    return {
      stem: split7z[1],
      format: "split-7z",
      partNumber: n,
      isFirst: n === 1,
      extension: clean.slice(split7z[1].length),
    };
  }

  // Split zip: foo.zip.001
  const splitZip = clean.match(/^(.+?)\.zip\.(\d{3,4})$/i);
  if (splitZip) {
    const n = parseInt(splitZip[2], 10);
    return {
      stem: splitZip[1],
      format: "split-zip",
      partNumber: n,
      isFirst: n === 1,
      extension: clean.slice(splitZip[1].length),
    };
  }

  // Classic RAR secondary volume: foo.r00..r99, foo.r100..r999, foo.s00..z99
  const classicSec = clean.match(/^(.+?)\.([r-z])(\d{2,3})$/i);
  if (classicSec) {
    const letter = classicSec[2].toLowerCase();
    const num = parseInt(classicSec[3], 10);
    // .rar is index 0; .r00 is 1, .r99 is 100, .s00 is 101, etc.
    const letterOffset = (letter.charCodeAt(0) - "r".charCodeAt(0)) * 100;
    const partNumber = letter === "r" && classicSec[3].length >= 3 ? num + 1 : letterOffset + num + 1;
    return {
      stem: classicSec[1],
      format: "classic-rar",
      partNumber,
      isFirst: false,
      extension: `.${classicSec[2]}${classicSec[3]}`,
    };
  }

  // Generic numeric split: foo.001
  const splitNum = clean.match(/^(.+?)\.(\d{3})$/);
  if (splitNum) {
    const n = parseInt(splitNum[2], 10);
    return {
      stem: splitNum[1],
      format: "split-num",
      partNumber: n,
      isFirst: n === 1,
      extension: `.${splitNum[2]}`,
    };
  }

  // Plain .rar (could be standalone OR head of classic .rar + .r00 set — resolved in grouping)
  const plainRar = clean.match(/^(.+?)\.rar$/i);
  if (plainRar) {
    return {
      stem: plainRar[1],
      format: "single",
      partNumber: 0,
      isFirst: true,
      extension: ".rar",
    };
  }

  // Plain .7z
  const plain7z = clean.match(/^(.+?)\.7z$/i);
  if (plain7z) {
    return {
      stem: plain7z[1],
      format: "single",
      partNumber: null,
      isFirst: true,
      extension: ".7z",
    };
  }

  return {
    stem: clean.replace(/\.[a-z0-9]{1,5}$/i, "") || clean,
    format: "single",
    partNumber: null,
    isFirst: true,
    extension: "",
  };
}

/**
 * Groups archive links into coherent multi-volume sets, sorts volumes naturally,
 * and flags missing part numbers (gaps in sequence).
 */
export function groupArchiveSets<T extends ArchiveLinkLike>(links: T[]): ArchiveSet<T>[] {
  const buckets = new Map<
    string,
    { stem: string; format: ArchiveFormat; entries: { item: T; info: VolumeInfo }[] }
  >();

  // First detect stems that have classic secondary volumes (.r00, .s00...)
  const classicStems = new Set<string>();
  const parsed = links.map((item) => {
    const gd = parseGoogleDriveUrl(item.url);
    const info = parseVolumeInfo(item.name || extractFilenameFromUrl(item.url, item.text));
    if (info.format === "classic-rar") classicStems.add(info.stem.toLowerCase());
    if (gd && info.format === "single" && !info.extension) {
      return {
        item,
        info: {
          ...info,
          format: (gd.kind === "folder" ? "gdrive-folder" : "gdrive") as ArchiveFormat,
        },
      };
    }
    if (info.format === "single" && !info.extension && DIRECT_FILE_EXT_RE.test(item.name || item.url)) {
      return { item, info: { ...info, format: "direct-file" as ArchiveFormat } };
    }
    return { item, info };
  });

  for (const entry of parsed) {
    let { format } = entry.info;
    const stemKey = entry.info.stem.toLowerCase();
    if (format === "single" && entry.info.extension.toLowerCase() === ".rar" && classicStems.has(stemKey)) {
      format = "classic-rar";
    }
    const isStandalone =
      format === "single" ||
      format === "gdrive" ||
      format === "gdrive-folder" ||
      format === "direct-file";
    const key = isStandalone ? `${format}:${stemKey}:${entry.item.url}` : `${format}:${stemKey}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { stem: entry.info.stem, format, entries: [] };
      buckets.set(key, bucket);
    }
    bucket.entries.push({ item: entry.item, info: { ...entry.info, format } });
  }

  const sets: ArchiveSet<T>[] = [];
  for (const [id, b] of buckets.entries()) {
    b.entries.sort((a, c) => {
      if (a.info.partNumber !== null && c.info.partNumber !== null && a.info.partNumber !== c.info.partNumber) {
        return a.info.partNumber - c.info.partNumber;
      }
      return naturalCompare(a.item.name, c.item.name);
    });

    const isStandalone =
      b.format === "single" ||
      b.format === "gdrive" ||
      b.format === "gdrive-folder" ||
      b.format === "direct-file";
    const isMultiPart = !isStandalone || b.entries.length > 1;
    const nums = b.entries
      .map((e) => e.info.partNumber)
      .filter((n): n is number => n !== null);
    const uniqueNums = new Set(nums);
    const missingParts: number[] = [];

    let minPart: number | null = null;
    let maxPart: number | null = null;

    if (b.format === "part-rar" || b.format === "split-7z" || b.format === "split-zip" || b.format === "split-num") {
      minPart = nums.length ? Math.min(...nums) : null;
      maxPart = nums.length ? Math.max(...nums) : null;
      if (maxPart !== null && maxPart <= 5000) {
        for (let p = 1; p <= maxPart; p++) {
          if (!uniqueNums.has(p)) missingParts.push(p);
        }
      }
    } else if (b.format === "classic-rar") {
      minPart = nums.length ? Math.min(...nums) : null;
      maxPart = nums.length ? Math.max(...nums) : null;
      if (maxPart !== null && maxPart <= 5000) {
        for (let p = 0; p <= maxPart; p++) {
          if (!uniqueNums.has(p)) missingParts.push(p);
        }
      }
    }

    const hasFirstVolume =
      isStandalone
        ? true
        : b.format === "classic-rar"
          ? uniqueNums.has(0)
          : uniqueNums.has(1);

    sets.push({
      id,
      stem: b.stem,
      displayName: isStandalone ? b.entries[0].item.name : b.stem,
      format: b.format,
      items: b.entries.map((e) => e.item),
      isMultiPart,
      minPart,
      maxPart,
      missingParts: missingParts.slice(0, 50),
      hasFirstVolume,
    });
  }

  // Sort largest multi-part sets first, then alphabetically
  sets.sort((a, b) => {
    if (b.items.length !== a.items.length) return b.items.length - a.items.length;
    return naturalCompare(a.displayName, b.displayName);
  });

  return sets;
}

/**
 * Extracts and classifies URLs & magnet links from arbitrary pasted text
 * (single URL, newline-separated manifest of 200+ .rar parts, markdown links, or prose).
 */
export function parseBulkLinks(rawText: string): ParsedBulkResult {
  const seen = new Set<string>();
  let duplicatesSkipped = 0;
  const rars: { url: string; name: string }[] = [];
  const magnets: { url: string; name: string }[] = [];
  const torrents: { url: string; name: string }[] = [];
  const pages: { url: string; name: string }[] = [];

  const tokens: string[] = [];
  const magnetMatches = rawText.matchAll(/magnet:\?[^\s"'<>)\]]+/gi);
  for (const m of magnetMatches) tokens.push(m[0]);

  const urlMatches = rawText.matchAll(/https?:\/\/[^\s"'<>)\]]+/gi);
  for (const m of urlMatches) {
    const cleaned = m[0].replace(/[,.;:]+$/, "");
    tokens.push(cleaned);
  }

  for (const raw of tokens) {
    const url = raw.trim();
    if (!url) continue;
    if (seen.has(url)) {
      duplicatesSkipped++;
      continue;
    }
    seen.add(url);

    if (isMagnetUrl(url)) {
      magnets.push({ url, name: magnetDisplayName(url) });
    } else if (isTorrentUrl(url)) {
      torrents.push({ url, name: extractFilenameFromUrl(url) });
    } else if (isDirectFileUrl(url) || SPLIT_NUM_RE.test(url)) {
      rars.push({ url, name: extractFilenameFromUrl(url) });
    } else if (isHttpUrl(url)) {
      pages.push({ url, name: extractFilenameFromUrl(url) });
    }
  }

  rars.sort((a, b) => naturalCompare(a.name, b.name));
  return { rars, magnets, torrents, pages, duplicatesSkipped };
}

/**
 * Builds a deterministic, collision-safe, naturally sorted manifest for the sandbox.
 * Preserves multi-volume extensions (.part01.rar, .r00, .s01, .7z.001) so 7-Zip sees
 * every part properly.
 */
export function buildManifestEntries(
  urls: string[],
  nameHints?: Record<string, string>,
): ManifestEntry[] {
  const uniqueUrls: string[] = [];
  const seenUrls = new Set<string>();
  for (const u of urls) {
    const trimmed = u.trim();
    if (!trimmed || seenUrls.has(trimmed)) continue;
    seenUrls.add(trimmed);
    uniqueUrls.push(trimmed);
  }

  const rawEntries = uniqueUrls.map((url, idx) => {
    const gd = parseGoogleDriveUrl(url);
    const hint = nameHints?.[url] ?? "";
    const extracted = extractFilenameFromUrl(url, hint);
    if (gd) {
      const fallback = gd.kind === "folder" ? `gdrive_folder_${gd.id.slice(0, 12)}` : `gdrive_${gd.id.slice(0, 12)}`;
      const name = safeName(extracted, fallback);
      const info = parseVolumeInfo(name);
      const format: ArchiveFormat =
        gd.kind === "folder"
          ? "gdrive-folder"
          : info.format !== "single" || info.extension
            ? info.format
            : "gdrive";
      return { url, name, info: { ...info, format } };
    }
    let name = safeName(extracted, `volume_${String(idx + 1).padStart(4, "0")}.rar`);
    if (
      !/\.(?:rar|r\d{2,3}|[s-z]\d{2}|7z(?:\.\d{3,4})?|zip(?:\.\d{3,4})?|z\d{2}|\d{3})$/i.test(name) &&
      !DIRECT_FILE_EXT_RE.test(name)
    ) {
      name += ".rar";
    }
    const info = parseVolumeInfo(name);
    const format: ArchiveFormat =
      info.format === "single" && !info.extension && DIRECT_FILE_EXT_RE.test(name)
        ? "direct-file"
        : info.format;
    return { url, name, info: { ...info, format } };
  });

  // Sort naturally by stem then part number so downloads proceed in order
  rawEntries.sort((a, b) => {
    const stemCmp = naturalCompare(a.info.stem, b.info.stem);
    if (stemCmp !== 0) return stemCmp;
    if (a.info.partNumber !== null && b.info.partNumber !== null && a.info.partNumber !== b.info.partNumber) {
      return a.info.partNumber - b.info.partNumber;
    }
    return naturalCompare(a.name, b.name);
  });

  // Deduplicate filenames safely without corrupting extensions
  const used = new Set<string>();
  return rawEntries.map((item, i) => {
    let name = item.name;
    let suffix = 2;
    while (used.has(name.toLowerCase())) {
      const m = item.name.match(/^(.+?)(\.(?:part\d+\.rar|7z\.\d{3,4}|zip\.\d{3,4}|[A-Za-z0-9]{1,5}))$/i);
      name = m ? `${m[1]}_dup${suffix}${m[2]}` : `v${suffix}_${item.name}`;
      suffix++;
    }
    used.add(name.toLowerCase());
    const id = `v${String(i + 1).padStart(4, "0")}`;
    return {
      index: i + 1,
      id,
      name,
      url: item.url,
      stem: item.info.stem,
      partNumber: item.info.partNumber,
      format: item.info.format,
    };
  });
}

/**
 * Formats manifest entries as tab-separated lines written directly to $W/manifest.tsv
 * (never passed via shell env vars, preventing ARG_MAX / E2BIG errors on 500+ .rar jobs).
 */
export function serializeManifestTsv(entries: ManifestEntry[]): string {
  return (
    entries
      .map((e) => {
        const cleanName = e.name.replace(/[\t\r\n]/g, "_");
        const cleanUrl = e.url.replace(/[\t\r\n]/g, "");
        return `${e.id}\t${cleanName}\t${cleanUrl}`;
      })
      .join("\n") + "\n"
  );
}
