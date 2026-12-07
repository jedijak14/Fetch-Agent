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
});
