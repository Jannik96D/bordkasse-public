/** PNG aus einer data:-URL (ohne fetch, das die CSP für data: blockt). */
export function pngFile(dataUrl: string, name: string): File {
  const bin = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  return new File([Uint8Array.from(bin, (c) => c.charCodeAt(0))], name, { type: "image/png" });
}

/** Dateiname ohne Zahlungsdaten: „ueberweisung-anna.png". */
export function qrFileName(toName: string): string {
  const slug = toName
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `ueberweisung${slug ? `-${slug}` : ""}.png`;
}

/**
 * Bild sichern. Auf dem Handy über das Teilen-Menü: von dort geht es in die
 * Fotos („Bild sichern") oder direkt in die Banking-App. In der installierten
 * iOS-App lädt ein Download-Link nämlich nichts herunter. Sonst normaler
 * Download. false = Nutzer hat abgebrochen.
 */
export async function saveImage(file: File): Promise<boolean> {
  const touch = window.matchMedia?.("(pointer: coarse)").matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") return false;
      // Teilen nicht möglich: unten als Download versuchen.
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  // Safari liest die URL erst nach dem Klick.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}
