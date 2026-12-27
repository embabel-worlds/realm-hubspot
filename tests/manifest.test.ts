/**
 * `dist/manifest.json` names every method the realm offers. These tests hold it to the classes in
 * `wasm/handlers.ts`: a method can't be added, renamed or dropped in one alone, and each entry is
 * found the way the runtime finds it. `scripts/check-dist.mjs` compares descriptions and schemas.
 */
/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import * as handlers from "../wasm/handlers";
import manifestText from "../dist/manifest.json?raw";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const { entries }: Json = JSON.parse(manifestText);
const classes: Record<string, Json> = handlers;

describe("dist/manifest.json", () => {
  it("names only methods the exported classes define", () => {
    expect(entries.length).toBeGreaterThan(0);
    const unresolved = entries.filter((e: Json) => typeof classes[e.className]?.prototype[e.name] !== "function")
      .map((e: Json) => `${e.namespace}.${e.className}.${e.name}`);
    expect(unresolved).toEqual([]);
  });

  // The runtime picks the class by namespace: the exported class whose name in lower case is that namespace.
  it("gives every entry a namespace that reaches the class it names", () => {
    const byNamespace = Object.fromEntries(Object.entries(classes).map(([name, type]) => [name.toLowerCase(), type]));
    const astray = entries.filter((e: Json) => {
      const reached = byNamespace[e.namespace];
      return !reached || !(reached.prototype instanceof classes[e.className]) || reached.prototype[e.name] !== classes[e.className].prototype[e.name];
    }).map((e: Json) => `${e.namespace}.${e.name}`);
    expect(astray).toEqual([]);
  });

  it("advertises the nullable and string-map outputs of contact verbs", () => {
    const contactOutput = (name: string) => entries.find(
      (entry: Json) => entry.className === "HubSpotContact" && entry.name === name,
    ).outputSchema;

    expect(contactOutput("daysSinceContacted").type).toEqual(["number", "null"]);
    for (const name of ["logNote", "createFollowUpTask"]) {
      expect(contactOutput(name).properties.properties.additionalProperties).toEqual({ type: "string" });
    }
  });
});
