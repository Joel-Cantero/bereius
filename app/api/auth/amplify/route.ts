import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { validateAuthCsrfToken } from "@/lib/auth-csrf";
import { getEnv } from "@/lib/env";
import { getRequestLogger } from "@/lib/logger";
import { getClientIdentifier, isCanonicalRequestOrigin } from "@/lib/request-context";
import { consumeSharedRateLimit } from "@/lib/shared-rate-limit";
import { completeAmplifyAuth, completionSchema } from "@/modules/login/amplify";

export async function POST(request: NextRequest) {
  const env = getEnv();
  const origin = new URL(env.NEXTAUTH_URL);
  const log = getRequestLogger(request, { route: "/api/auth/amplify" });
  function reject(status: number) {
    log.warn({ status }, "Amplify authentication not completed");
    return NextResponse.json({ status: "unavailable" }, { status });
  }
  if (!env.AMPLIFY) return reject(404);
  if (!isCanonicalRequestOrigin(request, origin) || request.headers.get("origin") !== origin.origin) return reject(403);
  const limit = await consumeSharedRateLimit({
    key: `auth:amplify:${getClientIdentifier(request)}`, limit: 10, windowMs: 300_000,
  });
  if (!limit.allowed) return reject(429);
  const input = completionSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return reject(400);
  if (!validateAuthCsrfToken({
    bodyToken: input.data.csrfToken, secret: env.AUTH_SECRET,
    cookieHeader: request.headers.get("cookie") ?? undefined,
  })) return reject(403);
  if (await getServerSession(authOptions)) return reject(409);
  try {
    const result = await completeAmplifyAuth(env.AMPLIFY, request.headers, input.data);
    if (result.status === "denied") return reject(403);
    const response = NextResponse.json({ status: result.status });
    if (result.status === "authenticated") {
      const secure = origin.protocol === "https:";
      response.cookies.set(secure ? "__Secure-next-auth.session-token" : "next-auth.session-token",
        result.session.sessionToken, {
          httpOnly: true, secure, sameSite: "lax", path: "/", expires: result.session.expires,
        });
    }
    log.info({ outcome: result.status }, "Amplify authentication completed");
    return response;
  } catch {
    return reject(503);
  }
}
