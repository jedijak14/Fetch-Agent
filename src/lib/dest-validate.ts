import type { CloudDestination } from "./client-types";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function validateCloudDestination(
  raw: Record<string, unknown>,
  opts: { allowPut?: boolean } = {},
): { ok: true; dest: CloudDestination } | { ok: false; error: string } {
  const mode = str(raw.mode);
  if (mode === "put") {
    if (opts.allowPut === false) {
      return {
        ok: false,
        error: "Cloud Relay requires S3/R2/B2 or an rclone remote (HTTP PUT only supports a single file).",
      };
    }
    const url = str(raw.url);
    try {
      const p = new URL(url).protocol;
      if (p !== "http:" && p !== "https:") throw new Error();
    } catch {
      return { ok: false, error: "Enter a valid upload URL (https://...)." };
    }
    return {
      ok: true,
      dest: {
        mode: "put",
        url,
        headers: typeof raw.headers === "string" ? raw.headers : "",
      },
    };
  }

  if (mode === "s3") {
    const bucket = str(raw.bucket);
    const accessKeyId = str(raw.accessKeyId);
    const secretAccessKey = str(raw.secretAccessKey);
    if (!bucket || !accessKeyId || !secretAccessKey) {
      return { ok: false, error: "Bucket, access key ID, and secret access key are required." };
    }
    if (!/^[A-Za-z0-9._-]+$/.test(bucket)) {
      return { ok: false, error: "That bucket name contains invalid characters." };
    }
    return {
      ok: true,
      dest: {
        mode: "s3",
        bucket,
        accessKeyId,
        secretAccessKey,
        endpoint: str(raw.endpoint),
        region: str(raw.region),
        key: str(raw.key),
        sessionToken: str(raw.sessionToken),
      },
    };
  }

  if (mode === "rclone") {
    const config = typeof raw.config === "string" ? raw.config : "";
    const target = str(raw.dest);
    if (!config.trim() || !/^[^\s:]+:/.test(target)) {
      return { ok: false, error: "Paste an rclone.conf and a destination like remote:folder." };
    }
    return { ok: true, dest: { mode: "rclone", config, dest: target } };
  }

  return { ok: false, error: "Choose an upload URL, S3/R2 bucket, or rclone remote." };
}
