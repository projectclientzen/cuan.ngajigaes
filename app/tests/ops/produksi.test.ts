// Uji kering deploy/scripts/{rilis,cek}-produksi.sh asli dengan docker, git dan curl tiruan. Tanpa jaringan.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = resolve(__dirname, "../../../deploy/scripts");
const LAMA = "a".repeat(40);
const BARU = "b".repeat(40);
const RAHASIA = "rahasia-uji-jangan-tercetak";
let dir: string;

const tiruan = (nama: string, isi: string) => {
  const p = join(dir, "bin", nama);
  writeFileSync(p, `#!/usr/bin/env bash\necho "${nama} $*" >> "${dir}/panggil.log"\n${isi}\n`);
  chmodSync(p, 0o755);
};
const env = (flag = "false") =>
  writeFileSync(join(dir, "deploy/env.production"), `APP_MODE=live\nCONNECTORS_ENABLED=${flag}\nMETA_ACCESS_TOKEN=${RAHASIA}\nSESSION_SECRET=${RAHASIA}\n`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ng-rilis-"));
  for (const d of ["bin", "deploy/scripts", "tmp", "vol"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "vol/a.dump.age"), "x");
  for (const f of ["rilis-produksi.sh", "cek-produksi.sh"]) copyFileSync(join(SCRIPTS, f), join(dir, "deploy/scripts", f));
  env();
  writeFileSync(join(dir, "deploy/env.ops.production"), "OFFSITE_REMOTE=\n");
  writeFileSync(join(dir, "cek5.list"), "# komentar\nsatu.invalid\ndua.invalid\ntiga.invalid\nempat.invalid\nlima.invalid"); // tanpa newline akhir
  writeFileSync(join(dir, "head"), LAMA);
  tiruan(
    "git",
    `case "$1" in
  status) cat "${dir}/kotor" 2>/dev/null;;
  fetch) ;;
  rev-parse) case "$*" in *bbbbbbb*) echo ${BARU};; *--verify*) exit 1;; *--short*) cut -c1-7 "${dir}/head";; *) cat "${dir}/head";; esac;;
  cat-file) [ ! -e "${dir}/tanpa-berkas-batas" ];;
  checkout) echo "\${@: -1}" > "${dir}/head";;
esac`,
  );
  tiruan(
    "docker",
    `a="$*"
case "$a" in
  "ps -aq "*) [ -e "${dir}/batas" ] && echo abc123; true;;
  *"exec -T worker sh -c"*/var/backups/ngajigaes*) s="\${@: -1}"; p=/var/backups/ngajigaes; r="${dir}/vol"; s="\${s//$p/$r}"; sh -c "$s";;
  *'WOOWA_SEND_ENABLED:-'*) (cd "${dir}"; f=deploy/env.production; [ ! -e kontainer.env ] || f=kontainer.env; env -i $(grep -E '^WOOWA_' "$f") sh -c "\${@: -1}");;
  *"select code from stores"*) echo ngajigaes;;
  *"worker-woowa printenv HTTPS_PROXY"*) [ -e "${dir}/orphan" ] || echo http://proksi-keluar:3129;;
  *"printenv HTTPS_PROXY"*) [ -e "${dir}/orphan" ] || echo http://proksi-keluar:3128;;
  *"--entrypoint /srv/deploy-scripts/backup-offsite.sh"*) [ -e "${dir}/backup-gagal" ] && exit 1; echo "x backup-offsite: selesai 1 dtk";;
  *db:migrate*) echo "[x] 0001_a.sql"; grep -q ${BARU} "${dir}/head" && echo "[x] 0002_b.sql"; true;;
  *"--entrypoint sh backup"*) b="\${a#*printenv }"; echo "rahasia $(cd "${dir}" && env -i $(cat bocor 2>/dev/null) printenv \${b%%|*} | grep -c .)"; echo "umur 3";;
  *" ps -a "*) echo "app=running(0)";;
  *pg_roles*) printf 'ngajigaes_app|f\\nngajigaes_worker|%s\\n' "$([ -e "${dir}/super" ] && echo t || echo f)";;
  *pg_stat_activity*) printf 'ngajigaes_app|1\\nngajigaes_worker|3\\n';;
  *finished_at*) echo "2026-12-23 09:00";;
  *"count(*)"*) echo 12;;
esac`,
  );
  // Health gagal hanya selama HEAD = rilis baru dan berkas "sakit" ada.
  tiruan(
    "curl",
    `case "$*" in
  *api/v1/health*) if [ -e "${dir}/sakit" ] && grep -q ${BARU} "${dir}/head"; then exit 22; fi; echo '{"status":"ok"}';;
  *) printf 200;;
esac`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const jalankan = (skrip: string, args: string[] = [], lebih: Record<string, string> = {}) =>
  spawnSync("bash", [join(dir, "deploy/scripts", skrip), ...args], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: `${join(dir, "bin")}:${process.env.PATH}`, TMPDIR: join(dir, "tmp"), CEK5_LIST: join(dir, "cek5.list"), HEALTH_TRIES: "2", HEALTH_SLEEP: "0", ...lebih },
  });
