import { glob } from "node:fs/promises";
import path from "node:path";

export async function applicationFiles() {
  const files = glob([
    "{app,components,hooks,i18n,lib,messages,modules,server,types}/**/*.{ts,tsx}",
    "instrumentation.ts",
    "proxy.ts",
  ]);
  return Array.fromAsync(files, (file) => path.resolve(file));
}
