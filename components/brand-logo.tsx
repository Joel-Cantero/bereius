import Image from "next/image";
import { branding } from "@/branding";
import { cn } from "@/lib/utils";

export function BrandLogo({ className }: { className: string }) {
  return (
    <Image
      src={branding.logo}
      alt=""
      width={40}
      height={40}
      unoptimized
      className={cn("shrink-0 object-contain", className)}
    />
  );
}