const panggilan = () => {
  try {
    return readFileSync(join(dir, "panggil.log"), "utf8");
  } catch {
    return "";
  }
};
const baris = (s: string) => s.trimEnd().split("\n");

describe("rilis-produksi.sh", () => {
  it("berhasil: backup dulu, tandai image, bangun, up, ringkasan pendek tanpa host", () => {
    const r = jalankan("rilis-produksi.sh", [BARU.slice(0, 7)]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("BERHASIL");
    expect(r.stdout).toContain("hash: aaaaaaa -> bbbbbbb");
    expect(r.stdout).toContain("migrasi: applied 2, pending 0, baru: 0002_b.sql");
    expect(r.stdout).toContain("cek5 sebelum: 200 200 200 200 200");
    expect(r.stdout).toContain("(sama)");
    expect(baris(r.stdout).length).toBeLessThanOrEqual(15);
    expect(r.stdout + r.stderr).not.toMatch(/invalid|MUNDUR|rahasia-uji/);
    const log = panggilan();
    expect(log.indexOf("backup-offsite.sh")).toBeLessThan(log.indexOf("docker build"));
    expect(log.indexOf("docker tag ngajigaes-web:produksi ngajigaes-web:sebelum")).toBeLessThan(log.indexOf("docker build"));
    for (const t of ["web", "worker", "ops"]) expect(log).toContain(`--target ${t} -t ngajigaes-${t}:produksi`);
    expect(log).not.toContain("egress");
  });

  it("konektor menyala: up memakai berkas egress", () => {
    env("true");
    expect(jalankan("rilis-produksi.sh", [BARU.slice(0, 7)]).status).toBe(0);
    expect(panggilan()).toMatch(/-f docker-compose\.egress\.yml --profile ops up -d\n/);
  });

  it("batas-egress terpasang: berkasnya menggantikan egress.yml, juga saat mundur", () => {
    env("true");
    writeFileSync(join(dir, "batas"), "");
    writeFileSync(join(dir, "sakit"), "");
    expect(jalankan("rilis-produksi.sh", [BARU.slice(0, 7)]).status).toBe(1);
    const log = panggilan();
    expect(log).toMatch(/-f docker-compose\.batas-egress\.yml --profile ops up -d\n/);
    expect(log).toMatch(/batas-egress\.yml --profile ops up -d --no-deps proksi-keluar app worker worker-crm worker-woowa/);
    expect(log).not.toContain("docker-compose.egress.yml");
  });

  it("health gagal: mundur otomatis ke hash sebelumnya", () => {
    writeFileSync(join(dir, "sakit"), "");
    const r = jalankan("rilis-produksi.sh", [BARU.slice(0, 7)]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("GAGAL");
    expect(r.stdout).toContain("MUNDUR: kembali ke aaaaaaa, health ok");
    expect(baris(r.stdout).length).toBeLessThanOrEqual(15);
    expect(readFileSync(join(dir, "head"), "utf8").trim()).toBe(LAMA);
    const log = panggilan();
    expect(log).toContain("docker tag ngajigaes-web:sebelum ngajigaes-web:produksi");
    expect(log).toMatch(/up -d --no-deps app worker worker-crm worker-woowa/);
  });

  it.each([
    ["pohon kotor", () => writeFileSync(join(dir, "kotor"), " M berkas"), BARU.slice(0, 7), /kotor/],
    ["hash tak ada", () => undefined, "1234567", /tidak ada di repo/],
    ["bukan hash", () => undefined, "main", /bukan hash/],
    ["daftar situs tak ada", () => rmSync(join(dir, "cek5.list")), BARU.slice(0, 7), /daftar 5 situs tidak ada/],
    ["backup gagal", () => writeFileSync(join(dir, "backup-gagal"), ""), BARU.slice(0, 7), /backup gagal/],
    ["batas-egress terpasang, hash tanpa berkasnya", () => { writeFileSync(join(dir, "batas"), ""); writeFileSync(join(dir, "tanpa-berkas-batas"), ""); }, BARU.slice(0, 7), /tidak memuat berkasnya/],
  ])("menolak tanpa mengubah apa pun: %s", (_n, siapkan, hash, pesan) => {
    siapkan();
    const r = jalankan("rilis-produksi.sh", [hash]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(pesan);
    expect(panggilan()).not.toMatch(/git checkout|docker build|docker tag| up -d/);
  });
});

describe("cek-produksi.sh", () => {
  it("hanya baca, ≤ 25 baris, tanpa nilai rahasia", () => {
    const r = jalankan("cek-produksi.sh");
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(baris(r.stdout).length).toBeLessThanOrEqual(25);
    expect(r.stdout).toContain("META_ACCESS_TOKEN=set");
    expect(r.stdout).toContain("WOOWA_API_KEY=kosong");
    expect(r.stdout).toContain("CONNECTORS_ENABLED=false");
    expect(r.stdout).toContain("backup terakhir: 3 jam");
    expect(r.stdout).toMatch(/backup di worker: uid=\d+.*; d[rwx-]{9}.*vol; \*\.dump\.age 1, terbaru 0 jam LULUS/);
    expect(r.stdout).toContain("7 hari: order 12");
    expect(r.stdout).toContain("2026-12-23 09:00 WIB");
    expect(r.stdout).not.toContain(RAHASIA);
    expect(panggilan()).not.toMatch(/ up | build|git checkout|docker tag| stop | rm /);
  });

  it("volume backup tidak ada di worker = GAGAL dengan sebabnya", () => {
    rmSync(join(dir, "vol"), { recursive: true });
    const r = jalankan("cek-produksi.sh");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/backup di worker: uid=.*No such file.*tidak terbaca, terbaru \? jam GAGAL/);
  });

  const TOKEN = "f3".repeat(32);
  const woowa = (isi: string) => writeFileSync(join(dir, "deploy/env.production"), `APP_MODE=live\nWOOWA_SEND_ENABLED=false\n${isi}`);
  const BACA = `WOOWA_WEBHOOK_TOKEN=${TOKEN}\nWOOWA_WEBHOOK_STORE=ngajigaes\n`;

  it("WooWa: mati dan baca saja lulus tanpa mencetak token", () => {
    expect(jalankan("cek-produksi.sh").stdout).toContain("woowa: mode=mati LULUS");
    woowa(BACA);
    const r = jalankan("cek-produksi.sh");
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain("woowa: mode=baca saja LULUS");
    expect(r.stdout).toContain("WOOWA_WEBHOOK_TOKEN=set");
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
    expect(baris(r.stdout).length).toBeLessThanOrEqual(25);
  });

  it.each([
    ["kirim tanpa izin", () => woowa(`WOOWA_SEND_ENABLED=true\n${BACA}`), /mode=kirim GAGAL \(kirim menyala tanpa izin/],
    ["kirim=1", () => woowa("WOOWA_SEND_ENABLED=1\n"), /mode=kirim GAGAL/],
    ["kirim hanya di kontainer", () => { woowa(BACA); writeFileSync(join(dir, "kontainer.env"), `WOOWA_SEND_ENABLED=true\n${BACA}`); }, /mode=kirim GAGAL/],
    ["API key saat baca saja", () => woowa(`WOOWA_API_KEY=${RAHASIA}\n${BACA}`), /mode=baca saja GAGAL \(WOOWA_API_KEY terisi/],
    ["API key saat mati", () => woowa(`WOOWA_API_KEY=${RAHASIA}\n`), /mode=mati GAGAL/],
    ["app belum dibuat ulang", () => { woowa(BACA); writeFileSync(join(dir, "kontainer.env"), "WOOWA_SEND_ENABLED=false\n"); }, /kontainer app beda/],
    ["token pendek", () => woowa("WOOWA_WEBHOOK_TOKEN=pendek\nWOOWA_WEBHOOK_STORE=ngajigaes\n"), /token kurang dari 32/],
    ["kode toko salah", () => woowa(`WOOWA_WEBHOOK_TOKEN=${TOKEN}\nWOOWA_WEBHOOK_STORE=ngajigae\n`), /bukan kode toko aktif/],
  ])("WooWa GAGAL: %s", (_n, siapkan, pesan) => {
    siapkan();
    const r = jalankan("cek-produksi.sh");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(pesan);
    expect(r.stdout + r.stderr).not.toMatch(new RegExp(`${TOKEN}|${RAHASIA}`));
  });

  it("WooWa kirim dengan izin eksplisit tidak digagalkan", () => {
    woowa("WOOWA_SEND_ENABLED=true\n");
    expect(jalankan("cek-produksi.sh", [], { WOOWA_KIRIM_DIIZINKAN: "ya" }).stdout).toContain("woowa: mode=kirim LULUS");
  });

  it.each(["SESSION_SECRET", "MFA_ENCRYPTION_KEY", "IDENTITY_KEY", "META_ACCESS_TOKEN", "WOOWA_WEBHOOK_TOKEN"])("butir 12: %s di kontainer backup = GAGAL", (nama) => {
    writeFileSync(join(dir, "bocor"), `${nama}=x`);
    const r = jalankan("cek-produksi.sh");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/butir 12.*: 1 GAGAL/);
  });

  it("status egress: tidak terpasang, terpasang, dan proksi tertinggal tanpa dipakai", () => {
    expect(jalankan("cek-produksi.sh").stdout).toContain("egress: batas-egress tidak terpasang");
    writeFileSync(join(dir, "batas"), "");
    const ok = jalankan("cek-produksi.sh");
    expect(ok.stdout).toContain("egress: batas-egress terpasang, worker lewat proksi LULUS, worker-woowa lewat proksi LULUS");
    expect(baris(ok.stdout).length).toBeLessThanOrEqual(25);
    writeFileSync(join(dir, "orphan"), "");
    const r = jalankan("cek-produksi.sh");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("worker lewat proksi GAGAL, worker-woowa lewat proksi GAGAL");
  });

  it("worker superuser: butir 17 GAGAL, keluar 1", () => {
    writeFileSync(join(dir, "super"), "");
    const r = jalankan("cek-produksi.sh");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/butir 17.*GAGAL/);
  });
});
