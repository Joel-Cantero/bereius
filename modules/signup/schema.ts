import { z } from "zod";

export const signupLocaleSchema = z.enum(["en", "es", "ca"]);

export function parseSignupLocale(value: unknown) {
  return signupLocaleSchema.parse(value);
}
