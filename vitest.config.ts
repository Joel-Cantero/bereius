import { defineConfig } from "vitest/config";

const applicationDirectories = "{app,components,hooks,i18n,lib,messages,modules,server,types}";

// Vitest config for unit/component tests (constitution Principle XII).
// JSX is transformed by esbuild using tsconfig's "jsx": "react-jsx".
export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          fileParallelism: true,
          include: [
            "tests/unit/**/*.{test,spec}.{ts,tsx}",
            `${applicationDirectories}/**/*.{test,spec}.{ts,tsx}`,
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          fileParallelism: false,
          include: ["tests/integration/**/*.{test,spec}.{ts,tsx}"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      reporter: process.env.CI ? ["text"] : ["text", "html", "lcov"],
      include: [`${applicationDirectories}/**/*.{ts,tsx}`, "instrumentation.ts", "proxy.ts"],
      exclude: [
        "**/*.d.ts",
        "**/*.{test,spec}.{ts,tsx}",
        // Framework composition roots are exercised against the production
        // standalone artifact by Playwright; unit coverage tracks app logic.
        "app/\\[locale\\]/**",
        "i18n/navigation.ts",
        "i18n/request.ts",
        "lib/db.ts",
        // The decorative WebGL renderer and its fallback are exercised in Chromium.
        "components/ui/dither.tsx",
      ],
      thresholds: {
        statements: 80,
        branches: 75,
        functions: 80,
        lines: 80,
      },
    },
  },
  resolve: {
    alias: {
      "@": import.meta.dirname,
    },
  },
});
