"use client";

import type { CloudDestination } from "@/lib/client-types";

export type CloudFormState = {
  mode: "put" | "s3" | "rclone";
  putUrl: string;
  putHeaders: string;
  endpoint: string;
  region: string;
  bucket: string;
  key: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  rcConfig: string;
  rcDest: string;
};

export function createDefaultCloudForm(defaultMode: "put" | "s3" | "rclone" = "s3"): CloudFormState {
  return {
    mode: defaultMode,
    putUrl: "",
    putHeaders: "",
    endpoint: "",
    region: "auto",
    bucket: "",
    key: "",
    accessKeyId: "",
    secretAccessKey: "",
    sessionToken: "",
    rcConfig: "",
    rcDest: "",
  };
}

export function cloudFormToDestination(state: CloudFormState): CloudDestination {
  if (state.mode === "put") {
    return {
      mode: "put",
      url: state.putUrl.trim(),
      headers: state.putHeaders,
    };
  }
  if (state.mode === "s3") {
    return {
      mode: "s3",
      endpoint: state.endpoint.trim(),
      region: state.region.trim(),
      bucket: state.bucket.trim(),
      key: state.key.trim(),
      accessKeyId: state.accessKeyId.trim(),
      secretAccessKey: state.secretAccessKey.trim(),
      sessionToken: state.sessionToken.trim(),
    };
  }
  return {
    mode: "rclone",
    config: state.rcConfig,
    dest: state.rcDest.trim(),
  };
}

const inputCls =
  "w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 transition focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/15";
const labelCls = "mb-1 block text-[11px] font-medium text-zinc-400";

