"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { GalleryVerticalEndIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { getPathname, Link } from "@/i18n/navigation";
import type { Env } from "@/lib/env";
import { POLICY_PATHS } from "@/modules/signup/policy";
import { loginEmailSchema } from "../schema";

type Config = NonNullable<Env["AMPLIFY"]>;
type Backend = ReturnType<typeof import("@aws-amplifygen3/backend-client-js").createClient>;
let backend: Promise<Backend> | undefined;

function getBackend(config: Config) {
  return backend ??= import("@aws-amplifygen3/backend-client-js").then(({ createClient }) =>
    createClient(config.baseUrl, config.publishableKey, { auth: { sessionStore: "cookie" } }),
  );
}

export function AuthInitializer({ config }: { config: Config }) {
  useEffect(() => {
    // Cross-origin magic links return to the site root before the localized callback.
    void getBackend(config).catch(() => console.error("Amplify initialization failed"));
  }, [config]);
  return null;
}

export function AmplifyAuth({ config, locale, mode, destination, brand }: {
  config: Config; locale: "en" | "es" | "ca"; mode: "signup" | "login"; destination: string; brand: string;
}) {
  const t = useTranslations("AmplifyAuth");
  const login = useTranslations("Login");
  const signup = useTranslations("Signup");
  const [screen, setScreen] = useState<"checking" | "email" | "link" | "profile" | "pending">("checking");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const registering = mode === "signup";
  useEffect(() => {
    let active = true;
    async function check() {
      const { auth } = await getBackend(config);
      const { data, error } = await auth.getSession();
      if (error || auth.getRedirectResult?.().error) throw new Error("Session unavailable");
      if (!active) return;
      setEmail(data.session?.user.email ?? "");
      setScreen(data.session ? "profile" : "email");
    }
    void check().catch(() => {
      if (active) { setError(t("failed")); setScreen("email"); }
    });
    return () => { active = false; };
  }, [config, t]);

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
        const callback = new URL(getPathname({ locale, href: registering ? "/signup" : "/login" }), location.origin);
        if (!registering) callback.searchParams.set("callbackUrl", destination);
        const result = await auth.signIn.magicLink({ email: parsed.data, callbackURL: callback.href });
        if (result.error) return setError(t(result.error.status === 429 ? "limited" : "failed"));
        setScreen("link");
        return;
      }
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      if (!csrf.ok) return setError(t("failed"));
      const { csrfToken } = await csrf.json();
      const response = await fetch("/api/auth/amplify", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode, csrfToken, ...(registering
          ? { name: form.get("name"), policyAccepted: form.has("policy") } : {}) }),
      });
      if (!response.ok) {
        return setError(t(response.status === 403 ? "denied" : response.status === 429 ? "limited" : "failed"));
      }
      const { status } = await response.json();
      const signedOut = await auth.signOut();
      if (signedOut.error) return setError(t("failed"));
      if (status === "authenticated") location.assign(destination);
      else if (status === "pending") setScreen("pending");
      else setError(t("failed"));
    } catch {
      setError(t("failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-[70svh] items-center justify-center p-6">
      <form className="w-full max-w-sm" onSubmit={submit}>
        <FieldGroup>
          <div className="flex flex-col items-center gap-2 text-center">
            <Link href="/" className="flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
              <GalleryVerticalEndIcon aria-hidden /><span className="sr-only">{brand}</span>
            </Link>
            <h1 className="mt-2 text-xl font-bold">{registering ? signup("heading.title") : login("heading.title")}</h1>
            <FieldDescription role="status">
              {screen === "checking" ? t("checking") : screen === "pending" ? t("pending")
                : screen === "link" ? login("checkEmail.description", { email })
                : screen === "profile" ? email : t("intro")}
            </FieldDescription>
          </div>
          {screen === "email" && <Field>
            <FieldLabel htmlFor="email">{login("fields.email.label")}</FieldLabel>
            <Input id="email" type="email" autoComplete="email" required maxLength={254}
              value={email} onChange={(event) => setEmail(event.target.value)} disabled={busy} />
          </Field>}
          {screen === "profile" && registering && <>
            <Field>
              <FieldLabel htmlFor="name">{signup("fields.name.label")}</FieldLabel>
              <Input name="name" id="name" autoComplete="name" required maxLength={80} />
              <FieldDescription>{signup("fields.name.description")}</FieldDescription>
            </Field>
            <Field orientation="horizontal">
              <Checkbox id="policy" name="policy" required />
              <FieldLabel htmlFor="policy">
                {signup("fields.policy.labelPrefix")} <Link href={POLICY_PATHS.terms} target="_blank">{signup("fields.policy.terms")}</Link>
                {" "}{signup("fields.policy.and")} <Link href={POLICY_PATHS.privacy} target="_blank">{signup("fields.policy.privacy")}</Link>
              </FieldLabel>
            </Field>
          </>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
          {(screen === "email" || screen === "profile") && <Button type="submit" disabled={busy}>
            {busy ? t("working") : screen === "email" ? login("actions.submitIdle")
              : registering ? signup("actions.submitIdle") : login("code.actions.submitIdle")}
          </Button>}
          {screen === "link" && <Button type="button" variant="outline" onClick={() => setScreen("email")}>
            {login("actions.backToLogin")}
          </Button>}
          {screen === "profile" && <Button type="button" variant="outline" disabled={busy} onClick={async () => {
            const { auth } = await getBackend(config);
            if ((await auth.signOut()).error) return setError(t("failed"));
            setEmail(""); setError(""); setScreen("email");
          }}>{t("switch")}</Button>}
          <Link className="text-center text-sm underline" href={registering ? "/login" : "/signup"}>
            {registering ? signup("actions.login") : signup("heading.title")}
          </Link>
        </FieldGroup>
      </form>
    </main>
  );
}
