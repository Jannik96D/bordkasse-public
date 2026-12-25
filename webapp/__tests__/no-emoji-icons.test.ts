import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Emoji und Sonderzeichen als Icon sehen auf jedem Gerät anders aus. Erlaubt
// sind Pfeile im Fließtext und Browser-Menüzeichen in Installationshinweisen.
const SYMBOLS = /[\u231A-\u23FF\u25A0-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]/u;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

describe("Oberfläche ohne Emoji-Icons", () => {
  it("nutzt lucide-Icons statt Emoji und Sonderzeichen", () => {
    const hits = ["app", "components", "lib/prepayments/item-ui.ts"]
      .flatMap((p) => (p.endsWith(".ts") ? [p] : files(p)))
      .flatMap((f) =>
        readFileSync(f, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ""))
          .split("\n")
          .flatMap((l, i) => (SYMBOLS.test(l.replace(/(^|\s)\/\/.*/, "")) ? [`${f}:${i + 1}`] : [])),
      );
    expect(hits).toEqual([]);
  });
});
