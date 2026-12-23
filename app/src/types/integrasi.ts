// Bentuk GET /api/v1/integrations/connections. Hanya nama referensi rahasia dan ada/tidaknya, tidak pernah nilainya.
export interface HitunganTarik {
  baru: number;
  berubah: number;
  sama: number;
  selisih: number;
  gagal: number;
}

export interface IntegrasiStatus {
  /** false di demo (tanpa basis data): form tidak bisa dipakai. */
  available: boolean;
  mode: "demo" | "test" | "live";
  connectors_enabled: boolean;
  meta_sync_enabled: boolean;
  meta_token_present: boolean;
  meta_graph_version_present: boolean;
  scalev: null | {
    store_id_scalev: string;
    webhook_secret_ref: string | null;
    webhook_secret_present: boolean;
    api_key_ref: string;
    api_key_present: boolean;
    enabled: boolean;
    status: string;
    last_success_at: string | null;
  };
  meta_accounts: {
    account_id: string;
    name: string;
    enabled: boolean;
    status: string;
    access_error: string | null;
    /** Terdaftar di META_AD_ACCOUNT_IDS pada server. */
    allowlisted: boolean;
    last_complete_at: string | null;
  }[];
  sync: {
    busy: boolean;
    runs: { kind: string; status: string; started_at: string; finished_at: string | null; result: HitunganTarik | null }[];
  };
}
