import "server-only";

import { randomUUID } from "node:crypto";
import { createServerAuth } from "@aws-amplifygen3/auth-js/server";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import type { Env } from "@/lib/env";
import { profileNameSchema } from "@/lib/validation/profile-name";
import { PRIVACY_NOTICE_VERSION, TERMS_VERSION } from "@/modules/signup/policy";
import { loginEmailSchema } from "./schema";

export const completionSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("login"), csrfToken: z.string().min(1) }),
  z.strictObject({
    mode: z.literal("signup"), csrfToken: z.string().min(1),
    name: profileNameSchema, policyAccepted: z.literal(true),
  }),
]);

export async function completeAmplifyAuth(
  config: NonNullable<Env["AMPLIFY"]>,
  cookies: Headers,
  input: z.infer<typeof completionSchema>,
) {
  const { data, error } = await createServerAuth({
    baseUrl: `${config.baseUrl.replace(/\/$/, "")}/auth`, publishableKey: config.publishableKey, cookies,
  }).getUser();
  if (error) throw new Error("Amplify identity check failed");
  const user = data.user;
  const email = loginEmailSchema.safeParse(user?.email);
  if (!user?.emailVerified || !user.id || !email.success) return { status: "denied" } as const;

  const identity = { provider: "amplify-gen3", providerAccountId: user.id };
  const account = await db.account.findUnique({
    where: { provider_providerAccountId: identity },
    select: { user: { select: { id: true, normalizedEmail: true, status: true } } },
  });
  if (!account) {
    // Never attach an unrecognised identity to an existing operator by email.
    const existing = await db.user.findUnique({
      where: { normalizedEmail: email.data }, select: { id: true },
    });
    if (existing) return { status: "denied" } as const;
    if (input.mode === "login") return { status: "profile" } as const;
    const now = new Date();
    await db.user.create({
      data: {
        email: email.data, normalizedEmail: email.data, name: input.name,
        emailVerified: now, status: "PENDING",
        accounts: { create: { ...identity, type: "email" } },
        policyAcceptance: { create: {
          acceptedAt: now, termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_NOTICE_VERSION,
        } },
      },
    });
    return { status: "pending" } as const;
  }
  if (account.user.normalizedEmail !== email.data) return { status: "denied" } as const;
  if (account.user.status !== "ACTIVE") return { status: "pending" } as const;
  const createSession = authOptions.adapter?.createSession;
  if (!createSession || !authOptions.session?.maxAge) throw new Error("Missing database session adapter");
  const session = await createSession({
    userId: account.user.id, sessionToken: randomUUID(),
    expires: new Date(Date.now() + authOptions.session.maxAge * 1000),
  });
  return { status: "authenticated", session } as const;
}
