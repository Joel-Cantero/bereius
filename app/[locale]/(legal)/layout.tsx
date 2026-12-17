import { getEnv } from "@/lib/env";
import { PublicSiteLayout } from "@/components/public-site-layout";
import { parseLoginLocale } from "@/modules/login/schema";

export default async function LegalLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const locale = parseLoginLocale((await params).locale);
  const { BRAND, AMPLIFY } = getEnv();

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
