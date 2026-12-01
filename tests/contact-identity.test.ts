/// <reference types="vite/client" />
import { expect, it } from "vitest";
import { parse } from "yaml";
import types from "../types/hubspot.yml?raw";
import producers from "../producers/hubspot.yml?raw";

// Contract test over the shipped realm: the merge key Worlds receives for each matching row,
// not the key used to fetch that row. A missing merge key means no node or edge on that read.
const contact = parse(types).find((t: { name: string }) => t.name === "HubSpotContact");
const searches = parse(producers);
const fields = Object.entries<{ metadata?: { identity?: string; hub?: string } }>(contact.properties);
const identities = fields.filter(([, field]) => field.metadata?.identity === "true").map(([name]) => name);
const personKeys = fields.filter(([, field]) => field.metadata?.hub === "Person").map(([name]) => name);
type Row = Record<string, string>;
const phoneOnly = { hs_object_id: "501", phone: "+12025550123", hubspot_owner_id: "77" };
const emailed = { hs_object_id: "502", email: "dana@example.com", hubspot_owner_id: "77" };

function contactIds(anchorLabel: string, anchor: Row, rows: Row[]) {
  const join = contact.virtualJoins.find((j: { anchorLabel: string }) => j.anchorLabel === anchorLabel);
  const search = searches.find((s: { name: string }) => s.name === join.producer);
  const key = anchor[join.keyField];
  expect(key).toBeTruthy();
  expect(identities).toHaveLength(1);
  return rows.flatMap(row => {
    const record = Object.fromEntries(search.args.properties.map((p: string) => [p, row[p]]));
    if (search.echoKeyAs) record[search.echoKeyAs] = key;
    const id = record[identities[0]];
    return record[join.recordKeyField] === key && id ? [id] : [];
  });
}

it("the owner and deal both see the same phone-only and emailed contact IDs", () => {
  const records = [phoneOnly, emailed];
  const ownerIds = contactIds("HubSpotOwner", { id: "77" }, records);
  const dealIds = contactIds("HubSpotDeal", { hs_object_id: "99" }, records);
  expect(ownerIds).toEqual(["501", "502"]);
  expect(dealIds).toEqual(ownerIds);
});

it("a Person matches only by email and reaches the existing CRM record, even after an email change", () => {
  expect(personKeys).toEqual(["email"]);
  const changed = { ...emailed, email: "new@example.com" };
  const ownerIds = contactIds("HubSpotOwner", { id: "77" }, [emailed]);
  const personIds = contactIds("Person", { primaryEmail: changed.email }, [phoneOnly, emailed, changed]);
  expect(personIds).toEqual(["502"]);
  expect(personIds).toEqual(ownerIds);
});
