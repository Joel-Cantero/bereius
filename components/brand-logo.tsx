import Image from "next/image";
import { branding } from "@/branding";
import { cn } from "@/lib/utils";

export function BrandLogo({ className, loading }: { className: string; loading?: "eager" }) {
  return (
    <Image
      src={branding.logo}
      loading={loading}
      alt=""
      width={40}
      height={40}
      unoptimized
      className={cn("shrink-0 object-contain", className)}
    />
  );
}
