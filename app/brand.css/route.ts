import { connection } from "next/server";

import { getEnv } from "@/lib/env";

// Served from 'self' so the brand variables survive client-side navigations, where a
// fresh inline <style> would carry a nonce that no longer matches the document's CSP.
// `html:root` outranks the `:root`/`.dark` defaults regardless of stylesheet order.
export async function GET() {
  await connection();
  const { BRAND } = getEnv();
  const css = `html:root{--primary:${BRAND.primaryColor};--primary-foreground:${BRAND.actionForeground};--ring:${BRAND.primaryColor};--sidebar-primary:${BRAND.primaryColor};--sidebar-primary-foreground:${BRAND.actionForeground}}`;

  return new Response(css, {
    headers: {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}
