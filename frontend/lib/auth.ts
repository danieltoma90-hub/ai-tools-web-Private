import { loginAction } from "@/app/actions/auth";
import { stergeToateVocile } from "@/lib/asistent/vociIdb";

export async function login(email: string, password: string) {
  await loginAction(email, password);
}

export async function logout() {
  // fragmentele de voce ale vorbitorilor (Asistent Minută) nu rămân în browser după ieșirea din cont
  await stergeToateVocile();
  await fetch("/api/auth/clear-session", { method: "POST" });
  window.location.href = "/login";
}
