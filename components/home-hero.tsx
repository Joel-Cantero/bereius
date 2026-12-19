import { LogIn } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { BrandLogo } from "@/components/brand-logo";
import { buttonVariants } from "@/components/ui/button";
import { Dither } from "@/components/ui/dither";
import { cn } from "@/lib/utils";

type HomeHeroProps = {
  productName: string;
  labels: { login: string };
};

export function HomeHero({ productName, labels }: HomeHeroProps) {
  return (
    <section className="relative isolate flex flex-1 flex-col items-center justify-center gap-6 overflow-hidden bg-background px-6 pt-24 pb-40 text-center select-none md:gap-8 md:pb-48">
      <Dither aria-hidden="true" pattern="horizon" colors="var(--primary)" className="-z-10" />
      <BrandLogo className="size-32 md:size-40" loading="eager" />
      <h1 className="text-4xl font-semibold tracking-tighter sm:text-5xl md:text-6xl">
        {productName}
      </h1>
      <Link href="/login" className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-6")}>
        <LogIn data-icon="inline-start" aria-hidden="true" />
        {labels.login}
      </Link>
    </section>
  );
}
