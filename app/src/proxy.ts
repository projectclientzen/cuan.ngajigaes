import { NextResponse, type NextRequest } from "next/server";
import { API_CSP, buildCsp, crossOriginReason, hstsEnabled, makeNonce } from "@/server/security-headers";

// 1) API: tolak mutasi lintas asal (CSRF) dan beri CSP penutup. 2) Halaman: CSP bernonce per permintaan.
// Juga meneruskan path asal ke layout server agar redirect /masuk bisa membawa ?next=.
export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const hsts = hstsEnabled(process.env);

  if (path.startsWith("/api/")) {
    const reason = crossOriginReason({
      method: req.method,
      pathname: path,
      origin: req.headers.get("origin"),
      host: req.headers.get("host"),
      forwardedHost: req.headers.get("x-forwarded-host"),
      secFetchSite: req.headers.get("sec-fetch-site"),
    });
    const res = reason
      ? NextResponse.json({ error: { code: "BAD_ORIGIN", message: "Asal permintaan tidak diizinkan." } }, { status: 403, headers: { "Cache-Control": "private, no-store" } })
      : NextResponse.next();
    res.headers.set("Content-Security-Policy", API_CSP);
    if (hsts) res.headers.set("Strict-Transport-Security", "max-age=31536000");
    return res;
  }

  const nonce = makeNonce();
  const csp = buildCsp({ nonce, dev: process.env.NODE_ENV !== "production", upgradeInsecure: hsts });
  const headers = new Headers(req.headers);
  headers.set("x-next-path", path + req.nextUrl.search);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", csp);
  if (hsts) res.headers.set("Strict-Transport-Security", "max-age=31536000");
  return res;
}

// API selalu lewat penjaga. Halaman hanya melewati berkas statis menurut ekstensi: titik di segmen dinamis (/kontak/a.b)
// bukan berkas statis.
export const config = { matcher: ["/api/:path*", "/((?!_next/|fonts/|.*\\.(?:png|jpe?g|svg|ico|webp|gif|css|js|txt|xml|map|webmanifest)$).*)"] };
