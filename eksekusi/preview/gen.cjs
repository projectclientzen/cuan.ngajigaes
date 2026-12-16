// Buat index.html galeri dari routes.json + status tahap. Pakai: node gen.cjs <commit> <catatan-update>
const fs = require("fs"), path = require("path");
const dir = __dirname;
const routes = JSON.parse(fs.readFileSync(path.join(dir, "routes.json"), "utf8"));
const status = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8"));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const v = Date.now().toString(36);
const cards = routes.map((r) => {
  const s = status.screens[r.k] || { st: "todo", note: "" };
  return `<li class="card" id="${r.k}"><button class="shot" data-k="${r.k}" aria-label="Perbesar ${esc(r.l)}"><img loading="lazy" alt="Layar ${esc(r.l)}" data-d="img/${r.k}-d.jpg" data-m="img/${r.k}-m.jpg" src="img/${r.k}-d.jpg"></button>
<div class="meta"><h3>${esc(r.l)}</h3><span class="st ${s.st}">${esc(status.labels[s.st])}</span></div><p>${esc(r.u)}${s.note ? " · " + esc(s.note) : ""}</p></li>`;
}).join("\n");
const agents = status.agents.map((a) => `<li><b>${esc(a.n)}</b><span>${esc(a.t)}</span><span class="st ${a.st}">${esc(status.labels[a.st])}</span></li>`).join("\n");
const log = status.log.map((l) => `<li><time>${esc(l.w)}</time> ${esc(l.t)}</li>`).join("\n");
const html = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Preview NgajiGaes</title>
<meta name="claude:search" content="Galeri preview layar dashboard internal NgajiGaes dari aplikasi yang sedang dibangun, mode demo dengan data simulasi. Pengguna melihat tiap layar versi desktop dan ponsel, status tiap tahap dan agen, serta riwayat pembaruan. Tampilan hijau emerald dengan kartu screenshot.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&family=Fraunces:opsz,wght@9..144,600&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#f6f8f7,#0d1714);--card:light-dark(#fff,#14211d);--ink:light-dark(#11231d,#e6efeb);--mut:light-dark(#5b6b65,#9db0a8);--line:light-dark(#e2e8e5,#24352f);--g:#0d5c46;--g2:light-dark(#e3f3ec,#173a2f)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 "DM Sans",system-ui,sans-serif;overflow-x:clip}
header{background:var(--g);color:#fff}
.w{max-width:1240px;margin:auto;padding:0 20px}
.top{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:28px;padding:36px 20px 30px}
h1{font:600 44px/1.05 Fraunces,serif;margin:0 0 10px}
header p{margin:0;color:#d4ede3;max-width:60ch}
.facts{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.facts span{background:#ffffff1f;border-radius:999px;padding:4px 12px;font-size:14px}
.agents{list-style:none;margin:0;padding:16px;background:#ffffff14;border-radius:14px;display:grid;gap:8px;align-content:start}
.agents li{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;align-items:center;font-size:14px}
.agents b{font-weight:700}
.bar{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line)}
.bar .w{display:flex;gap:8px;align-items:center;padding-block:10px;flex-wrap:wrap}
.tog{display:inline-flex;border:1px solid var(--line);border-radius:10px;overflow:hidden}
.tog button{font:inherit;min-height:44px;padding:0 16px;border:0;background:var(--card);color:var(--ink);cursor:pointer}
.tog button[aria-pressed=true]{background:var(--g);color:#fff}
.bar small{color:var(--mut);margin-left:auto}
ul.grid{list-style:none;padding:0;margin:24px auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:18px}
body.m ul.grid{grid-template-columns:repeat(auto-fill,minmax(200px,1fr))}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.shot{display:block;width:100%;padding:0;border:0;background:var(--g2);cursor:zoom-in;height:220px;overflow:hidden}
body.m .shot{height:380px}
.shot img{width:100%;display:block}
.shot:focus-visible,.tog button:focus-visible{outline:3px solid #f2b84b;outline-offset:2px}
.meta{display:flex;justify-content:space-between;gap:8px;align-items:center;padding:12px 14px 0}
h3{margin:0;font-size:17px}
.card p{margin:2px 14px 14px;color:var(--mut);font-size:14px}
.st{font-size:13px;border-radius:999px;padding:2px 10px;white-space:nowrap;font-weight:500}
.done{background:#d5f2e3;color:#0b5a3c}.run{background:#fdf0cf;color:#7a5200}.todo{background:#e9ecef;color:#4a525a}.wait{background:#e5ecfb;color:#24438f}
h2{font-size:22px;margin:32px 0 10px}
ol.log{padding-left:20px;color:var(--mut)}ol.log time{color:var(--ink);font-weight:500}
dialog{border:0;padding:0;max-width:min(1440px,96vw);max-height:94vh;background:var(--card);border-radius:12px}
dialog img{display:block;max-width:100%}
dialog::backdrop{background:#000b}
dialog .x{position:sticky;top:0;display:flex;justify-content:space-between;align-items:center;padding:8px 12px;background:var(--card);border-bottom:1px solid var(--line)}
dialog button{font:inherit;min-height:44px;padding:0 16px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
footer{color:var(--mut);font-size:14px;padding:24px 20px 48px}
@media(max-width:800px){.top{grid-template-columns:minmax(0,1fr)}h1{font-size:34px}}
</style></head><body>
<header><div class="w top"><div><h1>${esc(status.headline)}</h1><p>${esc(status.sub)}</p>
<div class="facts"><span>Commit ${esc(process.argv[2] || "-")}</span><span>Diperbarui ${esc(process.argv[3] || "")}</span><span>Mode demo, data simulasi</span></div></div>
<ul class="agents">${agents}</ul></div></header>
<div class="bar"><div class="w"><div class="tog" role="group" aria-label="Ukuran layar"><button id="bd" aria-pressed="true">Desktop 1440</button><button id="bm" aria-pressed="false">Ponsel 390</button></div><small>Klik gambar untuk memperbesar</small></div></div>
<main class="w"><ul class="grid">${cards}</ul>
<h2>Riwayat pembaruan</h2><ol class="log">${log}</ol></main>
<footer class="w">Screenshot diambil otomatis dari branch main-g5fjx8 setelah hasil agen ditinjau dan digabung. Ini bukan aplikasi live: tombol di gambar tidak bisa diklik.</footer>
<dialog id="dlg"><div class="x"><b id="dt"></b><button id="dc">Tutup</button></div><img id="di" alt=""></dialog>
<script>{
const b=document.body,imgs=[...document.querySelectorAll(".shot img")];
const set=m=>{b.classList.toggle("m",m);bd.setAttribute("aria-pressed",!m);bm.setAttribute("aria-pressed",m);imgs.forEach(i=>i.src=i.dataset[m?"m":"d"]);try{localStorage.setItem("ngv",m?"m":"d")}catch(e){}};
bd.onclick=()=>set(false);bm.onclick=()=>set(true);
let saved=null;try{saved=localStorage.getItem("ngv")}catch(e){}if(saved==="m")set(true);
document.querySelectorAll(".shot").forEach(s=>s.onclick=()=>{const i=s.querySelector("img");di.src=i.src;di.alt=i.alt;dt.textContent=i.alt;dlg.showModal()});
dc.onclick=()=>dlg.close();
}</script></body></html>`;
fs.writeFileSync(path.join(dir, "site/index.html"), html);
console.log("index ok");
