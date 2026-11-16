// Asistent Minută: amestecă microfonul (intrarea 0) și sunetul ședinței (intrarea 1), le aduce la
// 16 kHz mono PCM s16le pentru Soniox și măsoară nivelul fiecărei surse, la fiecare 100 ms.
class PcmAsistent extends AudioWorkletProcessor {
  constructor() {
    super();
    this.raport = sampleRate / 16000;
    this.frac = 0;
    this.suma = 0;
    this.nr = 0;
    this.buf = new Int16Array(1600);
    this.poz = 0;
    this.e1 = 0;
    this.e2 = 0;
    this.ne = 0;
    this.pauza = false;
    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.pauza === "boolean") this.pauza = e.data.pauza;
    };
  }

  static mono(intrare, i) {
    if (!intrare || !intrare.length) return 0;
    if (intrare.length === 1) return intrare[0][i];
    let s = 0;
    for (let c = 0; c < intrare.length; c++) s += intrare[c][i];
    return s / intrare.length;
  }

  process(inputs) {
    const a = inputs[0];
    const b = inputs[1];
    const n = (a && a[0] && a[0].length) || (b && b[0] && b[0].length) || 128;
    for (let i = 0; i < n; i++) {
      const x = a && a[0] ? PcmAsistent.mono(a, i) : 0;
      const y = b && b[0] ? PcmAsistent.mono(b, i) : 0;
      this.e1 += x * x;
      this.e2 += y * y;
      this.ne++;
      this.suma += x + y;
      this.nr++;
      this.frac += 1;
      if (this.frac >= this.raport) {
        this.frac -= this.raport;
        let v = this.suma / this.nr;
        v = v > 1 ? 1 : v < -1 ? -1 : v;
        this.suma = 0;
        this.nr = 0;
        this.buf[this.poz++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.poz === this.buf.length) {
          const e1 = Math.sqrt(this.e1 / this.ne);
          const e2 = Math.sqrt(this.e2 / this.ne);
          if (this.pauza) {
            this.port.postMessage({ e1, e2 });
          } else {
            this.port.postMessage({ pcm: this.buf, e1, e2 }, [this.buf.buffer]);
            this.buf = new Int16Array(1600);
          }
          this.poz = 0;
          this.e1 = 0;
          this.e2 = 0;
          this.ne = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("pcm-asistent", PcmAsistent);
