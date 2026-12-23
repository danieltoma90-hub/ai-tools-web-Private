"use client";
import { useEffect, useSyncExternalStore } from "react";

// Hash-ul nu anunta schimbari aici: se citeste o data, in browser.
const faraAbonare = () => () => {};

/** Linkul e bun doar cu `access_token` si fara `error_description`. */
function linkInvalid(params: URLSearchParams): boolean {
  return !!params.get("error_description") || !params.get("access_token");
}

export default function AuthCallback() {
  // Pe server (si la hidratare) hash-ul nu exista: `null` = „Se procesează...”.
  const hash = useSyncExternalStore(
    faraAbonare,
    () => window.location.hash.substring(1),
    () => null
  );
  const invalid = hash !== null && linkInvalid(new URLSearchParams(hash));

  useEffect(() => {
    if (hash === null) return;
    const params = new URLSearchParams(hash);
    const access_token = params.get("access_token");

    if (linkInvalid(params)) {
      // linkul (de resetare sau de invitație) a expirat: utilizatorul își cere singur unul nou
      setTimeout(() => {
        window.location.href = "/login/parola-uitata?eroare=link_expirat";
      }, 2000);
      return;
    }

    // linkul de resetare a parolei („Am uitat parola”): întâi parola nouă, apoi intrarea în cont
    if (params.get("type") === "recovery") {
      window.location.replace(`/auth/parola-noua#${hash}`);
      return;
    }

    const expires_in = params.get("expires_in");
    const expires_at = expires_in
      ? Math.floor(Date.now() / 1000) + parseInt(expires_in)
      : undefined;

    fetch("/api/auth/set-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        access_token,
        refresh_token: params.get("refresh_token") ?? undefined,
        expires_at,
      }),
    })
      .then((res) => {
        if (res.ok) {
          window.location.href = "/dashboard";
        } else {
          window.location.href = "/login?error=invalid_credentials";
        }
      })
      .catch(() => {
        window.location.href = "/login?error=server_error";
      });
  }, [hash]);

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center">
      <p className="text-slate-500 text-sm">{invalid ? "Link invalid sau expirat." : "Se procesează..."}</p>
    </div>
  );
}
