import { afterEach, describe, expect, test } from "bun:test";
import {
  customDomainTarget,
  isZoneRoot,
  routingRecordType,
  sameDnsName,
} from "../../apps/web/src/lib/domains/domain-target";
import { RESERVED_PROJECT_SLUGS } from "../../apps/web/src/lib/services/slug";

const saved = {
  target: process.env.MULTIVRS_DOMAIN_TARGET,
  base: process.env.MULTIVRS_DEPLOYMENT_DOMAIN,
};

afterEach(() => {
  for (const [key, value] of [
    ["MULTIVRS_DOMAIN_TARGET", saved.target],
    ["MULTIVRS_DEPLOYMENT_DOMAIN", saved.base],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("custom domain target", () => {
  test("points at cname on the deployment domain", () => {
    delete process.env.MULTIVRS_DOMAIN_TARGET;
    process.env.MULTIVRS_DEPLOYMENT_DOMAIN = "Multivrs.app.";
    expect(customDomainTarget()).toBe("cname.multivrs.app");
  });

  test("takes an explicit target over the deployment domain", () => {
    process.env.MULTIVRS_DOMAIN_TARGET = "Edge.Example.net.";
    process.env.MULTIVRS_DEPLOYMENT_DOMAIN = "multivrs.app";
    expect(customDomainTarget()).toBe("edge.example.net");
  });

  test("has no target without a deployment domain", () => {
    delete process.env.MULTIVRS_DOMAIN_TARGET;
    delete process.env.MULTIVRS_DEPLOYMENT_DOMAIN;
    expect(customDomainTarget()).toBeNull();
  });

  test("keeps the cname label from becoming a project address", () => {
    expect(RESERVED_PROJECT_SLUGS.has("cname")).toBe(true);
  });
});

describe("routing record", () => {
  test("a subdomain takes a CNAME", () => {
    expect(routingRecordType("www.kontinueai.com", "kontinueai.com", null)).toBe("CNAME");
    expect(routingRecordType("app.example.co.uk", "example.co.uk", "vercel")).toBe("CNAME");
  });

  test("a zone root takes an ALIAS unless its host flattens a CNAME", () => {
    expect(routingRecordType("kontinueai.com", "kontinueai.com", "vercel")).toBe("ALIAS");
    expect(routingRecordType("kontinueai.com", "kontinueai.com", "cloudflare")).toBe("CNAME");
  });

  test("finds the root from the zone, or two labels when the zone is unknown", () => {
    expect(isZoneRoot("example.co.uk", "example.co.uk")).toBe(true);
    expect(isZoneRoot("shop.example.com", "example.com")).toBe(false);
    expect(isZoneRoot("example.com", null)).toBe(true);
    expect(isZoneRoot("shop.example.com", null)).toBe(false);
  });

  test("compares DNS names without case or a trailing dot", () => {
    expect(sameDnsName("CNAME.multivrs.app.", "cname.multivrs.app")).toBe(true);
    expect(sameDnsName("cname.multivrs.app", "fallback.multivrs.app")).toBe(false);
  });
});
