"use server";
import { cookies } from "next/headers";

const ALLOWED_DOMAIN = "@totalsoft.ro";

/**
 * Trimite invitația Supabase unui coleg. Erorile poartă un cod pe care pagina îl traduce:
 * `sesiune` (token lipsă, nevalid, expirat sau cont blocat), `interzis` (contul nu e al unui coleg),
 * `domain` (adresa invitată nu e @totalsoft.ro); restul vin de la Supabase.
 */
export async function inviteUserAction(email: string): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get("auth-token")?.value;
  if (!token) throw new Error("sesiune");

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  // Tokenul trebuie să fie semnat de Supabase și neexpirat, nu doar prezent: altfel oricine își
  // putea pune un cookie inventat și trimite invitații în numele aplicației.
  const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!userRes.ok) throw new Error("sesiune");
  const user = (await userRes.json()) as { email?: string; banned_until?: string | null };
  // contul blocat de administrator nu mai invită, chiar dacă tokenul lui n-a expirat încă
  if (user.banned_until && new Date(user.banned_until).getTime() > Date.now()) {
    throw new Error("sesiune");
  }
  // doar colegii invită colegi
  if (!(user.email ?? "").toLowerCase().endsWith(ALLOWED_DOMAIN)) throw new Error("interzis");

  // Restrict invitations to organization domain
  if (!email.toLowerCase().endsWith(ALLOWED_DOMAIN)) throw new Error("domain");

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceRoleKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY not configured");

  const redirectTo = process.env.NEXT_PUBLIC_APP_URL
    ? `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback`
    : "https://ai-tools-web-three.vercel.app/auth/callback";

  const res = await fetch(`${supabaseUrl}/auth/v1/invite`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    },
    body: JSON.stringify({ email, redirect_to: redirectTo }),
    cache: "no-store",
  });

  if (!res.ok) {
    const json = await res.json();
    throw new Error(json.message || json.msg || "Nu s-a putut trimite invitația");
  }
}
