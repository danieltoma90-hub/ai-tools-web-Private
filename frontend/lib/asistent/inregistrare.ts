// O ședință înregistrată, încărcată ca fișier: sunetul se extrage în browser și se convertește
// la Opus mono (~11 MB pe oră), ca să încapă în limita de 50 MB a Storage-ului și să se poată
// reda pe bucăți. O înregistrare Teams (.mp4) de câteva sute de MB devine astfel câțiva MB.
// Biblioteca (mediabunny) se încarcă doar când e nevoie de ea.

export const MAX_FISIER_CONVERTIT = 50 * 1024 * 1024;

export async function convertesteLaOpus(
  fisier: File,
  progres: (p: number) => void,
  anulat: () => boolean = () => false
): Promise<Blob> {
  const mb = await import("mediabunny");
  const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(fisier) });
  const pista = await input.getPrimaryAudioTrack();
  if (!pista) throw new Error("Fișierul nu are sunet.");
  const output = new mb.Output({ format: new mb.WebMOutputFormat(), target: new mb.BufferTarget() });
  const conversie = await mb.Conversion.init({
    input,
    output,
    tracks: "primary",
    video: { discard: true },
    audio: { codec: "opus", numberOfChannels: 1, quality: new mb.Quality({ bitrate: 24000 }) },
  });
  if (!conversie.isValid) {
    throw new Error("Sunetul din acest fișier nu se poate converti în browser. Încearcă un .mp3, .m4a sau .wav.");
  }
  conversie.onProgress = (p) => {
    progres(p);
    if (anulat()) void conversie.cancel();
  };
  await conversie.execute();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error("Conversia nu a produs nimic.");
  return new Blob([buffer], { type: "audio/webm" });
}

export function esteVtt(f: File): boolean {
  return /\.vtt$/i.test(f.name);
}

export function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
