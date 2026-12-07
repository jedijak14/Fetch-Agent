export type GoogleDriveRef = {
  kind: "file" | "folder";
  id: string;
  resourceKey?: string;
  canonicalUrl: string;
};

export type GDriveDestination = {
  mode: "gdrive";
  authMode: "oauth" | "service_account";
  token: string;
  clientId: string;
  clientSecret: string;
  serviceAccountJson: string;
  folder: string;
  teamDriveId: string;
};

const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,120}$/;

const DRIVE_HOSTS = new Set([
  "drive.google.com",
  "drive.usercontent.google.com",
  "docs.google.com",
]);

/**
 * Parses any common Google Drive file or shared folder URL into its ID + resourceKey.
 */
export function parseGoogleDriveUrl(raw: string): GoogleDriveRef | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if (!DRIVE_HOSTS.has(host)) return null;

  const resourceKey = u.searchParams.get("resourcekey")?.trim() || undefined;
  const rkQuery = resourceKey ? `&resourcekey=${encodeURIComponent(resourceKey)}` : "";
  const rkOnly = resourceKey ? `?resourcekey=${encodeURIComponent(resourceKey)}` : "";

  // Shared folders: /drive/folders/<ID>, /drive/u/0/folders/<ID>, /drive/mobile/folders/<ID>, /folderview?id=<ID>, /embeddedfolderview?id=<ID>
  if (host === "drive.google.com") {
    const folderMatch = u.pathname.match(/\/drive(?:\/u\/\d+)?(?:\/mobile)?\/folders\/([A-Za-z0-9_-]{10,120})/i);
    if (folderMatch) {
      const id = folderMatch[1];
      return {
        kind: "folder",
        id,
        resourceKey,
        canonicalUrl: `https://drive.google.com/drive/folders/${id}${rkOnly}`,
      };
    }
    if (/^\/(?:embeddedfolderview|folderview)$/i.test(u.pathname)) {
      const id = u.searchParams.get("id")?.trim() ?? "";
      if (DRIVE_ID_RE.test(id)) {
        return {
          kind: "folder",
          id,
          resourceKey,
          canonicalUrl: `https://drive.google.com/drive/folders/${id}${rkOnly}`,
        };
      }
    }
  }

  // Single file: /file/d/<ID>/..., /file/u/0/d/<ID>/...
  if (host === "drive.google.com") {
    const fileMatch = u.pathname.match(/\/file(?:\/u\/\d+)?\/d\/([A-Za-z0-9_-]{10,120})/i);
    if (fileMatch) {
      const id = fileMatch[1];
      return {
        kind: "file",
        id,
        resourceKey,
        canonicalUrl: `https://drive.google.com/file/d/${id}/view${rkOnly}`,
      };
    }
  }

  // /uc?id=<ID>, /u/0/uc?id=<ID>, /open?id=<ID>, drive.usercontent.google.com/download?id=<ID>
  if (
    /^\/(?:u\/\d+\/)?(?:uc|open|download)$/i.test(u.pathname) ||
    host === "drive.usercontent.google.com"
  ) {
    const id = u.searchParams.get("id")?.trim() ?? "";
    if (DRIVE_ID_RE.test(id)) {
      return {
        kind: "file",
        id,
        resourceKey,
        canonicalUrl: `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t${rkQuery}`,
      };
    }
  }

  return null;
}

export function isGoogleDriveUrl(raw: string): boolean {
  return parseGoogleDriveUrl(raw) !== null;
}

/**
 * Extracts a Google Drive folder ID or relative My Drive path from a folder URL, raw ID, or path.
 */
export function parseGoogleDriveFolderInput(raw: string): {
  folderId: string | null;
  subPath: string;
  label: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { folderId: null, subPath: "", label: "My Drive (root)" };
  }

  // Full Google Drive folder URL
  const ref = parseGoogleDriveUrl(trimmed);
  if (ref && ref.kind === "folder") {
    return {
      folderId: ref.id,
      subPath: "",
      label: `folder ${ref.id.slice(0, 10)}…`,
    };
  }

  // Folder URL or ID with optional subpath via "::" or "/" after ID? Handle raw ID (20+ chars, no slash or space)
  if (
    !trimmed.includes("/") &&
    !trimmed.includes("\\") &&
    !trimmed.includes(" ") &&
    /^[A-Za-z0-9_-]{19,120}$/.test(trimmed) &&
    (/[0-9]/.test(trimmed) || /[_-]/.test(trimmed))
  ) {
    return {
      folderId: trimmed,
      subPath: "",
      label: `folder ${trimmed.slice(0, 10)}…`,
    };
  }

  // Folder path inside My Drive (strip leading/trailing slashes)
  const cleanPath = trimmed
    .replace(/[\r\n\t]/g, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/+/g, "/");
  return {
    folderId: null,
    subPath: cleanPath,
    label: cleanPath ? `My Drive/${cleanPath}` : "My Drive (root)",
  };
}

/**
 * Accepts either:
 *  - A bare Google OAuth2 access token (e.g. "ya29.a0...")
 *  - A JSON token object (e.g. from `rclone authorize "drive"` or Google OAuth callback)
 *  - Pasted `rclone authorize "drive"` output containing ---> {...} <---
 */
