import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  buildManifestEntries,
  extractFilenameFromUrl,
  groupArchiveSets,
  naturalCompare,
  parseBulkLinks,
  parseVolumeInfo,
  serializeManifestTsv,
} from "../rar-utils.ts";
import { PIPELINE_SCRIPT } from "../pipeline-script.ts";
import { UPLOAD_SCRIPT } from "../upload-script.ts";
import {
  buildGDriveRcloneConfig,
  normalizeGoogleDriveToken,
  parseGoogleDriveFolderInput,
  parseGoogleDriveUrl,
  validateServiceAccountJson,
} from "../gdrive.ts";
import { validateCloudDestination } from "../dest-validate.ts";
import { toFallbackSnapshot } from "../client-types.ts";

test("naturalCompare sorts multi-volume parts numerically", () => {
  const input = [
    "archive.part100.rar",
    "archive.part2.rar",
    "archive.part10.rar",
    "archive.part1.rar",
    "archive.part99.rar",
  ];
  input.sort(naturalCompare);
  assert.deepEqual(input, [
    "archive.part1.rar",
    "archive.part2.rar",
    "archive.part10.rar",
    "archive.part99.rar",
    "archive.part100.rar",
  ]);
});

test("parseBulkLinks parses 250+ RAR links and deduplicates cleanly", () => {
  const urls: string[] = [];
  for (let i = 1; i <= 250; i++) {
    urls.push(`https://cdn.example.com/big/bundle.part${String(i).padStart(3, "0")}.rar`);
  }
  // Add duplicates, a magnet, and a torrent
  urls.push(urls[0], urls[10]);
  urls.push("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Sample+ISO");
  urls.push("https://cdn.example.com/big/sample.torrent");

  const result = parseBulkLinks(urls.join("\n"));
  assert.equal(result.rars.length, 250);
  assert.equal(result.duplicatesSkipped, 2);
  assert.equal(result.magnets.length, 1);
  assert.equal(result.magnets[0].name, "Sample ISO");
  assert.equal(result.torrents.length, 1);
});

test("groupArchiveSets groups modern partN.rar, classic .rar/.r00/.s00, and .7z.001 + detects missing gaps", () => {
  const links = [
    // Modern RAR with missing part 3
    { url: "https://a.test/game.part04.rar", name: "game.part04.rar" },
    { url: "https://a.test/game.part01.rar", name: "game.part01.rar" },
    { url: "https://a.test/game.part02.rar", name: "game.part02.rar" },
    // Classic RAR crossing r99 -> s00
    { url: "https://a.test/old.rar", name: "old.rar" },
    { url: "https://a.test/old.r00", name: "old.r00" },
    { url: "https://a.test/old.r01", name: "old.r01" },
    // Split 7z missing part 1
    { url: "https://a.test/pack.7z.002", name: "pack.7z.002" },
    { url: "https://a.test/pack.7z.003", name: "pack.7z.003" },
    // Standalone rar
    { url: "https://a.test/patch.rar", name: "patch.rar" },
  ];

  const sets = groupArchiveSets(links);
  assert.equal(sets.length, 4);

  const gameSet = sets.find((s) => s.stem === "game");
  assert.ok(gameSet);
  assert.equal(gameSet.format, "part-rar");
  assert.deepEqual(gameSet.missingParts, [3]);
  assert.equal(gameSet.hasFirstVolume, true);
  assert.deepEqual(
    gameSet.items.map((i) => i.name),
    ["game.part01.rar", "game.part02.rar", "game.part04.rar"],
  );

  const oldSet = sets.find((s) => s.stem === "old");
  assert.ok(oldSet);
  assert.equal(oldSet.format, "classic-rar");
  assert.deepEqual(oldSet.missingParts, []);
  assert.equal(oldSet.hasFirstVolume, true);

  const packSet = sets.find((s) => s.stem === "pack");
  assert.ok(packSet);
  assert.equal(packSet.format, "split-7z");
  assert.equal(packSet.hasFirstVolume, false);
  assert.deepEqual(packSet.missingParts, [1]);

  const patchSet = sets.find((s) => s.stem === "patch");
  assert.ok(patchSet);
  assert.equal(patchSet.format, "single");
});

