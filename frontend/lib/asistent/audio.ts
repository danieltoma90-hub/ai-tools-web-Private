// Captarea sunetului în browser: microfonul (getUserMedia) și sunetul ședinței online
// (getDisplayMedia cu sunet — în Chrome/Edge: „Tot ecranul” + „Partajează sunetul sistemului”,
// sau fila Teams/Zoom cu „Partajează sunetul filei”). Imaginea se oprește imediat.
// Sursele intră amestecate într-un singur flux spre Soniox (o singură numerotare a vorbitorilor),
// dar nivelul fiecăreia se măsoară separat, ca să estimăm cine e în sală și cine e online.

export type RezultatCaptare = { microfon: boolean; online: boolean; avertizari: string[] };

export class Captura {
  ctx: AudioContext | null = null;
  private fluxuri: MediaStream[] = [];
  private nod: AudioWorkletNode | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private rec: MediaRecorder | null = null;
  activ = { microfon: false, online: false };
  onPcm: (pcm: Int16Array) => void = () => {};
  onNivel: (mic: number, online: number) => void = () => {};
  onSursaOprita: (sursa: "microfon" | "online") => void = () => {};

  async porneste(opt: { microfon: boolean; online: boolean }): Promise<RezultatCaptare> {
    const avertizari: string[] = [];
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
    await ctx.audioWorklet.addModule("/asistent-minuta/pcm-worklet.js");
    const nod = new AudioWorkletNode(ctx, "pcm-asistent", { numberOfInputs: 2, numberOfOutputs: 1 });
    this.nod = nod;
    const tacere = ctx.createGain();
    tacere.gain.value = 0;
    nod.connect(tacere).connect(ctx.destination);
    this.dest = ctx.createMediaStreamDestination();

    nod.port.onmessage = (e: MessageEvent<{ pcm?: Int16Array; e1: number; e2: number }>) => {
      this.onNivel(e.data.e1, e.data.e2);
      if (e.data.pcm) this.onPcm(e.data.pcm);
    };

    if (opt.microfon) {
      try {
        const mic = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        });
        this.leaga(mic, 0, "microfon");
        this.activ.microfon = true;
      } catch {
        avertizari.push("Microfonul nu a fost permis. Ședința merge doar cu sunetul online.");
      }
    }
    if (opt.online) {
      try {
        const ecran = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          // opțiuni Chrome: sunetul sistemului inclus, fila asta exclusă
          ...({ systemAudio: "include", selfBrowserSurface: "exclude", surfaceSwitching: "include" } as object),
        } as DisplayMediaStreamOptions);
        ecran.getVideoTracks().forEach((t) => t.stop());
        if (!ecran.getAudioTracks().length) {
          avertizari.push(
            "Partajarea nu are sunet. Alege „Tot ecranul” și bifează „Partajează și sunetul sistemului” " +
              "(sau fila Teams/Zoom cu „Partajează sunetul filei”). Merge mai departe doar cu microfonul."
          );
        } else {
          this.leaga(ecran, 1, "online");
          this.activ.online = true;
        }
      } catch {
        avertizari.push("Partajarea sunetului ședinței a fost anulată. Merge mai departe doar cu microfonul.");
      }
    }
    if (!this.activ.microfon && !this.activ.online) {
      await this.opreste();
      throw new Error("Nicio sursă de sunet nu a pornit. Permite microfonul sau partajarea cu sunet și reîncearcă.");
    }
    if (ctx.state === "suspended") await ctx.resume();
    return { ...this.activ, avertizari };
  }

  private leaga(flux: MediaStream, intrare: number, sursa: "microfon" | "online") {
    if (!this.ctx || !this.nod || !this.dest) return;
    this.fluxuri.push(flux);
    const src = this.ctx.createMediaStreamSource(flux);
    src.connect(this.nod, 0, intrare);
    src.connect(this.dest);
    flux.getAudioTracks().forEach((t) => {
      t.onended = () => {
        this.activ[sursa] = false;
        this.onSursaOprita(sursa);
      };
    });
  }

  pauza(p: boolean) {
    this.nod?.port.postMessage({ pauza: p });
  }

  /** Înregistrarea rulează acum. */
  get inregistreaza(): boolean {
    return !!this.rec && this.rec.state !== "inactive";
  }

  /** Înregistrarea, în bucăți de `bucataMs` (Opus în WebM, ~32 kbit/s ≈ 14 MB pe oră). */
  pornesteInregistrarea(bucataMs: number, onBucata: (b: Blob) => void) {
    if (!this.dest) return;
    const tip = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
    const rec = new MediaRecorder(this.dest.stream, { mimeType: tip, audioBitsPerSecond: 32000 });
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) onBucata(e.data);
    };
    rec.start(bucataMs);
    this.rec = rec;
  }

  opresteInregistrarea(): Promise<void> {
    const rec = this.rec;
    this.rec = null;
    if (!rec || rec.state === "inactive") return Promise.resolve();
    return new Promise((ok) => {
      rec.addEventListener("stop", () => ok(), { once: true });
      rec.stop();
    });
  }

  async opreste() {
    await this.opresteInregistrarea();
    this.fluxuri.forEach((f) => f.getTracks().forEach((t) => t.stop()));
    this.fluxuri = [];
    this.nod?.disconnect();
    this.nod = null;
    if (this.ctx && this.ctx.state !== "closed") await this.ctx.close().catch(() => {});
    this.ctx = null;
    this.activ = { microfon: false, online: false };
  }
}

/** Redarea unui moment din înregistrare (▶ Ascultă): găsește rularea, aduce sunetul, sare la oră. */
export class Redare {
  private cache = new Map<number, string>();
  private el: HTMLAudioElement | null = null;
  private oprire: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly rulari: () => { r: number; start_ms: number }[],
    private readonly bucatiLocale: (r: number) => Blob[] | null,
    private readonly urlsServer: (r: number) => Promise<string[]>
  ) {}

  private async sursa(r: number): Promise<string> {
    const local = this.bucatiLocale(r);
    if (local && local.length) return URL.createObjectURL(new Blob(local, { type: "audio/webm" }));
    const din = this.cache.get(r);
    if (din) return din;
    const urls = await this.urlsServer(r);
    if (!urls.length) throw new Error("Înregistrarea acestui moment nu e (încă) în Storage.");
    const bucati = await Promise.all(urls.map((u) => fetch(u).then((x) => x.blob())));
    const url = URL.createObjectURL(new Blob(bucati, { type: "audio/webm" }));
    this.cache.set(r, url);
    return url;
  }

  async reda(ms: number, durataMs = 8000): Promise<void> {
    const rulari = [...this.rulari()].sort((a, b) => a.start_ms - b.start_ms);
    const rulare = rulari.filter((x) => x.start_ms <= ms).pop() ?? rulari[0];
    if (!rulare) throw new Error("Nu există înregistrare pentru acest moment.");
    const url = await this.sursa(rulare.r);
    this.opreste();
    const el = new Audio();
    this.el = el;
    el.src = url;
    const tinta = Math.max(0, (ms - rulare.start_ms) / 1000 - 0.5);
    await new Promise<void>((ok, eroare) => {
      el.onloadedmetadata = () => ok();
      el.onerror = () => eroare(new Error("Înregistrarea nu se poate reda în acest browser."));
    });
    el.currentTime = tinta;
    await el.play();
    this.oprire = setTimeout(() => this.opreste(), durataMs);
  }

  opreste() {
    if (this.oprire) clearTimeout(this.oprire);
    this.oprire = null;
    if (this.el) {
      this.el.pause();
      this.el = null;
    }
  }
}
