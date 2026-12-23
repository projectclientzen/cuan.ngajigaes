// Menjalankan deploy/scripts/backup-offsite.sh asli dengan pg_dump/age dan rclone tiruan.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = resolve(__dirname, "../../../deploy/scripts");
let dir: string;

const tulis = (p: string, isi: string) => {
  writeFileSync(p, `#!/usr/bin/env bash\nset -e\n${isi}\n`);
  chmodSync(p, 0o755);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ng-backup-"));
  for (const d of ["app/scripts", "bin", "backup", "tujuan"]) mkdirSync(join(dir, d), { recursive: true });
  // Pengganti ops-backup.sh: tiga berkas, baris terakhir = nama dasar.
  tulis(join(dir, "app/scripts/ops-backup.sh"), 'b="$1/db-20261223T000000Z"; echo isi > "$b.dump.age"; (cd "$1" && sha256sum db-*.dump.age > "$(basename "$b").sha256"); echo {} > "$b.snapshot.json"; echo ok; echo "$b"');
  tulis(
    join(dir, "bin/rclone"),
    `echo "$*" >> "${dir}/rclone.log"; case "$1" in copy) cp "$2"/* "${dir}/tujuan/";; cat) cat "${dir}/tujuan/\${2##*/}";; lsf) ls "${dir}/tujuan";; esac`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const jalankan = (remote?: string) =>
  spawnSync("bash", [join(SCRIPTS, "backup-offsite.sh")], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: `${join(dir, "bin")}:${process.env.PATH}`, DATABASE_URL: "postgres://x/db", APP_DIR: join(dir, "app"), BACKUP_DIR: join(dir, "backup"), ...(remote === undefined ? {} : { OFFSITE_REMOTE: remote }) },
  });
const terverifikasi = () => readdirSync(join(dir, "backup")).filter((f) => f.endsWith(".dump.age"));
const panggilanRclone = () => {
  try {
    return readFileSync(join(dir, "rclone.log"), "utf8");
  } catch {
    return "";
  }
};

describe("backup-offsite.sh", () => {
  it("tanpa OFFSITE_REMOTE: backup terverifikasi di lokal, peringatan, tanpa rclone, retensi jalan", () => {
    writeFileSync(join(dir, "backup/db-20200101T000000Z.dump.age"), "lama");
    writeFileSync(join(dir, "backup/db-20200101T120000Z.dump.age"), "lama");
    for (const remote of [undefined, ""]) {
      const r = jalankan(remote);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/PERINGATAN: OFFSITE_REMOTE kosong/);
    }
    // Hari yang sama: hanya yang terbaru disimpan.
    expect(terverifikasi().sort()).toEqual(["db-20200101T120000Z.dump.age", "db-20261223T000000Z.dump.age"]);
    expect(panggilanRclone()).toBe("");
  });

  it("menolak root bucket dan awalan di luar cuan-dashboard/ tanpa menyentuh apa pun", () => {
    for (const remote of ["offsite:bucket", "offsite:bucket/", "offsite:bucket/produksi", "offsite:bucket/cuan-dashboard", "offsite:bucket/lain/cuan-dashboard/produksi", "offsite:bucket/cuan-dashboard/../lain", "offsite:bucket/cuan-dashboard/", "bucket/cuan-dashboard/produksi", ":s3:bucket/cuan-dashboard/produksi", "offsite:"]) {
      const r = jalankan(remote);
      expect(r.status, remote).not.toBe(0);
      expect(r.stderr, remote).toMatch(/OFFSITE_REMOTE ditolak/);
    }
    expect(terverifikasi()).toEqual([]);
    expect(panggilanRclone()).toBe("");
  });

  it("path lokal absolut diterima sebagai tujuan", () => {
    const r = jalankan(join(dir, "salinan"));
    expect(r.status, r.stderr).toBe(0);
    expect(panggilanRclone()).toContain(join(dir, "salinan"));
  });

  it("awalan sah: unggah, verifikasi dan retensi hanya di dalam awalan itu", () => {
    const tujuan = "offsite:bucket/cuan-dashboard/produksi";
    const r = jalankan(tujuan);
    expect(r.status, r.stderr).toBe(0);
    expect(terverifikasi()).toEqual(["db-20261223T000000Z.dump.age"]);
    for (const baris of panggilanRclone().trim().split("\n")) expect(baris).toContain(tujuan);
  });

  it("restore tanpa OFFSITE_REMOTE memilih backup terbaru, bukan folder pending/", () => {
    // rclone lsf lokal ikut mencetak folder kecuali diberi --files-only.
    tulis(join(dir, "bin/rclone"), 'case "$1" in lsf) if [[ "$*" == *--files-only* ]]; then find "$2" -maxdepth 1 -type f -printf "%f\\n" | grep dump.age; else ls -p "$2"; fi;; copyto) cp "$2" "$3";; esac');
    tulis(join(dir, "app/scripts/ops-restore.sh"), 'echo "pulih:$(basename "$1")"');
    mkdirSync(join(dir, "backup/pending"));
    for (const x of ["dump.age", "sha256", "snapshot.json"]) writeFileSync(join(dir, `backup/db-20261223T000000Z.${x}`), "x");
    const r = spawnSync("bash", [join(SCRIPTS, "restore-offsite.sh"), "latest"], {
      encoding: "utf8",
      env: { NODE_ENV: "test", PATH: `${join(dir, "bin")}:${process.env.PATH}`, APP_DIR: join(dir, "app"), BACKUP_DIR: join(dir, "backup"), RESTORE_DIR: join(dir, "restore"), TARGET_URL: "postgres://x/y", AGE_IDENTITY_FILE: "/dev/null" },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("pulih:db-20261223T000000Z");
  });

  it("skrip tidak pernah memakai rclone delete, purge atau sync; restore memakai pengaman yang sama", () => {
    for (const f of readdirSync(SCRIPTS)) expect(readFileSync(join(SCRIPTS, f), "utf8"), f).not.toMatch(/rclone\s+(delete|purge|sync)\b/);
    expect(readFileSync(join(SCRIPTS, "restore-offsite.sh"), "utf8")).toContain('periksa_tujuan "$OFFSITE_REMOTE" || exit 1');
  });
});
