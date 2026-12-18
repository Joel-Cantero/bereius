// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRequestId,
  getClientIdentifier,
  getRequestId,
  isCanonicalRequestOrigin,
  resolveTrustedRequestOrigin,
} from "@/lib/request-context";

describe("request context", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("requires both the Amplify viewer URL and forwarded host to match", () => {
    vi.stubEnv("AMPLIFY_BACKEND_BRANCH_ARN", "synthetic");
    const origin = new URL("https://example.test");
    const request = (host: string, forwarded: string) => new Request(`https://${host}/api/auth/csrf`, {
      headers: { host: "internal.compute.test", "x-forwarded-host": forwarded },
    });
    expect(isCanonicalRequestOrigin(request("example.test", "example.test"), origin)).toBe(true);
    expect(isCanonicalRequestOrigin(request("other.test", "example.test"), origin)).toBe(false);
    expect(isCanonicalRequestOrigin(request("example.test", "other.test"), origin)).toBe(false);
  });
  it("trusts only the platform-forwarded viewer host on hosted Amplify", () => {
    vi.stubEnv("AMPLIFY_BACKEND_URL", "https://backend.example.test");
    vi.stubEnv("AMPLIFY_BACKEND_BRANCH_ARN", "synthetic");
    const request = (url: string, forwarded: string) => new Request(url, {
      headers: { host: "internal.compute.test", "x-forwarded-host": forwarded },
    });
    expect(resolveTrustedRequestOrigin(request("https://bereius.example.test/api", "bereius.example.test"), "")?.origin)
      .toBe("https://bereius.example.test");
    expect(resolveTrustedRequestOrigin(request("https://bereius.example.test/api", "other.test"), "")).toBeNull();
    expect(resolveTrustedRequestOrigin(request("http://bereius.example.test/api", "bereius.example.test"), "")).toBeNull();
    expect(resolveTrustedRequestOrigin(
      request("https://bereius.example.test/api", "bereius.example.test"), "https://canonical.example.test",
    )).toBeNull();
  });

  it("allows only loopback origins for local Amplify and nothing when unconfigured", () => {
    const request = (url: string) => new Request(url, { headers: { host: new URL(url).host } });
    expect(resolveTrustedRequestOrigin(request("http://localhost:3000/api"), "")).toBeNull();
    vi.stubEnv("AMPLIFY_BACKEND_URL", "http://localhost:3002");
    expect(resolveTrustedRequestOrigin(request("http://localhost:3000/api"), "")?.origin).toBe("http://localhost:3000");
    expect(resolveTrustedRequestOrigin(request("http://example.test/api"), "")).toBeNull();
  });

  it("keeps a valid incoming request id", () => {
    const request = new Request("https://example.test/api/health", {
      headers: { "x-request-id": "edge-01:request_42" },
    });

    expect(getRequestId(request)).toBe("edge-01:request_42");
  });

  it("replaces an invalid incoming request id", () => {
    const request = new Request("https://example.test/api/health", {
      headers: { "x-request-id": "contains spaces and is not trusted" },
    });

    expect(getRequestId(request)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("creates a fresh internal request id", () => {
    expect(createRequestId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("prefers the edge-provided client address", () => {
    vi.stubEnv("TRUST_PROXY_HEADERS", "true");
    const request = new Request("https://example.test/api/auth/signin/email", {
      headers: {
        "cf-connecting-ip": "203.0.113.10",
        "x-forwarded-for": "198.51.100.2, 10.0.0.2",
      },
    });

    expect(getClientIdentifier(request)).toBe("203.0.113.10");
  });

  it("accepts a valid IPv6 edge address", () => {
    vi.stubEnv("TRUST_PROXY_HEADERS", "true");
    const request = new Request("https://example.test/api/auth/signin/email", {
      headers: { "cf-connecting-ip": "2001:DB8::1" },
    });

    expect(getClientIdentifier(request)).toBe("2001:db8::1");
  });

  it("ignores spoofable forwarding headers outside the trusted proxy boundary", () => {
    vi.stubEnv("TRUST_PROXY_HEADERS", "false");
    const request = new Request("https://example.test/api/auth/signin/email", {
      headers: { "cf-connecting-ip": "203.0.113.10" },
    });

    expect(getClientIdentifier(request)).toBe("untrusted-direct-client");
  });

  it("does not trust forwarded addresses when Cloudflare identity is absent", () => {
    vi.stubEnv("TRUST_PROXY_HEADERS", "true");
    const request = new Request("https://example.test/api/auth/signin/email", {
      headers: {
        "x-forwarded-for": "198.51.100.2, 10.0.0.2",
        "x-real-ip": "198.51.100.3",
      },
    });

    expect(getClientIdentifier(request)).toBe("unknown-edge-client");
  });

  it.each(["attacker-controlled", ":", ":::", "2001:db8::1::2"])(
    "rejects malformed Cloudflare client address %s",
    (edgeAddress) => {
      vi.stubEnv("TRUST_PROXY_HEADERS", "true");
      const request = new Request("https://example.test/api/auth/signin/email", {
        headers: { "cf-connecting-ip": edgeAddress },
      });

      expect(getClientIdentifier(request)).toBe("unknown-edge-client");
    },
  );

  it("uses Cloudflare's HTTPS scheme when forwarded protocol is HTTP", () => {
    vi.stubEnv("TRUST_PROXY_HEADERS", "true");
    const request = new Request("http://app.example.test/api/auth/csrf", {
      headers: {
        "cf-visitor": '{"scheme":"https"}',
        "x-forwarded-host": "app.example.test",
        "x-forwarded-proto": "http",
      },
    });

    expect(isCanonicalRequestOrigin(request, new URL("https://app.example.test"))).toBe(
      true,
    );
  });

  it("rejects an HTTP scheme reported by Cloudflare for an HTTPS origin", () => {
    vi.stubEnv("TRUST_PROXY_HEADERS", "true");
    const request = new Request("http://app.example.test/api/auth/csrf", {
      headers: {
        "cf-visitor": '{"scheme":"http"}',
        "x-forwarded-host": "app.example.test",
        "x-forwarded-proto": "https",
      },
    });

    expect(isCanonicalRequestOrigin(request, new URL("https://app.example.test"))).toBe(
      false,
    );
  });
});