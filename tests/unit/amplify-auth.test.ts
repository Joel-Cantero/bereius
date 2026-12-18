// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  account: vi.fn(), user: vi.fn(), create: vi.fn(), session: vi.fn(), boundSession: vi.fn(),
  findBoundSession: vi.fn(), updateBoundSession: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({
  LOGIN_CHALLENGE_MAX_AGE_SECONDS: 300,
  authOptions: { adapter: { createSession: mocks.session } },
}));
vi.mock("@/lib/db", () => ({ db: {
  account: { findUnique: mocks.account }, user: { findUnique: mocks.user, create: mocks.create },
  session: {
    findUnique: mocks.boundSession,
    findFirst: mocks.findBoundSession,
    updateMany: mocks.updateBoundSession,
  },
} }));

import { completeAmplifyAuth, completionSchema } from "@/modules/login/amplify";

const now = new Date("2026-12-18T10:00:00Z");
const email = "person@example.test";
const amplify = {
  id: "amplify-session", createdAt: new Date(now.getTime() - 30_000),
  expiresAt: new Date(now.getTime() + 86_400_000),
  user: { id: "provider-id", email, emailVerified: true },
};
const login = { mode: "login", csrfToken: "synthetic" } as const;
const signup = { ...login, mode: "signup", name: "Example", policyAccepted: true } as const;
const activeAccount = { user: { id: "legacy", status: "ACTIVE", normalizedEmail: email } };

describe("Amplify identity boundary", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.boundSession.mockResolvedValue(null);
  });

  it("binds a fresh Amplify sign-in to a session for the linked user", async () => {
    mocks.account.mockResolvedValue(activeAccount);
    await expect(completeAmplifyAuth(amplify, login, now)).resolves.toEqual({ status: "authenticated" });
    expect(mocks.session).toHaveBeenCalledWith({
      userId: "legacy", sessionToken: "amplify:amplify-session",
      expires: amplify.expiresAt, authenticatedAt: amplify.createdAt,
    });
  });

  it("reuses the bound session but never reopens one for an old Amplify sign-in", async () => {
    mocks.account.mockResolvedValue(activeAccount);
    mocks.boundSession.mockResolvedValueOnce({ userId: "legacy", expires: amplify.expiresAt });
    await expect(completeAmplifyAuth(amplify, login, now)).resolves.toEqual({ status: "authenticated" });
    const stale = { ...amplify, createdAt: new Date(now.getTime() - 301_000) };
    await expect(completeAmplifyAuth(stale, login, now)).resolves.toEqual({ status: "expired" });
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("keeps a refreshed Amplify session signed in past the original expiry", async () => {
    const expires = new Date(now.getTime() - 1);
    mocks.account.mockResolvedValue(activeAccount);
    mocks.boundSession.mockResolvedValue({ userId: "legacy", expires });
    mocks.findBoundSession
      .mockResolvedValueOnce({ expires })
      .mockResolvedValueOnce({ expires: amplify.expiresAt });
    mocks.updateBoundSession.mockResolvedValue({ count: 1 });

    await expect(completeAmplifyAuth(amplify, login, now)).resolves.toEqual({ status: "authenticated" });
    expect(mocks.updateBoundSession).toHaveBeenCalledWith({
      where: expect.objectContaining({
        sessionToken: "amplify:amplify-session",
        expires: { lt: amplify.expiresAt },
      }),
      data: { expires: amplify.expiresAt },
    });
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("returns to sign-in if a refresh no longer has a local binding", async () => {
    const expires = new Date(now.getTime() - 1);
    mocks.account.mockResolvedValue(activeAccount);
    mocks.boundSession.mockResolvedValue({ userId: "legacy", expires });
    mocks.findBoundSession.mockResolvedValueOnce({ expires }).mockResolvedValueOnce(null);
    mocks.updateBoundSession.mockResolvedValue({ count: 0 });

    await expect(completeAmplifyAuth(amplify, login, now)).resolves.toEqual({ status: "expired" });
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("doesn't grant a session by email or overwrite an existing operator", async () => {
    mocks.user.mockResolvedValue({ id: "legacy" });
    await expect(completeAmplifyAuth(amplify, login, now)).resolves.toEqual({ status: "denied" });
    await expect(completeAmplifyAuth(amplify, signup, now)).resolves.toEqual({ status: "denied" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("requires consent and creates a pending account only for explicit signup", async () => {
    expect(completionSchema.safeParse({ ...signup, policyAccepted: false }).success).toBe(false);
    await expect(completeAmplifyAuth(amplify, login, now)).resolves.toEqual({ status: "profile" });
    expect(mocks.create).not.toHaveBeenCalled();
    await expect(completeAmplifyAuth(amplify, signup, now)).resolves.toEqual({ status: "pending" });
    expect(mocks.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      status: "PENDING", policyAcceptance: expect.any(Object),
      accounts: { create: expect.objectContaining({ providerAccountId: "provider-id" }) },
    }) });
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("rejects missing or unverified identities before lookup", async () => {
    await expect(completeAmplifyAuth(null, login, now)).resolves.toEqual({ status: "denied" });
    const unverified = { ...amplify, user: { ...amplify.user, emailVerified: false } };
    await expect(completeAmplifyAuth(unverified, login, now)).resolves.toEqual({ status: "denied" });
    expect(mocks.account).not.toHaveBeenCalled();
  });
});
