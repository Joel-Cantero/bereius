"use client";

import Image from "next/image";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import {
  iconFor,
  type ConsoleLink,
  type ConsoleSection,
  type ConsoleUser,
} from "@/modules/console/sections";
import { NavUser } from "@/modules/console/components/nav-user";
import { Link, usePathname } from "@/i18n/navigation";

export function AppSidebar({
  sections,
  user,
  userLinks,
  homeHref,
  brandName,
  labels,
}: {
  sections: ConsoleSection[];
  user: ConsoleUser;
  userLinks: ConsoleLink[];
  homeHref: string;
  brandName: string;
  labels: { toggle: string; menu: string; logout: string };
}) {
  const pathname = usePathname();

  return (
    <Sidebar
      collapsible="icon"
      className="h-svh"
    >
      <SidebarHeader>
        <div className="flex items-center gap-2">
          <Link
            href="/"
            aria-label={brandName}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Image
              src="/branding/logo-berea.svg"
              alt=""
              width={32}
              height={32}
              className="size-8 shrink-0"
              priority
            />
            <span className="truncate text-sm font-semibold tracking-tight group-data-[collapsible=icon]:hidden">
              {brandName}
            </span>
          </Link>
          <SidebarTrigger aria-label={labels.toggle} />
        </div>
      </SidebarHeader>
      <SidebarContent>
        {sections.map((section) => (
          <SidebarGroup
            key={section.key}
            role="group"
            aria-labelledby={`sidebar-${section.key}`}
          >
            <SidebarGroupLabel id={`sidebar-${section.key}`}>
              {section.label}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {section.links.map((link) => {
                  const Icon = iconFor(link.href);
                  const active =
                    link.href === "/"
                      ? pathname === "/"
                      : pathname === link.href || pathname.startsWith(`${link.href}/`);

                  return (
                    <SidebarMenuItem key={link.href}>
                      <SidebarMenuButton
                        isActive={active}
                        tooltip={link.label}
                        render={
                          <Link
                            href={link.href}
                            aria-current={active ? "page" : undefined}
                          />
                        }
                      >
                        <Icon aria-hidden="true" />
                        <span>{link.label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <NavUser
          user={user}
          links={userLinks}
          homeHref={homeHref}
          labels={{ menu: labels.menu, logout: labels.logout }}
        />
      </SidebarFooter>

      <SidebarRail aria-label={labels.toggle} title={labels.toggle} />
    </Sidebar>
  );
}
