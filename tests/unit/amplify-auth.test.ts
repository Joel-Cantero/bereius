// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), account: vi.fn(), user: vi.fn(), create: vi.fn(), session: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@aws-amplifygen3/auth-js/server", () => ({ createServerAuth: () => ({ getUser: mocks.getUser }) }));
vi.mock("@/lib/auth", () => ({ authOptions: { adapter: { createSession: mocks.session }, session: { maxAge: 3600 } } }));
vi.mock("@/lib/db", () => ({ db: {
  account: { findUnique: mocks.account }, user: { findUnique: mocks.user, create: mocks.create },
} }));

import { completeAmplifyAuth, completionSchema } from "@/modules/login/amplify";

const config = { baseUrl: "https://backend.example.test", publishableKey: "synthetic" };
const login = { mode: "login", csrfToken: "synthetic" } as const;
const signup = { ...login, mode: "signup", name: "Example", policyAccepted: true } as const;
const email = "person@example.test";

describe("Amplify identity boundary", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: "provider-id", email, emailVerified: true } } });
  });

  it("uses the linked legacy ID for an active user", async () => {
    mocks.account.mockResolvedValue({ user: { id: "legacy", status: "ACTIVE", normalizedEmail: email } });
    await completeAmplifyAuth(config, new Headers(), login);
    expect(mocks.session).toHaveBeenCalledWith(expect.objectContaining({ userId: "legacy" }));
  });

  it("doesn't grant a session by email or overwrite an existing operator", async () => {
    mocks.user.mockResolvedValue({ id: "legacy" });
    await expect(completeAmplifyAuth(config, new Headers(), login)).resolves.toEqual({ status: "denied" });
    await expect(completeAmplifyAuth(config, new Headers(), signup)).resolves.toEqual({ status: "denied" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("requires consent and creates a pending account only for explicit signup", async () => {
    expect(completionSchema.safeParse({ ...signup, policyAccepted: false }).success).toBe(false);
    await expect(completeAmplifyAuth(config, new Headers(), login)).resolves.toEqual({ status: "profile" });
    expect(mocks.create).not.toHaveBeenCalled();
    await expect(completeAmplifyAuth(config, new Headers(), signup)).resolves.toEqual({ status: "pending" });
    expect(mocks.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      status: "PENDING", policyAcceptance: expect.any(Object),
      accounts: { create: expect.objectContaining({ providerAccountId: "provider-id" }) },
    }) });
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("rejects unverified identities before lookup", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "provider-id", email, emailVerified: false } } });
    await expect(completeAmplifyAuth(config, new Headers(), login)).resolves.toEqual({ status: "denied" });
    expect(mocks.account).not.toHaveBeenCalled();
  });
});