export function normalizeGoogleDriveToken(
  raw: string,
): { ok: true; tokenJson: string; hasRefreshToken: boolean; bareAccessToken: string | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: "Paste a Google Drive OAuth token JSON (from Sign in or `rclone authorize \"drive\"`) or a `ya29...` access token.",
    };
  }

  // Bare Google access token (e.g. from OAuth Playground)
  if (/^ya29\.[A-Za-z0-9._~+/=-]{20,}$/.test(trimmed)) {
    const obj = {
      access_token: trimmed,
      token_type: "Bearer",
      expiry: "2099-01-01T00:00:00Z",
    };
    return {
      ok: true,
      tokenJson: JSON.stringify(obj),
      hasRefreshToken: false,
      bareAccessToken: trimmed,
    };
  }

  // Try extracting JSON object even if user pasted the surrounding rclone authorize banner
  let candidate = trimmed;
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    candidate = trimmed.slice(start, end + 1);
  }

  try {
    const parsed = JSON.parse(candidate) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Token must be a JSON object or a `ya29...` access token." };
    }
    const accessToken = typeof parsed.access_token === "string" ? parsed.access_token.trim() : "";
    const refreshToken = typeof parsed.refresh_token === "string" ? parsed.refresh_token.trim() : "";
    if (!accessToken && !refreshToken) {
      return {
        ok: false,
        error: "That JSON doesn't contain `access_token` or `refresh_token`.",
      };
    }
    const normalized: Record<string, string> = {
      access_token: accessToken,
      token_type: typeof parsed.token_type === "string" && parsed.token_type ? parsed.token_type : "Bearer",
    };
    if (refreshToken) normalized.refresh_token = refreshToken;
    if (typeof parsed.expiry === "string" && parsed.expiry) {
      normalized.expiry = parsed.expiry;
    } else if (typeof parsed.expires_in === "number" && Number.isFinite(parsed.expires_in)) {
      normalized.expiry = new Date(Date.now() + parsed.expires_in * 1000).toISOString();
    } else if (!refreshToken) {
      normalized.expiry = "2099-01-01T00:00:00Z";
    } else {
      normalized.expiry = new Date(Date.now() + 3500_000).toISOString();
    }
    return {
      ok: true,
      tokenJson: JSON.stringify(normalized),
      hasRefreshToken: Boolean(refreshToken),
      bareAccessToken: accessToken || null,
    };
  } catch {
    return {
      ok: false,
      error: "Could not parse Google Drive token. Paste a `ya29...` access token or the `{...}` JSON from `rclone authorize \"drive\"`.",
    };
  }
}

export function validateServiceAccountJson(
  raw: string,
): { ok: true; json: string; clientEmail: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste or upload a Google Service Account JSON key file." };
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (
      parsed.type !== "service_account" ||
      typeof parsed.client_email !== "string" ||
      typeof parsed.private_key !== "string"
    ) {
      return {
        ok: false,
        error: "That JSON is not a Google Service Account key (missing type, client_email, or private_key).",
      };
    }
    return { ok: true, json: JSON.stringify(parsed), clientEmail: parsed.client_email };
  } catch {
    return { ok: false, error: "Invalid JSON in Google Service Account key." };
  }
}

function iniLine(key: string, val: string): string {
  return `${key} = ${val.replace(/[\r\n]+/g, " ").trim()}`;
}

/**
 * Generates an rclone.conf block for direct Google Drive uploads & Cloud Relay streaming.
 */
export function buildGDriveRcloneConfig(
  dest: GDriveDestination,
  saFilePath: string,
  fallbackSubfolder?: string,
  serverOAuth?: { clientId?: string; clientSecret?: string },
): { rcloneConf: string; target: string; saJson?: string; label: string } {
  const folder = parseGoogleDriveFolderInput(dest.folder);
  const lines = ["[gdrive]", "type = drive", "scope = drive"];

  let saJson: string | undefined;
  if (dest.authMode === "service_account") {
    const checked = validateServiceAccountJson(dest.serviceAccountJson);
    if (!checked.ok) throw new Error(checked.error);
    saJson = checked.json;
    lines.push(iniLine("service_account_file", saFilePath));
  } else {
    const checked = normalizeGoogleDriveToken(dest.token);
    if (!checked.ok) throw new Error(checked.error);
    const effectiveClientId =
      dest.clientId.trim() ||
      (checked.hasRefreshToken ? serverOAuth?.clientId?.trim() ?? "" : "");
    const effectiveClientSecret =
      dest.clientSecret.trim() ||
      (checked.hasRefreshToken && !dest.clientId.trim()
        ? serverOAuth?.clientSecret?.trim() ?? ""
        : "");
    if (effectiveClientId) lines.push(iniLine("client_id", effectiveClientId));
    if (effectiveClientSecret) lines.push(iniLine("client_secret", effectiveClientSecret));
    lines.push(iniLine("token", checked.tokenJson));
  }

  if (folder.folderId) {
    lines.push(iniLine("root_folder_id", folder.folderId));
  }
  const cleanTeamDrive = dest.teamDriveId.trim().replace(/[^A-Za-z0-9_-]/g, "");
  if (cleanTeamDrive) {
    lines.push(iniLine("team_drive", cleanTeamDrive));
  }

  const subPath = folder.folderId
    ? ""
    : folder.subPath || (fallbackSubfolder ? fallbackSubfolder.replace(/^\/+|\/+$/g, "") : "");
  const target = subPath ? `gdrive:${subPath}` : "gdrive:";
  const label = folder.folderId
    ? `Google Drive (${folder.label})`
    : subPath
      ? `Google Drive / ${subPath}`
      : "Google Drive (My Drive)";

  return {
    rcloneConf: lines.join("\n") + "\n",
    target,
    saJson,
    label,
  };
}
