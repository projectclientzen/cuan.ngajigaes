"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { DateFilter } from "@/components/ui";
import { dataWindow } from "@/domain/metrics";
import { periodLabel, presets, qs, rangeError, readPeriod } from "./period";

/** Filter periode yang menulis from/to ke URL dan mereset halaman. */
export function PeriodFilter() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const value = readPeriod(sp);
  return (
    <DateFilter
      options={presets()}
      value={value}
      label={periodLabel(value.from, value.to)}
      custom={{ min: dataWindow().first, max: dataWindow().last, validate: rangeError }}
      onChange={(o) => {
        const next: Record<string, string> = {};
        sp.forEach((v, k) => {
          if (k !== "page") next[k] = v;
        });
        next.from = o.from;
        next.to = o.to;
        router.push(`${pathname}${qs(next)}`, { scroll: false });
      }}
    />
  );
}
