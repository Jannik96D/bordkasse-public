// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pngFile, qrFileName, saveImage } from "@/lib/payments/save-image";

const file = new File(["x"], "ueberweisung-anna.png", { type: "image/png" });
let clicked: { download: string; href: string }[] = [];
const device = (touch: boolean, share?: () => Promise<void>) => {
  vi.stubGlobal("matchMedia", () => ({ matches: touch }));
  Object.assign(navigator, { canShare: share ? () => true : undefined, share });
};
beforeEach(() => {
  clicked = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ download: this.download, href: this.href });
  });
  URL.createObjectURL = () => "blob:x";
});
afterEach(() => vi.unstubAllGlobals());

it("macht aus der data:-URL eine unveränderte PNG-Datei", async () => {
  const bytes = [0x89, 0x50, 0x4e, 0x47, 0, 255];
  const f = pngFile(`data:image/png;base64,${Buffer.from(bytes).toString("base64")}`, "a.png");
  expect(f.type).toBe("image/png");
  expect([...new Uint8Array(await f.arrayBuffer())]).toEqual(bytes);
});

it.each([["Anna", "ueberweisung-anna.png"], ["Jörg-Übel 2", "ueberweisung-joerg-uebel-2.png"], ["../../x", "ueberweisung-x.png"], ["🙂", "ueberweisung.png"]])(
  "Dateiname für %s", (name, out) => expect(qrFileName(name)).toBe(out));

describe("saveImage", () => {
  it("Rechner: lädt herunter", async () => {
    device(false, vi.fn());
    expect(await saveImage(file)).toBe(true);
    expect(clicked).toEqual([{ download: "ueberweisung-anna.png", href: "blob:x" }]);
  });
  it("Handy: öffnet das Teilen-Menü statt eines Downloads", async () => {
    const share = vi.fn(async () => {});
    device(true, share);
    expect(await saveImage(file)).toBe(true);
    expect(share).toHaveBeenCalledWith({ files: [file] });
    expect(clicked).toEqual([]);
  });
  it("Abbrechen im Teilen-Menü ist kein Fehler und kein Download", async () => {
    device(true, async () => { throw Object.assign(new Error(), { name: "AbortError" }); });
    expect(await saveImage(file)).toBe(false);
    expect(clicked).toEqual([]);
  });
  it("Teilen nicht möglich: Download", async () => {
    device(true, async () => { throw new Error("NotAllowed"); });
    expect(await saveImage(file)).toBe(true);
    expect(clicked).toHaveLength(1);
  });
});
