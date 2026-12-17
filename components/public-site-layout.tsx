import type { ReactNode } from "react";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import type { PolicyLocale } from "@/modules/signup/policy";

export function PublicSiteLayout({
  locale,
  projectName,
  supportEmail,
  amplify,
  children,
}: {
  locale: PolicyLocale;
  projectName: string;
  supportEmail: string;
  amplify: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <SiteHeader locale={locale} projectName={projectName} amplify={amplify} />
      <div
        id="main-content"
        tabIndex={-1}
        className="flex flex-1 flex-col bg-zinc-50 outline-none dark:bg-black"
      >
        {children}
      </div>
      <SiteFooter
        locale={locale}
        projectName={projectName}
        supportEmail={supportEmail}
      />
    </>
  );
}
