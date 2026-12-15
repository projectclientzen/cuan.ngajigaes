"""Validate the offline handoff. No network calls, writes or credentials."""
from pathlib import Path
import hashlib
import json
import re
import struct
import sys
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]


def require(ok, detail):
    if not ok:
        raise ValueError(detail)


def read(name):
    return (ROOT / name).read_text(encoding="utf-8")


def check():
    skill = ".claude/skills/ngajigaes/SKILL.md"
    docs = [
        "CLAUDE.md", "BRIEF-DESIGN.md", "PRD-Frontend-NgajiGaes.md", "ERD-NgajiGaes.md",
        "PRD-NgajiGaes.md", "BRIEF-HERMES-META-ADS.md", "README.md", "prototype/README.md",
        "eksekusi/STATUS.md", "eksekusi/UJI.md", "eksekusi/IMPLEMENTASI.md", skill
    ]
    for file in docs:
        source = read(file)
        for link in re.findall(r"\]\(([^)]+)\)", source):
            if link.startswith(("http:", "https:", "#")):
                continue
            target = (ROOT / file).parent / link.split("#")[0]
            require(target.exists(), f"{file} kehilangan tautan {link}")
    spec = read(skill)
    for key in ["name: ngajigaes", "disable-model-invocation: true", "$ARGUMENTS"]:
        require(key in spec, f"Periksa {skill} bagian {key}")
    cases = re.findall(r"^\| ([UFH]\d\d) \|", read("eksekusi/UJI.md"), re.M)
    expected = [f"{p}{i:02}" for p,n in [("U",27), ("F",16), ("H",10)] for i in range(1,n+1)]
    require(sorted(cases) == sorted(expected), "Matriks tidak berisi 53 kasus unik")
    for i in range(8):
        require(f"### P{i} " in read("eksekusi/IMPLEMENTASI.md"), f"Bagian P{i} hilang")
    print("OK  Dokumen, instruksi proyek, P0–P7, 53 kasus penerimaan")
    for name, digest in json.loads(read("eksekusi/acuan.json")).items():
        require(hashlib.sha256((ROOT / name).read_bytes()).hexdigest() == digest,
                f"Acuan berubah, periksa tanpa menimpa hasil kerja pengguna: {name}")
    brief = read("BRIEF-DESIGN.md")
    for i in range(1, 14):
        require(f"FE{i:02}" in brief, f"Brief FE{i:02} hilang")
    images = re.findall(r"\]\((eksekusi/layar/[^)]+\.png)\)", brief)
    require(len(set(images)) == 30, "Jumlah gambar acuan keliru")
    for name in images:
        png = (ROOT / name).read_bytes()
        width, height = struct.unpack(">II", png[16:24])
        require(png.startswith(b"\x89PNG") and height >= 844 and name.endswith(f"-{width}.png"), name)
    for name in ("ngajigaes", "target"):
        svg = ET.fromstring(read("eksekusi/desain/" + name + ".svg"))
        require(svg.tag.endswith("svg") and svg.get("viewBox"), name)
    css = read("eksekusi/desain/tokens.css")
    fonts = re.findall(r'url\("([^"]+\.ttf)"\)', css)
    require(len(fonts)==6 and all((ROOT / "eksekusi/desain" / f).is_file() for f in fonts), "Font tidak lengkap")
    print("OK  13 layar FE, 30 gambar, 2 SVG, 6 font dan berkas acuan")
    data = json.loads(read("prototype/data/demo.json"))
    def api(name):
        return json.loads(read("prototype/data/api/" + name + ".json"))
    overview, stale, ads = map(api, ("overview", "overview-meta-stale", "ads-insights"))
    orders = [o for o in data["orders"] if o["status"] == "Lunas" and 15 <= o["day"] <= 29]
    revenue = sum(o["amount"] for o in orders)
    spend = sum(i["spend"] for i in data["insights"] if 15 <= i["day"] <= 29)
    require(len(orders)==len({o["id"] for o in orders})==523, "Order ganda atau kurang")
    require((revenue,spend)==(52007000,12729000), "Omzet atau belanja tidak cocok")
    require(sum(o["ad"] is not None for o in orders)==438, "Atribusi tidak cocok")
    require(sum(int(r["spend"]) for r in ads["items"])==spend, "Biaya antarlevel berbeda")
    require(int(overview["metrics"]["operating_profit"]["value"])==28176825, "Laba contoh berubah")
    require(stale["metrics"]["paid_revenue"]==overview["metrics"]["paid_revenue"]
            and not stale["recommendations"]["enabled"] and stale["sources"]["meta"]["status"]=="stale",
            "Data Meta tertunda tidak konsisten")
    print("OK  Fixture lokal, omzet, belanja, laba dan status Meta")
    print("Paket siap dibaca. Aplikasi, sesi Claude Code dan konektor eksternal tidak dijalankan.")


if __name__ == "__main__":
    try:
        check()
    except (OSError, KeyError, ValueError, ET.ParseError, struct.error) as exc:
        sys.exit(f"PERIKSA  {exc}")

