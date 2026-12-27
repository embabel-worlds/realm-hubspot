/**
 * `dist/manifest.json` names every method the realm offers. These tests hold it to the classes in
 * `wasm/handlers.ts`: a method can't be added, renamed or dropped in one alone, and each entry is
 * found the way the runtime finds it. Descriptions and schemas are not compared.
 */
/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import * as handlers from "../wasm/handlers";
import { Entity } from "./realm-types";
import manifestText from "../dist/manifest.json?raw";
import typesText from "../types/hubspot.yml?raw";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const { entries }: Json = JSON.parse(manifestText);
const classes: Record<string, Json> = handlers;
/** What a TypeScript `private` member leaves no trace of at run time. */
const PRIVATE = new Set(["constructor", "api", "resolveId"]);

describe("dist/manifest.json", () => {
  // The aliases (`Contact` for the namespace `contact`) add no method, so each type's class is the one extending Entity.
  const own = Object.entries(classes).filter(([, type]) => Object.getPrototypeOf(type) === Entity);

  it.each(own)("lists every method of %s, and no other", (name, type) => {
    const methods = Object.getOwnPropertyNames(type.prototype).filter((method) => !PRIVATE.has(method));
    const listed = entries.filter((e: Json) => e.className === name).map((e: Json) => e.name);
    expect(listed.sort()).toEqual([...methods, "neighbors"].sort());
  });

  it("names only those classes", () => {
    expect([...new Set(entries.map((e: Json) => e.className))].sort()).toEqual(own.map(([name]) => name).sort());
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

  // The host gives a method to the type `onType` names, so a name types/hubspot.yml lacks would lose it.
  it("puts every method on the declared type its class is named after", () => {
    const declared = parse(typesText).map((type: Json) => type.name);
    for (const entry of entries) {
      expect(entry.onType).toBe(entry.className);
      expect(declared).toContain(entry.onType);
    }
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
