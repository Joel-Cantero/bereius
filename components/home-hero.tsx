import { ArrowUpRight, LogIn } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Dither } from "@/components/ui/dither";
import { cn } from "@/lib/utils";

type HomeHeroProps = {
  labels: {
    badge: string;
    title: string;
    tagline: string;
    login: string;
    website: string;
  };
};

export function HomeHero({ labels }: HomeHeroProps) {
  return (
    <section className="relative isolate flex flex-1 flex-col items-center justify-center gap-6 overflow-hidden bg-background px-6 pt-24 pb-40 text-center select-none md:gap-8 md:pb-48">
      <Dither
        aria-hidden="true"
        pattern="horizon"
        colors="var(--primary)"
        className="-z-10"
      />
      <Badge variant="outline" className="bg-background/80 backdrop-blur">
        {labels.badge}
      </Badge>
      <h1 className="max-w-2xl text-4xl font-semibold tracking-tighter text-balance sm:text-5xl md:text-6xl">
        {labels.title}
      </h1>
      <p className="max-w-lg text-base text-balance text-muted-foreground md:text-lg">
        {labels.tagline}
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <Link href="/login" className={cn(buttonVariants({ size: "lg" }), "h-11 rounded-full px-6")}>
          <LogIn data-icon="inline-start" aria-hidden="true" />
          {labels.login}
        </Link>
        <a
          href="https://berea.cat"
          target="_blank"
          rel="noopener noreferrer"
          className={cn(
            buttonVariants({ size: "lg", variant: "outline" }),
            "h-11 rounded-full bg-background/80 px-6 backdrop-blur",
          )}
        >
          {labels.website}
          <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}
