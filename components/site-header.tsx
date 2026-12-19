import { GalleryVerticalEndIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { AppNavigation } from "@/components/app-navigation";
import { AmplifyNavigation } from "@/components/amplify-navigation";
import { Link } from "@/i18n/navigation";
import { getCurrentSession } from "@/lib/session";
import { parseLoginLocale } from "@/modules/login/schema";

interface SiteHeaderProps {
  locale: string;
  projectName: string;
  amplify?: boolean;
}

export async function SiteHeader({ locale: localeInput, projectName, amplify }: SiteHeaderProps) {
  const locale = parseLoginLocale(localeInput);
  const [t, session] = await Promise.all([
    getTranslations({ locale, namespace: "HomePage.navigation" }),
    getCurrentSession(),
  ]);

  return (
    <header
      className="border-b border-border bg-background text-foreground"
      data-template={amplify || undefined}
    >
      <a
        href="#main-content"
        className="sr-only fixed top-3 left-3 z-50 rounded-md bg-background px-3 py-2 text-sm font-medium text-foreground shadow-md focus:not-sr-only focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {t("skipToContent")}
      </a>
      {amplify ? (
        <AmplifyNavigation brand={projectName} authenticated={Boolean(session?.user)} />
      ) : (
        <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-2 px-4 sm:min-h-20 sm:px-8">
          <Link
            href="/"
            className="flex min-w-0 items-center gap-2.5 rounded-lg text-base font-semibold tracking-tight text-foreground outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span
              aria-hidden="true"
              className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground"
            >
              <GalleryVerticalEndIcon className="size-5" />
            </span>
            <span className="sr-only min-[400px]:not-sr-only min-[400px]:truncate">
              {projectName}
            </span>
          </Link>
          <AppNavigation
            authenticated={Boolean(session?.user)}
            locale={locale}
            labels={{
              ariaLabel: t("ariaLabel"),
              login: t("login"),
              signup: t("signup"),
              toggleTheme: t("toggleTheme"),
              language: t("language"),
            }}
          />
        </div>
      )}
    </header>
  );
}
