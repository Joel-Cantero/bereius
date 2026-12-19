import { expect, test } from "@playwright/test";

test("serves localized pages with strict CSP and request correlation", async ({
  page,
}) => {
  const cspViolations: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("Content Security Policy")) {
      cspViolations.push(message.text());
    }
  });

  const response = await page.goto("/");
  expect(response).not.toBeNull();
  expect(response!.status()).toBe(200);
  expect(response!.headers()["x-request-id"]).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );

  const policy = response!.headers()["content-security-policy"];
  expect(policy).toContain("'strict-dynamic'");
  expect(policy).toMatch(/script-src[^;]*'nonce-[^']+'/);
  expect(policy).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  const policyNonce = policy.match(/script-src[^;]*'nonce-([^']+)'/)?.[1];
  const scriptNonces = await page.locator("script[nonce]").evaluateAll((scripts) =>
    scripts.map((script) => (script as HTMLScriptElement).nonce),
  );
  expect(scriptNonces.length).toBeGreaterThan(0);
  expect(new Set(scriptNonces)).toEqual(new Set([policyNonce]));
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  await page.goto("/es");
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  const brandBox = await page
    .getByRole("banner")
    .getByRole("link", { name: process.env.PROJECT_NAME ?? "playwright", exact: true })
    .boundingBox();
  const navigationBox = await page
    .getByRole("navigation", { name: "Navegación de cuenta" })
    .boundingBox();
  expect(brandBox).not.toBeNull();
  expect(navigationBox).not.toBeNull();
  expect(Math.abs(brandBox!.y + brandBox!.height / 2 - (navigationBox!.y + navigationBox!.height / 2))).toBeLessThan(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
  expect(cspViolations).toEqual([]);
});

test("renders the home background with WebGL", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const background = page.locator('[data-slot="dither"]');
  await expect(background).toHaveAttribute("data-state", "ready");
  await expect(background.locator("canvas")).toBeVisible();
});

test("keeps the home usable without WebGL", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
      apply(target, canvas, args) {
        return args[0] === "webgl2" ? null : Reflect.apply(target, canvas, args);
      },
    });
  });
  await page.goto("/");
  const background = page.locator('[data-slot="dither"]');
  await expect(background).toHaveAttribute("data-state", "fallback");
  await expect(background).toHaveCSS("background-image", /radial-gradient/);
  await page.getByRole("main").getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test("reports database readiness", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    status: "ok",
    database: "ok",
  });
  expect(response.headers()["x-request-id"]).toBeTruthy();
});