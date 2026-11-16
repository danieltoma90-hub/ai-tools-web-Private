"use client";
// Piesele mici ale Asistentului de minută, în tema site-ului (aceleași culori și forme ca
// Etape, cardurile „Pasul N” și comutatoarele din OptiuniMinuta).
import type { ReactNode } from "react";

export function Pas({
  titlu,
  sub,
  children,
  dreapta,
  optional,
}: {
  titlu: string;
  sub?: string;
  children: ReactNode;
  dreapta?: ReactNode;
  optional?: boolean;
}) {
  return (
    <section className="bg-white border border-[#e2e5f0] rounded-xl p-4 flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#18257f]">
            {titlu} {optional && <span className="font-normal text-slate-400">(opțional)</span>}
          </h3>
          {sub && <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{sub}</p>}
        </div>
        {dreapta}
      </div>
      {children}
    </section>
  );
}

export function Comutator<T extends string>({
  value,
  optiuni,
  onChange,
  mic,
}: {
  value: T;
  optiuni: [T, ReactNode][];
  onChange: (v: T) => void;
  mic?: boolean;
}) {
  return (
    <div className="flex rounded-lg border border-slate-200 overflow-hidden w-fit">
      {optiuni.map(([v, eticheta], i) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          className={`${mic ? "px-2 py-1 text-[11px]" : "px-3 py-1.5 text-xs"} font-medium transition-colors ${
            i ? "border-l border-slate-200" : ""
          } ${value === v ? "bg-[#18257f] text-white" : "bg-white text-slate-600 hover:bg-slate-50"}`}
        >
          {eticheta}
        </button>
      ))}
    </div>
  );
}

const STIL = {
  primar: "bg-[#18257f] hover:bg-[#131e66] text-white",
  secundar: "bg-white border border-[#18257f] text-[#18257f] hover:bg-[#eef0f8]",
  tertiar: "bg-[#eef0f8] text-[#18257f] hover:bg-[#e2e5f5]",
  pericol: "bg-white border border-red-300 text-red-700 hover:bg-red-50",
  fantoma: "text-[#18257f] hover:underline",
};

export function Buton({
  tip = "secundar",
  children,
  onClick,
  disabled,
  mic,
  titlu,
  className = "",
}: {
  tip?: keyof typeof STIL;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  mic?: boolean;
  titlu?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={titlu}
      onClick={onClick}
      disabled={disabled}
      className={`${STIL[tip]} ${mic ? "px-2 py-1 text-[11px]" : "px-3 py-1.5 text-xs"} whitespace-nowrap rounded-lg font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${className}`}
    >
      {children}
    </button>
  );
}

export function Eticheta({ children, ton = "gri" }: { children: ReactNode; ton?: "gri" | "albastru" | "galben" | "verde" | "rosu" }) {
  const t = {
    gri: "bg-slate-100 text-slate-600",
    albastru: "bg-[#eef0f8] text-[#18257f]",
    galben: "bg-amber-50 text-amber-700 border border-amber-200",
    verde: "bg-green-50 text-green-700 border border-green-200",
    rosu: "bg-red-50 text-red-700 border border-red-200",
  }[ton];
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${t}`}>{children}</span>;
}

export function Bifa({
  checked,
  onChange,
  children,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={`flex items-start gap-2 text-xs text-slate-700 ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <input type="checkbox" className="mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="leading-relaxed">{children}</span>
    </label>
  );
}

export function Mesaj({ ton = "info", children }: { ton?: "info" | "atentie" | "eroare" | "ok"; children: ReactNode }) {
  const t = {
    info: "bg-[#eef0f8] border-[#d5daf0] text-[#131e66]",
    atentie: "bg-amber-50 border-amber-200 text-amber-800",
    eroare: "bg-red-50 border-red-200 text-red-700",
    ok: "bg-green-50 border-green-200 text-green-800",
  }[ton];
  return <div className={`border rounded-lg px-3 py-2 text-xs leading-relaxed ${t}`}>{children}</div>;
}

export function Etape({ curenta }: { curenta: 0 | 1 | 2 }) {
  const pasi = ["Pregătire", "În ședință", "După ședință"];
  return (
    <ol className="flex items-center gap-2 mb-4 text-xs" aria-label="Etapele ședinței">
      {pasi.map((nume, i) => {
        const facut = i < curenta;
        const activ = i === curenta;
        return (
          <li key={nume} className="flex items-center gap-2">
            {i > 0 && <span className={`w-6 h-px ${facut || activ ? "bg-[#18257f]" : "bg-slate-300"}`} />}
            <span
              aria-current={activ ? "step" : undefined}
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium ${
                activ ? "bg-[#18257f] text-white" : facut ? "bg-[#eef0f8] text-[#18257f]" : "bg-white text-slate-400 border border-slate-200"
              }`}
            >
              <span className="tabular-nums">{facut ? "✓" : i + 1}</span>
              {nume}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function Camp({ eticheta, children }: { eticheta: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-semibold text-slate-600">{eticheta}</span>
      {children}
    </label>
  );
}

export const INPUT =
  "border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-[#18257f]";

export function dolari(x: number | undefined): string {
  return `${(x ?? 0).toFixed(2)} $`;
}

export function descarcaBase64(b64: string, filename: string) {
  const bytes = atob(b64);
  const arr = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
  const url = URL.createObjectURL(
    new Blob([arr], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
