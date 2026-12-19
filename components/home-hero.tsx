import { LogIn } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { BrandLogo } from "@/components/brand-logo";
import { Dither } from "@/components/ui/dither";

type HomeHeroProps = {
  labels: { title: string; login: string };
};

export function HomeHero({ labels }: HomeHeroProps) {
  return (
    <section className="relative isolate flex flex-1 flex-col items-center justify-center gap-6 overflow-hidden bg-background px-6 pt-24 pb-40 text-center select-none md:gap-8 md:pb-48">
      <Dither aria-hidden="true" pattern="horizon" colors="var(--primary)" className="-z-10" />
      <BrandLogo className="size-32 md:size-40" loading="eager" />
      <h1 className="text-4xl font-semibold tracking-tighter sm:text-5xl md:text-6xl">
        {labels.title}
      </h1>
      {/* Mirrors the header's navigation login link. */}
      <Link
        href="/login"
        className="inline-flex items-center gap-2 rounded-lg p-2 text-sm transition-[background-color,color,box-shadow,opacity,transform] outline-none hover:bg-muted focus:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-1"
      >
        <LogIn className="size-4" aria-hidden="true" />
        {labels.login}
      </Link>
    </section>
  );
}
