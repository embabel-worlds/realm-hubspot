/**
 * `scripts/check-dist.mjs` run on a copy of what it reads: it passes on the realm as shipped, and
 * each way the manifest and the source can drift apart fails it with a message that names the drift.
 */
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
// The realm carries no @types/node; load Node builtins untyped.
const builtin = (name: string): Promise<Json> => import(/* @vite-ignore */ name);
const { spawnSync } = await builtin("node:child_process");
const { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await builtin("node:fs");
const { tmpdir } = await builtin("node:os");
const { fileURLToPath } = await builtin("node:url");

const ROOT = fileURLToPath(import.meta.url).replace(/\/tests\/[^/]+$/, "");
const SOURCE = "wasm/handlers.ts";
const MANIFEST = "dist/manifest.json";
let copy: string;

beforeEach(() => {
  copy = mkdtempSync(`${tmpdir()}/check-dist-`);
  for (const file of [SOURCE, MANIFEST, "tests/realm-types.ts", "tsconfig.json"]) cpSync(`${ROOT}/${file}`, `${copy}/${file}`);
  git("init", "-q");
  git("add", ".");
});
afterEach(() => rmSync(copy, { recursive: true, force: true }));

function git(...args: string[]) {
  expect(spawnSync("git", args, { cwd: copy }).status).toBe(0);
}

function check(): { status: number; output: string } {
  const run = spawnSync("node", [`${ROOT}/scripts/check-dist.mjs`], { cwd: copy, encoding: "utf8" });
  return { status: run.status, output: run.stdout + run.stderr };
}

function editSource(edit: (source: string) => string) {
  const before = readFileSync(`${copy}/${SOURCE}`, "utf8");
  const after = edit(before);
  expect(after).not.toBe(before);
  writeFileSync(`${copy}/${SOURCE}`, after);
}

function editEntries(edit: (entries: Json[]) => Json[]) {
  const manifest = JSON.parse(readFileSync(`${copy}/${MANIFEST}`, "utf8"));
  writeFileSync(`${copy}/${MANIFEST}`, JSON.stringify({ ...manifest, entries: edit(manifest.entries) }));
}

const changeEntry = (name: string, change: Json) =>
  editEntries((entries) => entries.map((e) => (e.name === name ? { ...e, ...change } : e)));

describe("scripts/check-dist.mjs", { timeout: 30_000 }, () => {
  it("passes on the realm as shipped", () => {
    const { status, output } = check();
    expect(output).toContain("matches wasm/handlers.ts (11 methods)");
    expect(status).toBe(0);
  });

  const drifts: [string, () => void, string][] = [
    ["a description that differs", () => changeEntry("fullName", { description: "Old." }), "HubSpotContact.fullName: description"],
    ["an input schema that differs", () => changeEntry("isStale", { inputSchema: { type: "string" } }), "HubSpotContact.isStale: inputSchema"],
    ["a result that lost its null", () => changeEntry("daysSinceContacted", { outputSchema: { type: "number" } }), "HubSpotContact.daysSinceContacted: outputSchema"],
    ["a method missing from the manifest", () => editEntries((all) => all.filter((e) => e.name !== "logNote")), "HubSpotContact.logNote is only in wasm/handlers.ts"],
    ["a method missing from the source", () => changeEntry("hasDomain", { name: "hasSite" }), "HubSpotCompany.hasSite is only in dist/manifest.json"],
    ["a private method in the manifest", () => changeEntry("logNote", { name: "resolveId" }), "HubSpotContact.resolveId is only in dist/manifest.json"],
    ["a class the source does not export", () => changeEntry("displayName", { className: "Seller" }), "names Seller, which wasm/handlers.ts does not export"],
    ["a class the manifest does not list", () => editEntries((all) => all.filter((e) => e.className !== "HubSpotOwner")), "exports HubSpotOwner, which dist/manifest.json lists no methods of"],
    ["an empty manifest", () => editEntries(() => []), "lists no methods"],
    ["source that types can't be stripped from", () => editSource((s) => `${s}\nenum Tier { Effect }\n`), "does not strip"],
    ["a type it has no schema for", () => editSource((s) => s.replace("hasDomain(): boolean", "hasDomain(): bigint")), "no JSON Schema for type 'bigint'"],
    ["another file in dist/", () => { writeFileSync(`${copy}/dist/package.json`, "{}"); git("add", "."); }, "not:\n  dist/package.json"],
  ];
  it.each(drifts)("fails on %s", (_name, drift, message) => {
    drift();
    const { status, output } = check();
    expect(output).toContain(message);
    expect(status).toBe(1);
  });
});
