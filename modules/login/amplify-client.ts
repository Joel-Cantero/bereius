"use client";

import type { Env } from "@/lib/env";

type Config = NonNullable<Env["AMPLIFY"]>;
export type Backend = ReturnType<typeof import("@aws-amplifygen3/backend-client-js").createClient>;
let backend: Promise<Backend> | undefined;

export function getBackend(config: Config) {
  return (backend ??= import("@aws-amplifygen3/backend-client-js").then(({ createClient }) =>
    createClient(config.baseUrl, config.publishableKey, { auth: { sessionStore: "cookie" } }),
  ));
}

async function endBoundSession() {
  const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
  if (!csrf.ok) return;
  const { csrfToken } = await csrf.json();
  await fetch("/api/auth/amplify", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ csrfToken }),
  });
}

/**
 * Ends the current session. Hosted installs close the Bereius session bound to
 * the Amplify session and then the Amplify session itself; self-hosted installs
 * sign out of NextAuth.
 */
export async function endSession(callbackUrl: string) {
  if (!backend) {
    const { signOut } = await import("next-auth/react");
    await signOut({ callbackUrl });
    return;
  }
  try {
    await endBoundSession();
  } catch {
    // Without the Amplify session the bound session can no longer be presented.
  }
  await (await backend).auth.signOut().catch(() => undefined);
  location.assign(callbackUrl);
}
