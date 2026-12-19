import { getImageProps } from "next/image";
import { branding } from "@/branding";
import { cn } from "@/lib/utils";

export function BrandLogo({ className, loading }: { className: string; loading?: "eager" }) {
  // next/image emits style="color:transparent", which the production CSP blocks.
  const {
    props: { style: _style, alt, ...props },
  } = getImageProps({
    src: branding.logo,
    loading,
    alt: "",
    width: 40,
    height: 40,
    unoptimized: true,
    className: cn("shrink-0 object-contain", className),
  });

  // oxlint-disable-next-line next/no-img-element
  return <img alt={alt} {...props} />;
}
