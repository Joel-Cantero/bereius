import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import {
  POLICY_PATHS,
  type PolicyLocale,
} from "@/modules/signup/policy";

interface SiteFooterProps {
  locale: PolicyLocale;
  projectName: string;
  supportEmail: string;
}

const footerDestinations = [
  {
    id: "terms",
    path: POLICY_PATHS.terms,
    labelKey: "terms.title",
    position: 1,
  },
  {
    id: "privacy",
    path: POLICY_PATHS.privacy,
    labelKey: "privacy.title",
    position: 2,
  },
] as const;

export async function SiteFooter({ locale, projectName, supportEmail }: SiteFooterProps) {
  const [footerTranslations, policyTranslations] = await Promise.all([
    getTranslations({ locale, namespace: "Footer" }),
    getTranslations({ locale, namespace: "Policies" }),
  ]);

  return (
    <footer className="shrink-0 border-t border-border bg-background">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-4 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-5 sm:px-8 sm:py-7">
        <div className="flex min-w-0 flex-col items-start gap-1">
          <span className="font-medium">{projectName}</span>
          <a
            className="min-h-6 max-w-full rounded-sm text-muted-foreground wrap-anywhere underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
            href={`mailto:${supportEmail}`}
          >
            {supportEmail}
          </a>
        </div>
        <nav aria-label={footerTranslations("navigationLabel")}>
          <ul className="flex flex-wrap gap-x-6 gap-y-3 sm:justify-end">
            {footerDestinations.map((destination) => (
              <li className="min-w-0" key={destination.id}>
                <Link
                  className="inline-flex min-h-6 max-w-full items-center rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
                  href={destination.path}
                >
                  {policyTranslations(destination.labelKey)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </footer>
  );
}