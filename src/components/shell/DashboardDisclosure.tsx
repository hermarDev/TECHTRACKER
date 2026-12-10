"use client";

import { useState, useSyncExternalStore } from "react";
import { SectionCard, type SectionCardProps } from "./SectionCard";

const desktopQuery = "(min-width: 64rem)";

function subscribe(callback: () => void) {
  const media = window.matchMedia(desktopQuery);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

export function DashboardDisclosure(props: Omit<SectionCardProps, "disclosure">) {
  const desktop = useSyncExternalStore(subscribe, () => window.matchMedia(desktopQuery).matches, () => false);
  const [preference, setPreference] = useState<boolean | null>(null);
  const open = preference ?? desktop;

  return <SectionCard {...props} disclosure={{ open, onToggle: () => setPreference(!open) }} />;
}