test("parseVolumeInfo handles classic .s00 extensions past .r99", () => {
  const r99 = parseVolumeInfo("huge.r99");
  const s00 = parseVolumeInfo("huge.s00");
  assert.equal(r99.format, "classic-rar");
  assert.equal(s00.format, "classic-rar");
  assert.equal(r99.partNumber, 100);
  assert.equal(s00.partNumber, 101);
});

test("buildManifestEntries handles query filenames, preserves extensions, and serializes TSV safely", () => {
  const urls = [
    "https://host.example/dl?token=abc&file=release.part10.rar",
    "https://host.example/dl?token=def&file=release.part2.rar",
    "https://host.example/dl?token=ghi&file=release.part1.rar",
    "https://mirror.example/dl?token=xyz&file=release.part1.rar", // same name on mirror
  ];
  assert.equal(extractFilenameFromUrl(urls[0]), "release.part10.rar");

  const entries = buildManifestEntries(urls);
  assert.equal(entries.length, 4);
  assert.equal(entries[0].name, "release.part1.rar");
  assert.equal(entries[1].name, "release_dup2.part1.rar");
  assert.equal(entries[2].name, "release.part2.rar");
  assert.equal(entries[3].name, "release.part10.rar");

  const tsv = serializeManifestTsv(entries);
  const lines = tsv.trim().split("\n");
  assert.equal(lines.length, 4);
  assert.equal(lines[0].split("\t").length, 3);
});

test("PIPELINE_SCRIPT passes bash -n syntax validation", () => {
  const res = spawnSync("bash", ["-n"], { input: PIPELINE_SCRIPT, encoding: "utf-8" });
  assert.equal(res.status, 0, `PIPELINE_SCRIPT bash syntax error:\n${res.stderr}`);
  assert.ok(PIPELINE_SCRIPT.includes("manifest.tsv"), "must read manifest.tsv instead of env var");
  assert.ok(PIPELINE_SCRIPT.includes("pause_requested"), "must support checkpoint pause flag");
  assert.ok(PIPELINE_SCRIPT.includes("relay_flush"), "must support Cloud Relay disk flushing");
});

test("UPLOAD_SCRIPT passes bash -n syntax validation", () => {
  const res = spawnSync("bash", ["-n"], { input: UPLOAD_SCRIPT, encoding: "utf-8" });
  assert.equal(res.status, 0, `UPLOAD_SCRIPT bash syntax error:\n${res.stderr}`);
  assert.ok(UPLOAD_SCRIPT.includes("gdrive)"), "must support native Google Drive upload");
  assert.ok(UPLOAD_SCRIPT.includes("upload.pid"), "must track upload PID");
  assert.ok(UPLOAD_SCRIPT.includes("gdrive-sa.json"), "must clean up service account file");
});

