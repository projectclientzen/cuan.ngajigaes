// Bentuk respons Peta Produk (sama untuk demo dan PostgreSQL). Tanpa PII.
import type { Numbers } from "@/domain/product-map/metrics";
import type { OfferKind, ThemeStatus } from "@/domain/product-map/types";

export interface RungDto {
  key: string;
  source: string;
  target: string;
  source_name: string;
  target_name: string;
  kind: OfferKind;
  /** null untuk peran pengamat (hanya angka agregat). */
  delay_hours: number | null;
  valid_hours: number | null;
  priority: number | null;
  template_key: string | null;
  active: boolean;
  numbers: Numbers;
}

export interface VersionDto {
  version: number;
  revision: number;
  published_at: string | null;
  note: string | null;
  rungs: RungDto[];
}

export interface ThemeDto {
  id: string;
  name: string;
  description: string;
  status: ThemeStatus;
  active: VersionDto | null;
  draft: VersionDto | null;
  totals: Numbers;
}

export interface MapListDto {
  themes: ThemeDto[];
  products: { id: string; name: string; active: boolean }[];
  templates: { key: string; title: string; purpose: string; body: string }[];
  range: { from: string; to: string };
  can: { detail: boolean; edit: boolean; activate: boolean };
  demo: boolean;
}

export interface MapIssueDto {
  code: string;
  message: string;
  rungKey: string | null;
}