export function CloudDestFields({
  value,
  onChange,
  allowPut = true,
  keyPlaceholder = "releases/my-archive",
  compact = false,
}: {
  value: CloudFormState;
  onChange: (next: CloudFormState) => void;
  allowPut?: boolean;
  keyPlaceholder?: string;
  compact?: boolean;
}) {
  const tabs: { id: "put" | "s3" | "rclone"; label: string }[] = allowPut
    ? [
        { id: "s3", label: "S3 / R2 / B2" },
        { id: "rclone", label: "rclone (70+)" },
        { id: "put", label: "PUT URL" },
      ]
    : [
        { id: "s3", label: "S3 / R2 / B2" },
        { id: "rclone", label: "rclone remote (Drive, Mega, SFTP…)" },
      ];

  const activeMode = !allowPut && value.mode === "put" ? "s3" : value.mode;

  const applyPreset = (preset: "aws" | "r2" | "b2") => {
    if (preset === "aws") onChange({ ...value, mode: "s3", endpoint: "", region: "us-east-1" });
    if (preset === "r2")
      onChange({
        ...value,
        mode: "s3",
        endpoint: "https://<account-id>.r2.cloudflarestorage.com",
        region: "auto",
      });
    if (preset === "b2")
      onChange({
        ...value,
        mode: "s3",
        endpoint: "https://s3.us-west-004.backblazeb2.com",
        region: "us-west-004",
      });
  };

  return (
    <div className="space-y-3">
      <div
        className="flex gap-1 rounded-lg border border-white/[0.06] bg-[#09090b] p-1 text-xs"
        role="tablist"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeMode === t.id}
            onClick={() => onChange({ ...value, mode: t.id })}
            className={`flex-1 rounded-md px-2.5 py-1.5 text-[11px] font-medium transition ${
              activeMode === t.id
                ? "bg-zinc-800 text-zinc-100 shadow-sm"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeMode === "s3" && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
            <span>Presets:</span>
            {(
              [
                ["r2", "Cloudflare R2"],
                ["b2", "Backblaze B2"],
                ["aws", "AWS S3"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => applyPreset(id)}
                className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] text-zinc-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
              >
                {label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className={labelCls}>Endpoint URL (leave blank for AWS S3)</label>
              <input
                className={`${inputCls} font-mono`}
                value={value.endpoint}
                onChange={(e) => onChange({ ...value, endpoint: e.target.value })}
                placeholder="https://<account>.r2.cloudflarestorage.com"
                autoComplete="off"
              />
            </div>
            <div>
              <label className={labelCls}>Bucket *</label>
              <input
                className={`${inputCls} font-mono`}
                value={value.bucket}
                onChange={(e) => onChange({ ...value, bucket: e.target.value })}
                placeholder="my-archives"
                autoComplete="off"
              />
            </div>
            <div>
              <label className={labelCls}>Region</label>
              <input
                className={`${inputCls} font-mono`}
                value={value.region}
                onChange={(e) => onChange({ ...value, region: e.target.value })}
                placeholder="auto / us-east-1"
                autoComplete="off"
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>
                {allowPut ? "Object key / prefix (optional)" : "Folder prefix inside bucket (optional)"}
              </label>
              <input
                className={`${inputCls} font-mono`}
                value={value.key}
                onChange={(e) => onChange({ ...value, key: e.target.value })}
                placeholder={keyPlaceholder}
                autoComplete="off"
              />
            </div>
            <div>
              <label className={labelCls}>Access key ID *</label>
              <input
                className={`${inputCls} font-mono`}
                value={value.accessKeyId}
                onChange={(e) => onChange({ ...value, accessKeyId: e.target.value })}
                autoComplete="off"
              />
            </div>
            <div>
              <label className={labelCls}>Secret access key *</label>
              <input
                type="password"
                className={`${inputCls} font-mono`}
                value={value.secretAccessKey}
                onChange={(e) => onChange({ ...value, secretAccessKey: e.target.value })}
                autoComplete="off"
              />
            </div>
          </div>
          {!compact && (
            <p className="text-[11px] text-zinc-500">
              Secrets stay strictly in memory and are scrubbed from the sandbox on completion. Never written to the database.
            </p>
          )}
        </div>
      )}

      {activeMode === "rclone" && (
        <div className="space-y-2.5">
          <div>
            <label className={labelCls}>rclone.conf contents *</label>
            <textarea
              className={`${inputCls} font-mono`}
              rows={compact ? 3 : 4}
              value={value.rcConfig}
              onChange={(e) => onChange({ ...value, rcConfig: e.target.value })}
              placeholder={"[gdrive]\ntype = drive\ntoken = {\"access_token\":\"...\"}"}
              autoComplete="off"
            />
          </div>
          <div>
            <label className={labelCls}>Destination remote:path *</label>
            <input
              className={`${inputCls} font-mono`}
              value={value.rcDest}
              onChange={(e) => onChange({ ...value, rcDest: e.target.value })}
              placeholder="gdrive:Archives/LargeBundle"
              autoComplete="off"
            />
          </div>
          <p className="text-[11px] text-zinc-500">
            Works with Google Drive, OneDrive, Dropbox, MEGA, SFTP, Pixeldrain, and 70+ providers supported by rclone.
          </p>
        </div>
      )}

      {activeMode === "put" && allowPut && (
        <div className="space-y-2.5">
          <div>
            <label className={labelCls}>Pre-signed PUT URL *</label>
            <input
              className={`${inputCls} font-mono`}
              value={value.putUrl}
              onChange={(e) => onChange({ ...value, putUrl: e.target.value })}
              placeholder="https://bucket.s3.amazonaws.com/file.zip?X-Amz-Signature=…"
              autoComplete="off"
            />
          </div>
          <div>
            <label className={labelCls}>Extra headers (optional, one per line)</label>
            <textarea
              className={`${inputCls} font-mono`}
              rows={2}
              value={value.putHeaders}
              onChange={(e) => onChange({ ...value, putHeaders: e.target.value })}
              placeholder="x-ms-blob-type: BlockBlob"
            />
          </div>
        </div>
      )}
    </div>
  );
}