test("PIPELINE_SCRIPT embedded python3 heredocs compile cleanly (no JS escape corruption)", () => {
  const pyBlocks = [...PIPELINE_SCRIPT.matchAll(/<<['"]?(PYEOF|PY)['"]?\n([\s\S]*?)\n\1\b/g)];
  assert.ok(pyBlocks.length >= 4, `expected >=4 embedded Python blocks, found ${pyBlocks.length}`);
  for (let i = 0; i < pyBlocks.length; i++) {
    const code = pyBlocks[i][2];
    const check = spawnSync(
      "python3",
      ["-c", "import sys; compile(sys.stdin.read(), f'heredoc_{sys.argv[1]}', 'exec')", String(i)],
      { input: code, encoding: "utf-8" },
    );
    assert.equal(check.status, 0, `Python heredoc #${i} failed syntax check:\n${check.stderr}\n---\n${code}`);
  }
  assert.ok(PIPELINE_SCRIPT.includes("worker.pid"), "must write worker.pid");
  assert.ok(PIPELINE_SCRIPT.includes('"$W/secrets"'), "must scrub secrets directory on exit/pause");
  assert.ok(PIPELINE_SCRIPT.includes("gd_cookie_"), "must scrub Google Drive cookies");
});

test("parseGoogleDriveUrl handles files, folders, usercontent, resourcekeys, and non-Drive URLs", () => {
  const fileView = parseGoogleDriveUrl(
    "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view?usp=sharing&resourcekey=0-xyz",
  );
  assert.deepEqual(fileView, {
    kind: "file",
    id: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    resourceKey: "0-xyz",
    canonicalUrl: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view?resourcekey=0-xyz",
  });

  const uc = parseGoogleDriveUrl(
    "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrStUvWxYz012345&export=download",
  );
  assert.equal(uc?.kind, "file");
  assert.equal(uc?.id, "1AbCdEfGhIjKlMnOpQrStUvWxYz012345");

  const folder = parseGoogleDriveUrl(
    "https://drive.google.com/drive/u/0/folders/0B123456789abcdefghijkLMNOP",
  );
  assert.equal(folder?.kind, "folder");
  assert.equal(folder?.id, "0B123456789abcdefghijkLMNOP");

  const embedded = parseGoogleDriveUrl(
    "https://drive.google.com/embeddedfolderview?id=0B123456789abcdefghijkLMNOP",
  );
  assert.equal(embedded?.kind, "folder");
  assert.equal(embedded?.id, "0B123456789abcdefghijkLMNOP");

  assert.equal(parseGoogleDriveUrl("https://example.com/file/d/12345678901234567"), null);
});

test("parseGoogleDriveFolderInput parses URLs, bare IDs, subfolder paths, and blank root", () => {
  const root = parseGoogleDriveFolderInput("");
  assert.equal(root.folderId, null);
  assert.equal(root.subPath, "");

  const fromUrl = parseGoogleDriveFolderInput(
    "https://drive.google.com/drive/folders/1FolderIdABCDEFGHIJKLMNO?usp=sharing",
  );
  assert.equal(fromUrl.folderId, "1FolderIdABCDEFGHIJKLMNO");

  const fromId = parseGoogleDriveFolderInput("1FolderIdABCDEFGHIJKLMNO");
  assert.equal(fromId.folderId, "1FolderIdABCDEFGHIJKLMNO");

  const fromPath = parseGoogleDriveFolderInput("/Fetch-Agent/Archives 2026/");
  assert.equal(fromPath.folderId, null);
  assert.equal(fromPath.subPath, "Fetch-Agent/Archives 2026");
});

test("Google Drive token, service account validation, and rclone config builder work safely", () => {
  const bare = normalizeGoogleDriveToken("ya29.a0ARrdaM_example_token_1234567890");
  assert.ok(bare.ok);
  assert.equal(bare.bareAccessToken, "ya29.a0ARrdaM_example_token_1234567890");
  assert.equal(bare.hasRefreshToken, false);

  const rcloneBanner = `Paste the following into your remote machine --->\n${JSON.stringify({
    access_token: "ya29.test_access_12345",
    refresh_token: "1//refresh_xyz",
  })}\n<---End paste`;
  const fullJson = normalizeGoogleDriveToken(rcloneBanner);
  assert.ok(fullJson.ok);
  assert.equal(fullJson.hasRefreshToken, true);

  const bad = normalizeGoogleDriveToken("not-a-token");
  assert.equal(bad.ok, false);

  const saRaw = JSON.stringify({
    type: "service_account",
    client_email: "bot@my-project.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
  });
  const sa = validateServiceAccountJson(saRaw);
  assert.ok(sa.ok);
  assert.equal(sa.clientEmail, "bot@my-project.iam.gserviceaccount.com");

  const cfgOAuth = buildGDriveRcloneConfig(
    {
      mode: "gdrive",
      authMode: "oauth",
      token: fullJson.tokenJson,
      clientId: "",
      clientSecret: "",
      serviceAccountJson: "",
      folder: "https://drive.google.com/drive/folders/1FolderIdABCDEFGHIJKLMNO",
      teamDriveId: "0ADriveId123456789",
    },
    "/tmp/fa/state/gdrive-sa.json",
    undefined,
    { clientId: "srv-client", clientSecret: "srv-secret" },
  );
  assert.ok(cfgOAuth.rcloneConf.includes("type = drive"));
  assert.ok(cfgOAuth.rcloneConf.includes("client_id = srv-client"));
  assert.ok(cfgOAuth.rcloneConf.includes("client_secret = srv-secret"));
  assert.ok(cfgOAuth.rcloneConf.includes("root_folder_id = 1FolderIdABCDEFGHIJKLMNO"));
  assert.ok(cfgOAuth.rcloneConf.includes("team_drive = 0ADriveId123456789"));
  assert.equal(cfgOAuth.target, "gdrive:");

  const cfgSa = buildGDriveRcloneConfig(
    {
      mode: "gdrive",
      authMode: "service_account",
      token: "",
      clientId: "",
      clientSecret: "",
      serviceAccountJson: saRaw,
      folder: "Backups/2026",
      teamDriveId: "",
    },
    "/tmp/fa/state/gdrive-sa.json",
  );
  assert.ok(cfgSa.rcloneConf.includes("service_account_file = /tmp/fa/state/gdrive-sa.json"));
  assert.equal(cfgSa.target, "gdrive:Backups/2026");
  assert.ok(!cfgSa.rcloneConf.includes("srv-secret"));
});

test("validateCloudDestination accepts native Google Drive oauth & service_account and rejects HTTP PUT relay", () => {
  const okGd = validateCloudDestination({
    mode: "gdrive",
    authMode: "oauth",
    token: "ya29.a0ARrdaM_example_token_1234567890",
    folder: "MyUploads",
  });
  assert.equal(okGd.ok, true);

  const noPut = validateCloudDestination(
    { mode: "put", url: "https://example.com/upload" },
    { allowPut: false },
  );
  assert.equal(noPut.ok, false);
});

test("parseBulkLinks and groupArchiveSets classify direct Google Drive files & folders", () => {
  const input = [
    "https://drive.google.com/file/d/1FileOne1234567890abcdefg/view?usp=sharing",
    "https://drive.google.com/file/d/1FileTwo1234567890abcdefg/view?usp=sharing",
    "https://drive.google.com/drive/folders/1FolderXYZ1234567890abcd",
  ].join("\n");
  const parsed = parseBulkLinks(input);
  assert.equal(parsed.rars.length, 3);
  const sets = groupArchiveSets(parsed.rars);
  assert.ok(sets.some((s) => s.format === "gdrive"));
  assert.ok(sets.some((s) => s.format === "gdrive-folder"));
});

test("toFallbackSnapshot strips secrets/logs and retains stateless rehydration fields", () => {
  const snap = toFallbackSnapshot({
    id: "job-1",
    status: "running",
    sourceType: "rar",
    sourceLabel: "Demo",
    pageUrl: null,
    client: "qbittorrent",
    sandboxId: "sbx_123",
    resultPath: null,
    resultName: null,
    resultSize: 0,
    logs: "HUGE LOG DATA",
    error: null,
    deliveredTo: null,
    expiresAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    endlessMode: true,
    windowMinutes: 58,
    cycleCount: 1,
    cycleStartedAt: "2026-01-01T00:00:00.000Z",
    totalRuntimeSec: 12,
    pausedAt: null,
    deliveryMode: "sandbox",
    manifest: null,
    progress: null,
    serverTracked: false,
  });
  assert.equal(snap.sandboxId, "sbx_123");
  assert.equal("logs" in snap, false);
});
