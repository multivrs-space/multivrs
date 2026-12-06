import { describe, expect, test } from "bun:test";
import {
  billedProject,
  isWarmRequest,
  parseRuntimeRequest,
} from "../../apps/compute-worker/src/request";

describe("native compute request boundary", () => {
  test("accepts a deployment id and content hash", () => {
    const request = new Request("https://compute.internal/hello", {
      headers: {
        "x-multivrs-artifact": "a".repeat(64),
        "x-multivrs-deployment": "deployment_123",
        "x-multivrs-entrypoint": "server",
        "x-multivrs-runtime": "bun",
      },
    });
    expect(parseRuntimeRequest(request)).toEqual({
      artifactHash: "a".repeat(64),
      deploymentId: "deployment_123",
      entrypoint: "server",
      environment: {},
      runtime: "bun",
    });
  });

  test("tells a warm-up apart from a visit", () => {
    const headers = {
      "x-multivrs-artifact": "c".repeat(64),
      "x-multivrs-deployment": "deployment_789",
      "x-multivrs-entrypoint": "server",
      "x-multivrs-runtime": "bun",
    };
    const warm = new Request("https://compute.internal/", {
      headers: { ...headers, "x-multivrs-warm": "1" },
    });
    expect(isWarmRequest(warm)).toBe(true);
    expect(parseRuntimeRequest(warm)?.deploymentId).toBe("deployment_789");
    expect(isWarmRequest(new Request("https://compute.internal/", { headers }))).toBe(false);
  });

  test("names the project billed for the app's awake time", () => {
    const billed = new Request("https://compute.internal/", {
      headers: { "x-multivrs-project": "6f1c2a9e-4b7d-4e2a-9c1f-0d3b5a7e8c21" },
    });
    expect(billedProject(billed)).toBe("6f1c2a9e-4b7d-4e2a-9c1f-0d3b5a7e8c21");
    expect(billedProject(new Request("https://compute.internal/"))).toBeNull();
    const unsafe = new Request("https://compute.internal/", {
      headers: { "x-multivrs-project": "../other" },
    });
    expect(billedProject(unsafe)).toBeNull();
  });

  test("decodes validated runtime environment variables", () => {
    const environment = btoa(JSON.stringify({ API_URL: "https://api.example.com" }));
    const request = new Request("https://compute.internal", {
      headers: {
        "x-multivrs-artifact": "b".repeat(64),
        "x-multivrs-deployment": "deployment_456",
        "x-multivrs-environment": environment,
        "x-multivrs-entrypoint": "server.py",
        "x-multivrs-runtime": "python",
      },
    });
    expect(parseRuntimeRequest(request)?.environment).toEqual({
      API_URL: "https://api.example.com",
    });
  });

  test("rejects unsafe ids and malformed hashes", () => {
    const request = new Request("https://compute.internal", {
      headers: {
        "x-multivrs-artifact": "not-a-hash",
        "x-multivrs-deployment": "../../escape",
        "x-multivrs-entrypoint": "../server",
        "x-multivrs-runtime": "go",
      },
    });
    expect(parseRuntimeRequest(request)).toBeNull();
  });
});
