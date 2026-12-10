"use client";

import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { SectionCard } from "./SectionCard";

export type DashboardMetric = {
  label: string;
  href: string;
  value: number | null;
  chartTitle: string;
  chart: ReactNode;
};

export function DashboardOverview({ label, metrics }: { label: string; metrics: readonly [DashboardMetric, ...DashboardMetric[]] }) {
  const [active, setActive] = useState(0);
  const chartId = useId();
  const metric = metrics[active] ?? metrics[0];

  return (
    <section aria-label={label} className="grid min-w-0 gap-4">
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map((item, index) => (
          <li key={item.label} className="min-w-0">
            <Link
              href={item.href}
              className={cn("grid h-full min-h-11 min-w-0 grid-rows-[1fr_auto] gap-1 rounded-xl border border-border bg-card p-3 shadow-xs hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-4", active === index && "border-primary bg-selected text-selected-foreground")}
              onMouseEnter={() => setActive(index)}
              onFocus={() => setActive(index)}
            >
              <span className="flex min-w-0 justify-between gap-2 text-xs font-semibold sm:text-sm">
                <span className="min-w-0 break-words">{item.label}</span><ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
              </span>
              <span className="break-words text-right font-mono text-2xl font-semibold tabular-nums">{item.value?.toLocaleString("en-PH") ?? "—"}</span>
            </Link>
          </li>
        ))}
      </ul>
      <SectionCard title={metric.chartTitle}>
        <div role="group" aria-label="Choose overview chart" className="mb-4 flex flex-wrap gap-2">
          {metrics.map((item, index) => (
            <Button key={item.label} type="button" aria-pressed={active === index} aria-controls={chartId} variant="outline" className="min-h-11 min-w-11 aria-pressed:border-primary aria-pressed:bg-selected aria-pressed:text-selected-foreground" onClick={() => setActive(index)}>
              {item.label}
            </Button>
          ))}
        </div>
        <div id={chartId} className="min-w-0">
          <p role="status" className="sr-only">{metric.chartTitle}</p>
          {metric.chart}
        </div>
      </SectionCard>
    </section>
  );
}
