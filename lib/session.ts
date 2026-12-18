import "server-only";

import { getServerSession, type Session } from "next-auth";
import { cookies } from "next/headers";
import { cache } from "react";

import type { AmplifySession } from "@/lib/amplify-session";
import { getEnv } from "@/lib/env";
import { readAccountSessionToken } from "@/modules/account/session";

type CookieInput = Request | Headers | string | null | undefined;

function cookieHeaderOf(source: CookieInput) {
  if (source instanceof Request) return source.headers.get("cookie");
  if (source instanceof Headers) return source.get("cookie");
  return source ?? null;
}

export async function findAmplifyBoundSession(amplify: AmplifySession, now = new Date()) {
  if (!amplify.user.emailVerified || amplify.expiresAt <= now) return null;
  const [{ db }, { AMPLIFY_IDENTITY_PROVIDER, amplifySessionKey }] = await Promise.all([
    import("@/lib/db"),
    import("@/lib/amplify-session"),
  ]);
  const where = {
    sessionToken: amplifySessionKey(amplify.id),
    user: {
      status: "ACTIVE" as const,
      accounts: {
        some: { provider: AMPLIFY_IDENTITY_PROVIDER, providerAccountId: amplify.user.id },
      },
    },
  };
  const select = {
    sessionToken: true,
    expires: true,
    user: { select: { id: true, email: true, name: true, image: true } },
  } as const;
  const bound = await db.session.findFirst({ where, select });
  if (!bound || bound.expires >= amplify.expiresAt) return bound;

  // Only extend the existing binding; never recreate a concurrently revoked row.
  await db.session.updateMany({
    where: { ...where, expires: { lt: amplify.expiresAt } },
    data: { expires: amplify.expiresAt },
  });
  return db.session.findFirst({ where, select });
}

async function resolveAmplifyBoundSession(source: CookieInput) {
  const { AMPLIFY } = getEnv();
  if (!AMPLIFY) return null;
  const cookieHeader = cookieHeaderOf(source);
  if (!cookieHeader) return null;
  const { readAmplifySession } = await import("@/lib/amplify-session");
  const amplify = await readAmplifySession(AMPLIFY, cookieHeader);
  if (!amplify) return null;
  const bound = await findAmplifyBoundSession(amplify);
  return bound && { ...bound, expires: amplify.expiresAt };
}

/**
 * The account session token for a request: the NextAuth cookie for self-hosted
 * installs, or the session bound to the verified Amplify session when hosted.
 */
export async function readRequestSessionToken(source: CookieInput) {
  if (!getEnv().AMPLIFY) return readAccountSessionToken(cookieHeaderOf(source));
  return (await resolveAmplifyBoundSession(source))?.sessionToken ?? null;
}

/** The current request's session in the shape NextAuth exposes to server code. */
export const getCurrentSession = cache(async (): Promise<Session | null> => {
  if (!getEnv().AMPLIFY) {
    const { authOptions } = await import("@/lib/auth");
    return getServerSession(authOptions);
  }
  const bound = await resolveAmplifyBoundSession((await cookies()).toString());
  if (!bound) return null;
  return {
    user: {
      id: bound.user.id,
      email: bound.user.email,
      name: bound.user.name,
      image: bound.user.image,
    },
    expires: bound.expires.toISOString(),
  } as Session;
});

/** The current request's account session token, for server components. */
export const readCurrentSessionToken = cache(async () =>
  readRequestSessionToken((await cookies()).toString()),
);
