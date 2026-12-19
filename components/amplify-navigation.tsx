"use client";

import { ArrowUpRight, Check, ChevronDown, Languages, Moon, Sun } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { BrandLogo } from "@/components/brand-logo";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  NavigationMenu,
  NavigationMenuItem,
  NavigationMenuList,
} from "@/components/ui/navigation-menu";
import { Link, usePathname } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import { cn } from "@/lib/utils";

const languageNames = { en: "English", es: "Español", ca: "Català" };

export function AmplifyNavigation({
  brand,
  authenticated,
}: {
  brand: string;
  authenticated: boolean;
}) {
  const t = useTranslations("AmplifyAuth");
  const locale = useLocale();
  const pathname = usePathname();
  const { resolvedTheme, setTheme } = useTheme();

  return (
    <NavigationMenu
      aria-label={t("mainNavigation")}
      className="mx-auto min-h-20 w-full max-w-6xl px-4 sm:px-8"
    >
      <NavigationMenuList className="min-w-0 justify-between gap-3">
        <NavigationMenuItem className="min-w-0">
          <Link
            href="/"
            className="flex items-center gap-2.5 rounded-lg font-semibold tracking-tight"
          >
            <BrandLogo className="size-9" />
            <span className="sr-only min-[400px]:not-sr-only min-[400px]:truncate">{brand}</span>
          </Link>
        </NavigationMenuItem>
        <NavigationMenuItem className="flex shrink-0 items-center gap-1 sm:gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" className="h-10 gap-1 px-2.5" />}
              aria-label={t("language")}
            >
              <Languages aria-hidden="true" />
              <span className="text-xs font-semibold uppercase">{locale}</span>
              <ChevronDown aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              <DropdownMenuGroup>
                {routing.locales.map((language) => (
                  <DropdownMenuItem
                    key={language}
                    className="justify-between"
                    render={
                      <Link
                        href={pathname}
                        locale={language}
                        lang={language}
                        hrefLang={language}
                        aria-current={language === locale ? "page" : undefined}
                      />
                    }
                  >
                    {languageNames[language]}
                    {language === locale && <Check aria-hidden="true" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            className="size-10"
            aria-label={t("toggleTheme")}
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
          >
            <Moon aria-hidden="true" className="dark:hidden" />
            <Sun aria-hidden="true" className="hidden dark:block" />
          </Button>
          <Link
            href={authenticated ? "/account" : "/login"}
            className={cn(buttonVariants(), "ml-1 h-10 rounded-full px-4 sm:px-5")}
          >
            {authenticated ? t("account") : t("signIn")}
            <ArrowUpRight aria-hidden="true" className="hidden sm:block" />
          </Link>
        </NavigationMenuItem>
      </NavigationMenuList>
    </NavigationMenu>
  );
}
