import { NextResponse, type NextRequest } from "next/server";

// Meneruskan path asal ke layout server agar redirect /masuk bisa membawa ?next=.
export function proxy(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.set("x-next-path", req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ["/((?!api/|_next/|fonts/|.*\\..*).*)"] };
