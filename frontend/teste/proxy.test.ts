// proxy.ts (middleware-ul din Next 16): o pagină fără sesiune duce la login, dar o cerere către API
// fără sesiune primește 401. Dacă ar primi tot redirecționarea, fetch o urmează, ia HTML-ul paginii de
// login, iar pagina nu află că sesiunea s-a încheiat: după „Ieșire” din altă filă, o ședință live
// rămânea pornită, cu microfonul și Soniox.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Next n-are hartă „exports”, iar Node (spre deosebire de bundler) cere calea exactă: „next/server” → „next/server.js”
register(
  "data:text/javascript,export async function resolve(s, c, n) { return n(s === 'next/server' ? 'next/server.js' : s, c); }",
  import.meta.url
);
const { NextRequest } = await import("next/server.js");
const { proxy } = await import("../proxy.ts");

const cerere = (cale: string, cookie?: string) =>
  new NextRequest(new URL(cale, "http://localhost:3100"), { method: "POST", headers: cookie ? { cookie } : {} });

test("O cerere către API fără sesiune primește 401, nu pagina de login", async () => {
  const r = await proxy(cerere("/api/proxy/asistent-minuta/sesiuni/s1/live"));
  assert.equal(r.status, 401);
  assert.deepEqual(await r.json(), { detail: "Unauthorized" });
});

test("O pagină fără sesiune duce tot la login", async () => {
  const r = await proxy(new NextRequest(new URL("/asistent-minuta", "http://localhost:3100")));
  assert.equal(r.status, 307);
  assert.equal(new URL(r.headers.get("location") ?? "").pathname, "/login");
});

test("Cu refresh token, cererea către API trece mai departe: proxy-ul reînnoiește sesiunea", async () => {
  const r = await proxy(cerere("/api/proxy/asistent-minuta/sesiuni", "refresh-token=abc"));
  assert.equal(r.headers.get("x-middleware-next"), "1");
});

test("Rutele de autentificare rămân deschise fără sesiune", async () => {
  const r = await proxy(cerere("/api/auth/clear-session"));
  assert.equal(r.headers.get("x-middleware-next"), "1");
});
