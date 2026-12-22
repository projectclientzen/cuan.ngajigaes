// Bagian Peta Produk yang sama untuk demo dan PostgreSQL: muatan permintaan, pemeriksaan hak dan penyusunan respons.
import { z } from "zod";
import { MESSAGE_TEMPLATES } from "@/domain/pipeline/messages";
import { numbersFor, type MetricInput } from "@/domain/product-map/metrics";
import { OFFER_KINDS, type MapVersion, type Rung, type Theme } from "@/domain/product-map/types";
import { ctxCan, type AuthContext } from "@/server/auth";
import type { MapListDto, RungDto, ThemeDto, VersionDto } from "@/types/product-map";
import { CrmError, isUuid } from "./common";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "tanggal berformat YYYY-MM-DD");
export const rangeSchema = z.object({ from: day.optional(), to: day.optional() });

export const themeSchema = z.object({ name: z.string().trim().min(3, "nama tema minimal 3 karakter").max(80), description: z.string().trim().max(500).default("") });

const rungSchema = z.object({
  key: z.string().max(40).optional(),
  source: z.string().refine(isUuid, "pilih produk asal"),
  target: z.string().refine(isUuid, "pilih produk tujuan"),
  kind: z.enum(OFFER_KINDS),
  delay_hours: z.number().int().min(0).max(24 * 365),
  valid_hours: z.number().int().min(1, "masa berlaku harus lebih dari 0").max(24 * 365),
  priority: z.number().int().min(1, "prioritas 1 = tertinggi").max(1000),
  template_key: z.string().max(60).nullable().default(null),
  active: z.boolean().default(true),
});

export const draftMapSchema = themeSchema.extend({
  /** 0 = belum ada draf (dibuat dari muatan ini). */
  revision: z.number().int().min(0),
  rungs: z.array(rungSchema).max(100),
});
export type DraftInput = z.output<typeof draftMapSchema>;

export const activateMapSchema = z.object({ revision: z.number().int().min(1), reason: z.string().trim().min(3, "isi alasan").max(300) });
export const archiveMapSchema = z.object({ reason: z.string().trim().min(3, "isi alasan").max(300) });
export const simulateMapSchema = z.object({ source: z.string().refine(isUuid, "pilih produk asal"), rungs: z.array(rungSchema).max(100) });

export const templateVersionOf = (key: string | null): number | null => (key ? (MESSAGE_TEMPLATES.find((t) => t.key === key)?.version ?? 1) : null);

/** Nama dan deskripsi tema aktif langsung tayang (tidak ikut versi), jadi hanya yang boleh mengaktifkan yang boleh menggantinya. */
export function assertCanRename(ctx: AuthContext, theme: { status: string; name: string; description: string }, input: { name: string; description: string }): void {
  if (theme.status === "active" && !ctxCan(ctx, "maps.activate") && (theme.name !== input.name || theme.description !== input.description)) {
    throw new CrmError(403, "FORBIDDEN", "Nama dan deskripsi tema aktif hanya bisa diubah pemilik.");
  }
}

export function rungsFromInput(input: DraftInput["rungs"], keyOf: (i: number) => string, createdOf: (key: string) => Date): Rung[] {
  return input.map((r, i) => {
    const key = r.key && isUuid(r.key) ? r.key.toLowerCase() : keyOf(i);
    return {
      id: key, key, source: r.source.toLowerCase(), target: r.target.toLowerCase(), kind: r.kind, delayHours: r.delay_hours, validHours: r.valid_hours, priority: r.priority,
      templateKey: r.template_key, templateVersion: templateVersionOf(r.template_key), active: r.active, createdAt: createdOf(key),
    };
  });
}

/** Periode WIB [from, to] inklusif; bawaan 30 hari sampai hari jam CRM. */
export function wibRange(q: { from?: string; to?: string }, now: Date): { from: Date; to: Date; fromDay: string; toDay: string } {
  const bad = () => new CrmError(422, "VALIDATION", "Rentang tanggal tidak valid.");
  if ([q.from, q.to].some((d) => d !== undefined && Number.isNaN(Date.parse(d)))) throw bad();
  const today = new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
  const toDay = q.to ?? today;
  const fromDay = q.from ?? new Date(Date.parse(`${toDay}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  const from = new Date(`${fromDay}T00:00:00+07:00`);
  const to = new Date(Date.parse(`${toDay}T00:00:00+07:00`) + 86_400_000);
  if (!(from < to)) throw bad();
  return { from, to, fromDay, toDay };
}

export interface ThemeData extends Theme {
  description: string;
  versions: (MapVersion & { revision: number; note: string | null })[];
}

export interface MapData {
  themes: ThemeData[];
  products: { id: string; name: string; active: boolean }[];
  metrics: MetricInput;
  range: { fromDay: string; toDay: string };
  demo: boolean;
}

/** Susun respons sesuai peran: tanpa maps.read hanya tema aktif dan angka (tanpa draf, pengaturan atau template). */
export function buildList(ctx: AuthContext, data: MapData): MapListDto {
  const detail = ctxCan(ctx, "maps.read");
  const name = new Map(data.products.map((p) => [p.id, p.name]));
  const rungDto = (r: Rung): RungDto => ({
    key: r.key, source: r.source, target: r.target, source_name: name.get(r.source) ?? "?", target_name: name.get(r.target) ?? "?", kind: r.kind,
    delay_hours: detail ? r.delayHours : null, valid_hours: detail ? r.validHours : null, priority: detail ? r.priority : null, template_key: detail ? r.templateKey : null,
    active: r.active, numbers: numbersFor([r], data.metrics),
  });
  const versionDto = (v: ThemeData["versions"][number] | undefined): VersionDto | null =>
    v ? { version: v.version, revision: v.revision, published_at: v.publishedAt?.toISOString() ?? null, note: detail ? v.note : null, rungs: [...v.rungs].sort((a, b) => a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime()).map(rungDto) } : null;
  const themes: ThemeDto[] = data.themes
    .filter((t) => (detail ? true : t.status === "active"))
    .map((t) => {
      const active = t.versions.find((v) => v.status === "active");
      const draft = detail ? t.versions.find((v) => v.status === "draft") : undefined;
      return {
        id: t.id, name: t.name, description: detail ? t.description : "", status: t.status, active: versionDto(active), draft: versionDto(draft),
        totals: numbersFor((active ?? draft)?.rungs.filter((r) => r.active) ?? [], data.metrics),
      };
    });
  return {
    themes,
    products: detail ? data.products : [],
    templates: detail ? MESSAGE_TEMPLATES.filter((t) => t.purpose === "upsell" || t.purpose === "cross_sell").map((t) => ({ key: t.key, title: t.title, purpose: t.purpose, body: t.body })) : [],
    range: { from: data.range.fromDay, to: data.range.toDay },
    can: { detail, edit: ctxCan(ctx, "maps.edit"), activate: ctxCan(ctx, "maps.activate") },
    demo: data.demo,
  };
}
