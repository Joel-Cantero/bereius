import { setRequestLocale } from "next-intl/server";

import { PublicSiteLayout } from "@/components/public-site-layout";
import { SiteFooter } from "@/components/site-footer";
import { getEnv } from "@/lib/env";
import { ConsoleShell } from "@/modules/console/components/console-shell";
import { parseLoginLocale } from "@/modules/login/schema";
import { buildConsoleNavigation } from "@/modules/console/navigation";

/**
 * Wraps every signed-in route in the console. Anonymous visitors fall through
 * untouched, because the home page is public and the rest redirect themselves.
 */
export default async function ConsoleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const locale = parseLoginLocale((await params).locale);
  setRequestLocale(locale);
  const navigation = await buildConsoleNavigation(locale);
  const { BRAND, AMPLIFY } = getEnv();

  if (!navigation) {
    return (
      <PublicSiteLayout
        locale={locale}
        projectName={BRAND.productName}
        supportEmail={BRAND.supportEmail}
        amplify={Boolean(AMPLIFY)}
      >
        {children}
      </PublicSiteLayout>
    );
  }

  return (
    <ConsoleShell
      sections={navigation.sections}
      user={navigation.user}
      userLinks={navigation.userLinks}
      homeHref={navigation.homeHref}
      brandName={navigation.brandName}
      labels={navigation.labels}
    >
      {children}
      <SiteFooter
        locale={locale}
        projectName={BRAND.productName}
        supportEmail={BRAND.supportEmail}
      />
    </ConsoleShell>
  );
}
