import { NextResponse, type NextRequest } from "next/server";

// Decode JWT payload without signature verification.
// Real auth enforcement is on FastAPI (verifies signature on every API call).
// The proxy (fostul middleware, redenumit în Next 16) only checks presence and
// expiry for routing decisions.
function decodeJWTPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

function hasValidSession(token: string | undefined): boolean {
  if (!token) return false;
  const payload = decodeJWTPayload(token);
  if (!payload) return false;
  const exp = payload.exp;
  if (typeof exp !== "number") return false;
  return exp > Math.floor(Date.now() / 1000);
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // /live = pagina invitaților unei ședințe: intră cu linkul primit de la gazdă, fără cont
  const isPublic =
    pathname.startsWith("/login") ||
    pathname.startsWith("/auth/") ||
    pathname.startsWith("/api/auth/") ||
    pathname === "/live";

  const token = request.cookies.get("auth-token")?.value;
  // Un access token expirat NU mai înseamnă deconectare: cât timp există refresh
  // token, proxy-ul obține unul nou la primul apel. Fără asta, utilizatorul era
  // aruncat la login după o oră deși sesiunea putea continua.
  const canRefresh = Boolean(request.cookies.get("refresh-token")?.value);
  const authenticated = hasValidSession(token) || canRefresh;

  if (!authenticated && !isPublic) {
    // O cerere către API primește 401, nu pagina de login: fetch ar urma redirecționarea, ar primi
    // HTML-ul paginii de login, iar pagina n-ar afla că sesiunea s-a încheiat (de exemplu după
    // „Ieșire” din altă filă, cu o ședință live care înregistra mai departe). Cu 401, lib/api.ts și
    // lib/asistent/api.ts trimit pagina la /login.
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ detail: "Unauthorized" }, { status: 401 });
    }
    return NextResponse.redirect(new URL("/login", request.url));
  }
  // Aplicația tocmai a trimis utilizatorul aici fiindcă sesiunea i-a fost
  // respinsă. Dacă l-am întoarce în aplicație pe baza cookie-urilor (care pot fi
  // prezente, dar invalide), cele două redirectări s-ar chema la nesfârșit.
  const eroare = request.nextUrl.searchParams.get("error");
  const comingFromExpiredSession =
    eroare === "session_expired" || eroare === "dezactivat";
  if (authenticated && pathname === "/login" && !comingFromExpiredSession) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
