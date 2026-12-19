"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { BrandLogo } from "@/components/brand-logo";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { getPathname, Link } from "@/i18n/navigation";
import type { Env } from "@/lib/env";
import { POLICY_PATHS } from "@/modules/signup/policy";
import { getBackend, type Backend } from "../amplify-client";
import { loginEmailSchema } from "../schema";

type Config = NonNullable<Env["AMPLIFY"]>;

export function AuthInitializer({ config }: { config: Config }) {
  useEffect(() => {
    // Cross-origin magic links return to the site root before the localized callback.
    void getBackend(config).catch(() => console.error("Amplify initialization failed"));
  }, [config]);
  return null;
}

async function complete(auth: Backend["auth"], destination: string, profile?: FormData) {
  const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
  if (!csrf.ok) return "failed";
  const { csrfToken } = await csrf.json();
  const response = await fetch("/api/auth/amplify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      profile
        ? {
            mode: "signup",
            csrfToken,
            name: profile.get("name"),
            policyAccepted: profile.has("policy"),
          }
        : { mode: "login", csrfToken },
    ),
  });
  if (response.status === 403) {
    await auth.signOut();
    return "denied";
  }
  if (!response.ok) return response.status === 429 ? "limited" : "failed";
  const { status } = await response.json();
  if (status === "profile" && !profile) return "profile";
  if (status === "authenticated") {
    // The Bereius session lives as long as this Amplify session, so keep it.
    location.assign(destination);
    return "checking";
  }
  if (status !== "pending" && status !== "expired") return "failed";
  // Pending accounts get no session, and an old Amplify session can't reopen one.
  if ((await auth.signOut()).error) return "failed";
  return status === "pending" ? "pending" : "email";
}

export function AmplifyAuth({
  config,
  locale,
  destination,
  brand,
}: {
  config: Config;
  locale: "en" | "es" | "ca";
  destination: string;
  brand: string;
}) {
  const t = useTranslations("AmplifyAuth");
  const login = useTranslations("Login");
  const signup = useTranslations("Signup");
  const [screen, setScreen] = useState<
    "checking" | "email" | "link" | "profile" | "pending" | "retry"
  >("checking");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    async function check() {
      const { auth } = await getBackend(config);
      const { data, error } = await auth.getSession();
      if (error || auth.getRedirectResult?.().error) throw new Error("Session unavailable");
      if (!active) return;
      if (!data.session) return setScreen("email");
      setEmail(data.session.user.email ?? "");
      const result = await complete(auth, destination);
      if (!active) return;
      if (result === "failed" || result === "limited" || result === "denied") {
        setError(t(result));
        setScreen("retry");
      } else setScreen(result);
    }
    void check().catch(() => {
      if (active) {
        setError(t("failed"));
        setScreen("retry");
      }
    });
    return () => {
      active = false;
    };
  }, [config, destination, attempt, t]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const { auth } = await getBackend(config);
      if (screen === "email") {
        const parsed = loginEmailSchema.safeParse(email);
        if (!parsed.success) return setError(login("validation.email.invalid"));
        const callback = new URL(getPathname({ locale, href: "/login" }), location.origin);
        callback.searchParams.set("callbackUrl", destination);
        const result = await auth.signIn.magicLink({
          email: parsed.data,
          callbackURL: callback.href,
        });
        if (result.error) return setError(t(result.error.status === 429 ? "limited" : "failed"));
        setScreen("link");
        return;
      }
      if (screen === "profile") {
        const result = await complete(auth, destination, form);
        if (result === "failed" || result === "limited" || result === "denied") setError(t(result));
        else setScreen(result);
      }
    } catch {
      setError(t("failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="template-surface flex flex-1 flex-col items-center justify-center bg-background px-6 py-12 text-foreground md:p-10">
      <form className="w-full max-w-sm" onSubmit={submit}>
        <FieldGroup>
          <div className="flex flex-col items-center gap-2 text-center">
            <Link href="/" className="rounded-xl focus-visible:outline-offset-4">
              <BrandLogo className="size-10" />
              <span className="sr-only">{brand}</span>
            </Link>
            <h1 className="mt-2 text-xl font-bold">{t("title")}</h1>
            <FieldDescription role="status" className="text-center wrap-anywhere">
              {screen === "checking"
                ? t("checking")
                : screen === "pending"
                  ? t("pending")
                  : screen === "link"
                    ? t("linkSent", { email })
                    : screen === "profile"
                      ? t("profileIntro")
                      : t("intro")}
            </FieldDescription>
          </div>
          {screen === "email" && (
            <Field>
              <FieldLabel htmlFor="email" className="sr-only">
                {t("email")}
              </FieldLabel>
              <Input
                id="email"
                name="email"
                type="email"
                className="h-11 md:text-base"
                placeholder={t("email")}
                autoComplete="email"
                required
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={busy}
              />
            </Field>
          )}
          {screen === "profile" && (
            <>
              <Field>
                <FieldLabel htmlFor="name">{signup("fields.name.label")}</FieldLabel>
                <Input name="name" id="name" autoComplete="name" required maxLength={80} />
                <FieldDescription>{signup("fields.name.description")}</FieldDescription>
              </Field>
              <Field orientation="horizontal">
                <Checkbox id="policy" name="policy" required />
                <FieldLabel htmlFor="policy">
                  {signup("fields.policy.labelPrefix")}{" "}
                  <Link href={POLICY_PATHS.terms} target="_blank">
                    {signup("fields.policy.terms")}
                  </Link>{" "}
                  {signup("fields.policy.and")}{" "}
                  <Link href={POLICY_PATHS.privacy} target="_blank">
                    {signup("fields.policy.privacy")}
                  </Link>
                </FieldLabel>
              </Field>
            </>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {(screen === "email" || screen === "profile") && (
            <Field>
              <Button type="submit" className="h-10 rounded-full" disabled={busy}>
                {busy ? t("working") : screen === "email" ? t("sendLink") : t("saveProfile")}
              </Button>
            </Field>
          )}
          {screen === "email" && (
            <FieldDescription className="text-center">{t("signupNotice")}</FieldDescription>
          )}
          {screen === "link" && (
            <Button type="button" variant="outline" onClick={() => setScreen("email")}>
              {t("changeEmail")}
            </Button>
          )}
          {screen === "retry" && (
            <Button
              type="button"
              onClick={() => {
                setError("");
                setScreen("checking");
                setAttempt((value) => value + 1);
              }}
            >
              {login("actions.backToLogin")}
            </Button>
          )}
          {(screen === "profile" || screen === "retry") && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={async () => {
                try {
                  const { auth } = await getBackend(config);
                  if ((await auth.signOut()).error) return setError(t("failed"));
                  setEmail("");
                  setError("");
                  setScreen("email");
                } catch {
                  setError(t("failed"));
                }
              }}
            >
              {t("switch")}
            </Button>
          )}
        </FieldGroup>
      </form>
    </main>
  );
}
