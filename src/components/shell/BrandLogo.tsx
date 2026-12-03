import * as React from "react";
import { cn } from "cn";

type BrandLogoProps = React.SVGProps<SVGSVGElement> & {
  variant?: "default" | "on-dark";
};

export function BrandLogo({ className, variant = "default", ...props }: BrandLogoProps) {
  const isOnDark = variant === "on-dark";
  const tileFill = isOnDark ? "#2563EB" : "#203F91";
  const markFill = "#FFFFFF";
  const dotFill = "#F59E0B";

  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      role="img"
      aria-label="TechTracker"
      className={cn("size-9 shrink-0", className)}
      {...props}
    >
      <rect width="32" height="32" rx="8" fill={tileFill} />
      {isOnDark && (
        <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" stroke="#60A5FA" strokeOpacity="0.45" />
      )}
      <rect x="6" y="8" width="20" height="3.5" rx="1.5" fill={markFill} />
      <rect x="10.5" y="11" width="3.5" height="13" rx="1.5" fill={markFill} />
      <rect x="18" y="11" width="3.5" height="8" rx="1.5" fill={markFill} />
      <circle cx="19.75" cy="22.25" r="1.85" fill={dotFill} />
    </svg>
  );
}
