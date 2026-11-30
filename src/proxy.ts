import { NextResponse, type NextRequest } from "next/server";
import { safeEqual, sessionToken } from "@/lib/crypto";

const PUBLIC_PREFIXES = ["/login", "/api/login", "/api/webhooks"];

/** Gate the whole dashboard behind the admin password (Shopify webhooks authenticate via HMAC instead). */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))) return NextResponse.next();

  const cookie = request.cookies.get("wa_session")?.value ?? "";
  if (cookie && safeEqual(cookie, sessionToken())) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
