import { loginAction } from "@/app/actions/auth";
import { stergeToateBucatile } from "@/lib/asistent/bucatiIdb";
import { stergeToateVocile } from "@/lib/asistent/vociIdb";

export async function login(email: string, password: string) {
  await loginAction(email, password);
}

export async function logout() {
  // fragmentele de voce ale vorbitorilor și bucățile de înregistrare încă neurcate (Asistent Minută)
  // nu rămân în browser după ieșirea din cont
  await Promise.all([stergeToateVocile(), stergeToateBucatile()]);
  await fetch("/api/auth/clear-session", { method: "POST" });
  window.location.href = "/login";
}
