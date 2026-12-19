import "server-only";

import { z } from "zod";
import {
  AMPLIFY_IDENTITY_PROVIDER,
  amplifySessionKey,
  type AmplifySession,
} from "@/lib/amplify-session";
import { authOptions, LOGIN_CHALLENGE_MAX_AGE_SECONDS } from "@/lib/auth";
import { db } from "@/lib/db";
import { findAmplifyBoundSession } from "@/lib/session";
import { profileNameSchema } from "@/lib/validation/profile-name";
import { PRIVACY_NOTICE_VERSION, TERMS_VERSION } from "@/modules/signup/policy";
import { loginEmailSchema } from "./schema";

export const completionSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("login"), csrfToken: z.string().min(1) }),
  z.strictObject({
    mode: z.literal("signup"),
    csrfToken: z.string().min(1),
    name: profileNameSchema,
    policyAccepted: z.literal(true),
  }),
]);

/**
 * Links a verified Amplify identity to its Bereius account and binds a local
 * session to that exact Amplify session. Only a just-created Amplify session may
 * open a local one, so a browser whose session was revoked cannot reopen it later.
 */
export async function completeAmplifyAuth(
  amplify: AmplifySession | null,
  input: z.infer<typeof completionSchema>,
  now = new Date(),
) {
  const email = loginEmailSchema.safeParse(amplify?.user.email);
  if (!amplify?.user.emailVerified || !email.success) return { status: "denied" } as const;
  if (amplify.expiresAt <= now) return { status: "expired" } as const;

  const identity = { provider: AMPLIFY_IDENTITY_PROVIDER, providerAccountId: amplify.user.id };
  const account = await db.account.findUnique({
    where: { provider_providerAccountId: identity },
    select: { user: { select: { id: true, normalizedEmail: true, status: true } } },
  });
  if (!account) {
    // Never attach an unrecognised identity to an existing operator by email.
    const existing = await db.user.findUnique({
      where: { normalizedEmail: email.data },
      select: { id: true },
    });
    if (existing) return { status: "denied" } as const;
    if (input.mode === "login") return { status: "profile" } as const;
    await db.user.create({
      data: {
        email: email.data,
        normalizedEmail: email.data,
        name: input.name,
        emailVerified: now,
        status: "PENDING",
        accounts: { create: { ...identity, type: "email" } },
        policyAcceptance: {
          create: {
            acceptedAt: now,
            termsVersion: TERMS_VERSION,
            privacyVersion: PRIVACY_NOTICE_VERSION,
          },
        },
      },
    });
    return { status: "pending" } as const;
  }
  if (account.user.normalizedEmail !== email.data) return { status: "denied" } as const;
  if (account.user.status !== "ACTIVE") return { status: "pending" } as const;

  const sessionToken = amplifySessionKey(amplify.id);
  const bound = await db.session.findUnique({
    where: { sessionToken },
    select: { userId: true, expires: true },
  });
  if (bound) {
    if (bound.userId !== account.user.id) return { status: "denied" } as const;
    if (bound.expires < amplify.expiresAt && !(await findAmplifyBoundSession(amplify, now))) {
      return { status: "expired" } as const;
    }
    return { status: "authenticated" } as const;
  }
  const age = now.getTime() - amplify.createdAt.getTime();
  if (age < -60_000 || age > LOGIN_CHALLENGE_MAX_AGE_SECONDS * 1000) {
    return { status: "expired" } as const;
  }
  const createSession = authOptions.adapter?.createSession;
  if (!createSession) throw new Error("Missing database session adapter");
  try {
    await createSession({
      userId: account.user.id,
      sessionToken,
      expires: amplify.expiresAt,
      authenticatedAt: amplify.createdAt,
    } as Parameters<typeof createSession>[0]);
  } catch (error) {
    // A concurrent completion of the same Amplify session already bound it.
    if ((error as { code?: unknown }).code !== "P2002") throw error;
  }
  return { status: "authenticated" } as const;
}

/** Ends the Bereius session bound to an Amplify session, if one is open. */
export async function endAmplifyBoundSession(amplify: AmplifySession) {
  await db.session.deleteMany({ where: { sessionToken: amplifySessionKey(amplify.id) } });
}
