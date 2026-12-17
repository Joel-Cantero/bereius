"use client";

import type { ReactNode } from "react";

import { AppSidebar } from "@/modules/console/components/app-sidebar";
import type {
  ConsoleLink,
  ConsoleSection,
  ConsoleUser,
} from "@/modules/console/sections";
import {
  SidebarInset,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";

export function ConsoleShell({
  sections,
  user,
  userLinks,
  homeHref,
  brandName,
  labels,
  children,
}: {
  sections: ConsoleSection[];
  user: ConsoleUser;
  userLinks: ConsoleLink[];
  homeHref: string;
  brandName: string;
  labels: { toggle: string; menu: string; logout: string; skipToContent: string };
  children: ReactNode;
}) {
  return (
    <TooltipProvider>
      <SidebarProvider className="min-h-screen flex-1">
        <a
          href="#main-content"
          className="sr-only fixed top-3 left-3 z-50 rounded-md bg-background px-3 py-2 text-sm font-medium text-foreground shadow-md focus:not-sr-only focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {labels.skipToContent}
        </a>
        <AppSidebar
          sections={sections}
          user={user}
          userLinks={userLinks}
          homeHref={homeHref}
          brandName={brandName}
          labels={labels}
        />
        <SidebarInset id="main-content" tabIndex={-1} className="min-w-0 bg-muted/20 outline-none">
          {children}
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
