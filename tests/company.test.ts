import { describe, it, expect } from "vitest";
import { HubSpotCompany } from "../wasm/handlers";
import { entityForTest } from "./realm-types";

function company(fields: Partial<HubSpotCompany>) {
  return entityForTest(
    HubSpotCompany,
    { domain: "example.com", ...fields },
    { hubspot: {} },
  );
}

describe("HubSpotCompany", () => {
  it("hasDomain says whether the company has a domain to link by", () => {
    expect(company({}).hasDomain()).toBe(true);
    expect(company({ domain: "" }).hasDomain()).toBe(false);
  });
});
