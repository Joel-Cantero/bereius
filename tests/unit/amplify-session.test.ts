// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { readAmplifySession } from "@/lib/amplify-session";

const config = { baseUrl: "https://backend.example.test", publishableKey: "synthetic" };
const cookie = "__Host-amplifygen3.session_token=opaque";
const user = { id: "user-1", email: "person@example.test", emailVerified: true };
const session = {
  id: "session-1", userId: "user-1", token: "secret",
  createdAt: "2026-12-18T10:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z",
};

function backend(body: unknown) {
  return vi.fn(async () => Response.json(body));
}

describe("Amplify session reader", () => {
  it("skips the backend when the browser presents no session", async () => {
    const fetchImpl = backend({ session, user });
    await expect(readAmplifySession(config, "other=value", fetchImpl)).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns the verified session the backend reports", async () => {
    const result = await readAmplifySession(config, cookie, backend({ session, user }));
    expect(result).toEqual({
      id: "session-1",
      createdAt: new Date(session.createdAt),
      expiresAt: new Date(session.expiresAt),
      user,
    });
  });

  it("rejects a session that belongs to another user or has expired", async () => {
    await expect(readAmplifySession(config, cookie, backend({ session: { ...session, userId: "user-2" }, user })))
      .resolves.toBeNull();
    await expect(readAmplifySession(config, cookie,
      backend({ session: { ...session, expiresAt: "2000-01-01T00:00:00.000Z" }, user }))).resolves.toBeNull();
    await expect(readAmplifySession(config, cookie, backend(null))).resolves.toBeNull();
  });
});
