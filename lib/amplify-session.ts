import "server-only";

import {
  createServerAuth,
  getSessionCookie,
  type CookieSource,
} from "@aws-amplifygen3/auth-js/server";
import { z } from "zod";

import type { Env } from "@/lib/env";

export const AMPLIFY_IDENTITY_PROVIDER = "amplify-gen3";
const SESSION_KEY_PREFIX = "amplify:";

const getSessionResponseSchema = z.object({
  session: z.object({
    id: z.string().min(1).max(256),
    userId: z.string().min(1),
    createdAt: z.coerce.date(),
    expiresAt: z.coerce.date(),
  }),
  user: z.object({ id: z.string().min(1) }),
});

export interface AmplifySession {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  user: { id: string; email?: string; emailVerified?: boolean };
}

export class AmplifySessionUnavailableError extends Error {
  constructor() {
    super("Amplify identity check failed");
  }
}

/** The local session row bound to one verified Amplify session. */
export function amplifySessionKey(sessionId: string) {
  return `${SESSION_KEY_PREFIX}${sessionId}`;
}

/**
 * Verifies the request's Amplify session with the backend. The SDK reads
 * `GET /auth/get-session`; its body also carries the session id and creation
 * time that Bereius binds its own session controls to.
 */
export async function readAmplifySession(
  config: NonNullable<Env["AMPLIFY"]>,
  cookies: CookieSource,
  fetchImpl: typeof fetch = fetch,
): Promise<AmplifySession | null> {
  const baseUrl = `${config.baseUrl.replace(/\/$/u, "")}/auth`;
  if (!getSessionCookie(cookies, { baseUrl })) return null;

  let body: unknown = null;
  const { data, error } = await createServerAuth({
    baseUrl,
    publishableKey: config.publishableKey,
    cookies,
    fetch: async (input, init) => {
      const response = await fetchImpl(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (response.ok && new URL(url).pathname.endsWith("/get-session")) {
        body = await response
          .clone()
          .json()
          .catch(() => null);
      }
      return response;
    },
  }).getUser();
  if (error) throw new AmplifySessionUnavailableError();

  const parsed = getSessionResponseSchema.safeParse(body);
  const user = data.user;
  if (
    !user ||
    !parsed.success ||
    parsed.data.user.id !== user.id ||
    parsed.data.session.userId !== user.id ||
    parsed.data.session.expiresAt.getTime() <= Date.now()
  ) {
    return null;
  }

  return {
    id: parsed.data.session.id,
    createdAt: parsed.data.session.createdAt,
    expiresAt: parsed.data.session.expiresAt,
    user: { id: user.id, email: user.email, emailVerified: user.emailVerified },
  };
}
