// Fixture sintetis audit pixel untuk demo dan test: 100 order dalam 30 hari, sebagian belum lunas tapi ber-is_purchase_fb.
import type { PixelRow } from "@/domain/pixel-audit";

export function demoPixelRows(now: Date): PixelRow[] {
  const groups: [number, string, boolean][] = [[72, "paid", true], [10, "paid", false], [11, "unpaid", true], [7, "unpaid", false]];
  let i = 0;
  return groups.flatMap(([n, payment_status, is_purchase_fb]) =>
    Array.from({ length: n }, () => ({ payment_status, is_purchase_fb, draft_time: new Date(now.getTime() - (i++ % 29) * 86_400_000 - 3_600_000).toISOString(), gross_revenue: "135000.00" })),
  );
}
