import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readAmplifySession } from "@/lib/amplify-session";
import { validateAuthCsrfToken } from "@/lib/auth-csrf";
import { getEnv } from "@/lib/env";
import { getRequestLogger } from "@/lib/logger";
import { getClientIdentifier, resolveTrustedRequestOrigin } from "@/lib/request-context";
import { consumeSharedRateLimit } from "@/lib/shared-rate-limit";
import {
  completeAmplifyAuth,
  completionSchema,
  endAmplifyBoundSession,
} from "@/modules/login/amplify";

const signOutSchema = z.strictObject({ csrfToken: z.string().min(1) });

function guard(request: NextRequest, route: string) {
  const env = getEnv();
  const log = getRequestLogger(request, { route });
  function reject(status: number) {
    log.warn({ status }, "Amplify session request rejected");
    return NextResponse.json({ status: "unavailable" }, { status });
  }
  if (!env.AMPLIFY) return { reject, error: reject(404) } as const;
  const origin = resolveTrustedRequestOrigin(request);
  if (!origin || request.headers.get("origin") !== origin.origin)
    return { reject, error: reject(403) } as const;
  const csrfValid = (token: string) =>
    validateAuthCsrfToken({
      bodyToken: token,
      secret: env.AUTH_SECRET,
      cookieHeader: request.headers.get("cookie") ?? undefined,
    });
  return { env: { ...env, AMPLIFY: env.AMPLIFY }, log, reject, csrfValid } as const;
}

export async function POST(request: NextRequest) {
  const context = guard(request, "/api/auth/amplify");
  if (context.error) return context.error;
  const { env, log, reject, csrfValid } = context;
  const limit = await consumeSharedRateLimit({
    key: `auth:amplify:${getClientIdentifier(request)}`,
    limit: 10,
    windowMs: 300_000,
  });
  if (!limit.allowed) return reject(429);
  const input = completionSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return reject(400);
  if (!csrfValid(input.data.csrfToken)) return reject(403);
  try {
    const amplify = await readAmplifySession(env.AMPLIFY, request.headers);
    const result = await completeAmplifyAuth(amplify, input.data);
    if (result.status === "denied") return reject(403);
    log.info({ outcome: result.status }, "Amplify authentication completed");
    return NextResponse.json({ status: result.status });
  } catch {
    return reject(503);
  }
}

/** Ends the local session bound to this browser's Amplify session. */
export async function DELETE(request: NextRequest) {
  const context = guard(request, "/api/auth/amplify");
  if (context.error) return context.error;
  const { env, log, reject, csrfValid } = context;
  const input = signOutSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return reject(400);
  if (!csrfValid(input.data.csrfToken)) return reject(403);
  try {
    const amplify = await readAmplifySession(env.AMPLIFY, request.headers);
    if (amplify) await endAmplifyBoundSession(amplify);
    log.info({ outcome: "signed_out" }, "Amplify session ended");
    return new NextResponse(null, { status: 204 });
  } catch {
    return reject(503);
  }
}
