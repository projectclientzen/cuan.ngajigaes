// Kontrol L2(b): 26 login gagal LANGSUNG ke aplikasi (tanpa proksi) dengan X-Forwarded-For palsu yang berbeda tiap permintaan.
// Aplikasi memakai entri terakhir header itu sebagai alamat klien (src/server/auth-keys.ts), jadi tanpa proksi yang menimpa
// header, pembatas laju per alamat tidak pernah tercapai. Ini sebabnya proksi WAJIB menimpa X-Forwarded-For.
const base = process.env.BASE ?? "http://app:3100";
let out = "";
for (let i = 1; i <= 26; i++) {
  const r = await fetch(`${base}/api/v1/session`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `10.88.${i}.${i}, 198.51.100.${i}` },
    body: JSON.stringify({ login: `tak-ada-${i}@ngajigaes.test`, password: `salah-${i}` }),
  });
  await r.arrayBuffer();
  out += ` ${i}:${r.status}`;
}
console.log("langsung ke app:" + out);
console.log("(harapan: 401 untuk semuanya, tidak pernah 429: aplikasi mempercayai XFF yang dikirim klien)");
