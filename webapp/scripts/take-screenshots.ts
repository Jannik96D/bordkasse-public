/**
 * Screenshots für die /about-Seite.
 * Loggt sich als skipper@example.com via Magic-Link (Mailpit) ein
 * und klickt die wichtigsten Screens durch.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * RUNBOOK — erprobter, stabiler Weg (gegen Production-Server, NICHT Dev!)
 * ═══════════════════════════════════════════════════════════════════════
 *
 * WARUM Production-Server statt `pnpm dev`:
 *   Turbopack-Dev kompiliert Routen erst beim ersten Aufruf (lazy). Playwright
 *   trifft die Route bevor sie kompiliert ist → 30s-`load`-Timeout, und unter
 *   gleichzeitiger Last (frisch gestartetes colima+supabase+dev) kann der Mac
 *   einfrieren. `next start` serviert vorkompilierte Seiten → CPU-arm, sofort,
 *   keine Timeouts. Das ist der Weg, der zuverlässig durchläuft.
 *
 * REGELN (so vermeide ich Hänger/Absturz):
 *   1. Schritte 1–4 als JE EIGENES, abgeschlossenes Kommando ausführen
 *      (nicht fusionieren) — colima, supabase, seed, build sind je eine
 *      bounded CPU-Spitze, danach wieder ruhig.
 *   2. NUR Schritt 5 fusionieren (Server-Start + Vorwärmen + Shoot in einem
 *      Bash-Kommando), weil der Prod-Server leicht ist UND als Kind-Prozess
 *      des Shoot-Kommandos leben muss (Background-Server überlebt Turns nicht).
 *   3. KEIN Background-Polling-Loop über mehrere Turns, KEIN `|| echo` das
 *      Fehler maskiert, KEIN Retry-Loop. Bei Fehler: stoppen + Log berichten.
 *   4. Code-Auslieferung (commit/push) IMMER von der Screenshot-Erzeugung
 *      entkoppeln — Screenshots dürfen nie das Pushen von grünem Code blocken.
 *
 * SCHRITTE:
 *   1) colima start                 # Docker-VM; verify: `docker info`
 *   2) supabase start               # + blockieren bis API 200:
 *        for i in $(seq 1 50); do curl -sf http://127.0.0.1:54321/rest/v1/ -o /dev/null && break || sleep 3; done
 *   3) ./scripts/seed-demo.sh       # DB reset + Auth-User via Admin-API + seed_demo.sql
 *   4) pnpm build                   # Production-Build (einmalige Spitze)
 *   5) Server + Vorwärmen + Shoot in EINEM Kommando:
 *        pnpm start >/tmp/start.log 2>&1 &
 *        SRV=$!
 *        for i in $(seq 1 20); do curl -sf http://localhost:3000/ -o /dev/null && break || sleep 3; done
 *        for r in / /login /about; do curl -sf "http://localhost:3000$r" -o /dev/null; done   # vorwärmen
 *        npx tsx scripts/take-screenshots.ts; RC=$?
 *        kill $SRV
 *
 * SELEKTIVER RE-RUN: `SHOTS=12-gutschrift,18-toern-fortschritt npx tsx
 *   scripts/take-screenshots.ts` nimmt NUR die gelisteten Shots neu auf
 *   (Navigation läuft komplett, übrige WebP bleiben unangetastet).
 *
 * Hinweise:
 *   - Login läuft über Mailpit (lokaler Magic-Link, Template
 *     public/email/magic-link.html → /auth/confirm, token_hash-Flow wie Prod).
 *     Der Link aus der Mail wird auf den Host von BASE_URL umgeschrieben;
 *     fehlt das Login-Intent-Cookie (Secure-Cookie über http), füllt das
 *     Skript das Feld „Für welche E-Mail-Adresse gilt dieser Link?".
 *   - seed-demo.sh legt
 *     Anna (skipper@) + Clara (clara@) via Admin-API an und verknüpft
 *     persons.auth_user_id (direkte auth.users-INSERTs sind unzuverlässig).
 *   - `public/about/00-about-preview.webp` ist gitignored (Meta-Vorschau).
 *   - 21 WebP-Dateien werden geschrieben; rc=0 + „Alle Screenshots … abgelegt".
 */
import { chromium, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";
const MAILPIT_URL = "http://127.0.0.1:54324";
const SKIPPER_EMAIL = "skipper@example.com";   // Anna (Skipper + Admin)
const CREW_EMAIL = "clara@example.com";        // Clara (reguläres Crew-Member)
const OUT_DIR = resolve(__dirname, "../public/about");

async function fetchMagicLink(email: string): Promise<string> {
  // Mailpit-API: letzte Mail an die angegebene Adresse holen
  const url = new URL(`${MAILPIT_URL}/api/v1/search`);
  url.searchParams.set("query", `to:"${email}"`);
  url.searchParams.set("limit", "1");
  const res = await fetch(url.toString());
  if (!res.ok) throw new Error(`Mailpit search failed: ${res.status}`);
  const data = (await res.json()) as { messages: Array<{ ID: string }> };
  const id = data.messages[0]?.ID;
  if (!id) throw new Error(`Keine Magic-Link-Mail in Mailpit gefunden (to: ${email})`);

  const msgRes = await fetch(`${MAILPIT_URL}/api/v1/message/${id}`);
  const msg = (await msgRes.json()) as { Text?: string; HTML?: string };
  const body = msg.HTML ?? msg.Text ?? "";

  // Lokales Template = public/email/magic-link.html (token_hash-Flow wie Prod):
  // http://127.0.0.1:3000/auth/confirm?token_hash=…&type=email&email=…
  const match = body.match(/https?:\/\/[^\s"<>]+\/auth\/confirm\?[^\s"<>]+/);
  if (!match) {
    // Ältere lokale Container kennen die eigene Mailvorlage nicht (Standardmail
    // ohne /auth/confirm): denselben Link direkt erzeugen.
    console.log("  ↳ Eigene Mailvorlage fehlt lokal → Link über die Admin-API");
    const { hashed_token } = JSON.parse(await localAdmin("/auth/v1/admin/generate_link", "POST", { type: "magiclink", email }));
    return `${BASE_URL}/auth/confirm?token_hash=${hashed_token}&type=email&email=${encodeURIComponent(email)}`;
  }
  return decodeEntities(match[0]);
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * Nur für 21-zahlungsdaten: Zahlungsdaten gibt es erst nach der Abrechnung, der
 * Demo-Törn läuft aber noch. Setzt den Zeitpunkt direkt in der LOKALEN
 * Datenbank; verweigert jede andere Adresse.
 */
async function markTripSettled(tripId: string, settledAt: string | null) {
  await localAdmin(`/rest/v1/trips?id=eq.${tripId}`, "PATCH", {
    settlement_announced_at: settledAt,
    settlement_mail_sent_at: settledAt,
  });
}

/** Service-Role-Aufruf, ausschließlich gegen das lokale Supabase. */
async function localAdmin(path: string, method: string, body: unknown): Promise<string> {
  const env = Object.fromEntries(
    readFileSync(resolve(__dirname, "../.env.local"), "utf8")
      .split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
  );
  const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL);
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("Nur gegen lokales Supabase");
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const res = await fetch(`${url.origin}${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path.split("?")[0]}: ${res.status}`);
  return res.text();
}

async function clearMailpit() {
  await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: "DELETE" });
}

// Optionaler Allowlist-Filter: `SHOTS=12-gutschrift,17-…` nimmt NUR die
// genannten Shots neu auf (selektiver Re-Run). Die übrige Navigation läuft
// trotzdem komplett (Logins + Trip-Lookup sind Voraussetzung), aber die
// nicht-gelisteten WebP bleiben unangetastet. Leer = alle Shots.
const SHOT_ALLOWLIST = (process.env.SHOTS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

async function shot(page: Page, name: string) {
  if (SHOT_ALLOWLIST.length > 0 && !SHOT_ALLOWLIST.includes(name)) {
    console.log(`  ⤫ ${name}.webp (übersprungen)`);
    return;
  }
  // Playwright kann nur PNG/JPEG; wir nehmen den PNG-Buffer und schreiben
  // ihn als WebP raus (~65 % kleiner, von der /about-Seite referenziert).
  const buf = await page.screenshot({ fullPage: false });
  const path = resolve(OUT_DIR, `${name}.webp`);
  await sharp(buf).webp({ quality: 80, effort: 6 }).toFile(path);
  console.log(`  ✔ ${name}.webp`);
}

async function hideDevArtifacts(page: Page) {
  // Next.js DevTools-Indicator + Mailpit-Hinweis erscheinen nur in
  // `pnpm dev`, nicht in Production — fürs Screenshot raus.
  await page.addStyleTag({
    content: `
      nextjs-portal,
      [data-nextjs-dev-tools-button],
      [data-next-mark],
      #__next-build-watcher,
      #__next-prerender-indicator,
      [data-nextjs-toast],
      [data-nextjs-dialog-overlay] { display: none !important; }
    `,
  }).catch(() => {});
  await page.evaluate(() => {
    document.querySelectorAll("p, a").forEach((el) => {
      if (el.textContent?.includes("Mailpit")) {
        const p = el.closest("p");
        if (p) (p as HTMLElement).style.display = "none";
      }
    });
  }).catch(() => {});
}

async function waitForLoad(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  // Server Components rendern asynchron — kurze visuelle Pause
  await page.waitForTimeout(400);
  await hideDevArtifacts(page);
  await page.waitForTimeout(200);
}

/**
 * Komplett-Login per Magic-Link für eine beliebige E-Mail-Adresse.
 * - klickt sich durchs /login-Formular (setzt das Login-Intent-Cookie),
 * - holt den frischen /auth/confirm-Link aus Mailpit (vorher leeren),
 * - schreibt ihn auf den Host von BASE_URL um (die Mail nennt 127.0.0.1,
 *   das Intent-Cookie hängt aber am Host, über den /login lief),
 * - auf der Bestätigungsseite: Ein-Klick-Modus („Jetzt einloggen"), sonst
 *   (Intent-Cookie fehlt, z. B. Secure-Cookie über http nicht gespeichert)
 *   das Feld „Für welche E-Mail-Adresse gilt dieser Link?" mit der
 *   Login-Adresse füllen und absenden,
 * - landet final auf "/" als eingeloggter User.
 */
async function loginAs(page: Page, email: string) {
  console.log(`→ Login als ${email}`);
  await clearMailpit();
  await page.goto(`${BASE_URL}/login`);
  await waitForLoad(page);
  await page.locator('input[type="email"]').fill(email);
  await page.getByRole("button", { name: /Magic-Link anfordern/i }).click();
  await page.waitForTimeout(2000);

  const mailLink = new URL(await fetchMagicLink(email));
  const confirmUrl = new URL(`${mailLink.pathname}${mailLink.search}`, BASE_URL);
  console.log(`  ↳ Magic-Link: ${confirmUrl.pathname}`);
  await page.goto(confirmUrl.toString());
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});

  const typed = page.locator("#typed_email");
  if ((await typed.count()) > 0) {
    console.log("  ↳ Kein Login-Intent-Cookie → Adresse eintippen");
    await typed.fill(email);
  }
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith("/auth/"), { timeout: 20_000 }),
    page.getByRole("button", { name: /Jetzt einloggen/i }).click(),
  ]);
  if (new URL(page.url()).pathname === "/login") {
    throw new Error(`Login als ${email} fehlgeschlagen (auf /login gelandet)`);
  }

  await page.goto(BASE_URL);
  await waitForLoad(page);
  const heading = await page.locator("h1").first().textContent().catch(() => "");
  console.log(`  ↳ Eingeloggt als ${email}, H1 = "${heading}"`);
}

/** Logout über Profil-Seite — danach ist die Session sicher gekappt. */
async function logout(page: Page, context: { clearCookies: () => Promise<void> }) {
  // Schnellster Weg: alle Cookies wegwerfen. Supabase-SSR-Cookies + sb-*-auth-token
  // werden damit ungültig, beim nächsten Request wirft der Server uns auf /login.
  await context.clearCookies();
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  // --lang=de-DE ist nötig, damit native <input type="date"> im deutschen
  // DD.MM.YYYY-Format rendern. Die `locale`-Option in newContext steuert nur
  // navigator.language + Accept-Language, nicht den Date-Picker-Formatter.
  // PW_CHROMIUM_PATH: optional, falls die von Playwright erwartete Browser-Version nicht installiert ist (vorhandenen Chromium nutzen).
  const browser = await chromium.launch({ args: ["--lang=de-DE"], executablePath: process.env.PW_CHROMIUM_PATH || undefined });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  const page = await context.newPage();

  console.log("→ Welcome-Screen (ausgeloggt)");
  await page.goto(BASE_URL);
  await waitForLoad(page);
  await shot(page, "01-welcome");

  console.log("→ Login-Formular");
  await page.goto(`${BASE_URL}/login`);
  await waitForLoad(page);
  await shot(page, "02-login");

  await loginAs(page, SKIPPER_EMAIL);

  console.log("→ Trips-Übersicht (eingeloggt)");
  // Den PWA-Installations-Hinweis hier ausblenden: er steht schon prominent
  // auf dem Welcome-Screenshot (01) und würde in der Törn-Übersicht nur von
  // den eigentlichen Inhalten ablenken.
  await page.evaluate(() => {
    document.querySelectorAll('aside[role="note"]').forEach((el) => {
      if (/installier/i.test(el.textContent ?? "")) {
        (el as HTMLElement).style.display = "none";
      }
    });
    // DSGVO-Überfällig-Markierung ausblenden: der Vorjahres-Törn liegt > 30 Tage
    // zurück → der rote Retention-Hinweis (Skipper/Admin) würde sonst die
    // Törn-Liste dominieren. Nur fürs Marketing-Bild raus, nicht aus den Daten:
    // (1) Top-Alert-Banner, (2) roter Rahmen der betroffenen Törn-Karte,
    // (3) „DSGVO-Frist abgelaufen: Bitte löschen"-Zeile auf der Karte.
    document.querySelectorAll('[role="alert"]').forEach((el) => {
      if (/DSGVO-Frist/i.test(el.textContent ?? "")) {
        (el as HTMLElement).style.display = "none";
      }
    });
    document.querySelectorAll('a[href^="/trips/"]').forEach((a) => {
      const el = a as HTMLElement;
      if (el.className.includes("border-danger")) {
        el.className =
          "block rounded-md border border-rule bg-paper p-4 transition-colors hover:border-primary/40 hover:bg-navy-light/20";
      }
    });
    document.querySelectorAll("p").forEach((p) => {
      if (/DSGVO-Frist abgelaufen/i.test(p.textContent ?? "")) {
        (p as HTMLElement).style.display = "none";
      }
    });
  });
  await page.waitForTimeout(150);
  await shot(page, "03-trips");

  // Aus der Trip-Liste die Demo-Trips per Namen heraussuchen:
  // - „Ostseetörn {laufendes Jahr}" (aktuell, läuft) → Buchungs-Demo, Screenshots 05–13
  // - „Korsika {Folgejahr}" (zukünftig, Charter) → Übersicht + Anzahlung + Fortschritt (04, 15–18)
  // („Kroatien {Vorjahr}" = vergangener Törn, erscheint nur in der Törn-Liste 03)
  // Namen-Jahre sind dynamisch (seed_demo.sql aus CURRENT_DATE) → Lookup per Präfix.
  const tripsByName = await page.locator('a[href^="/trips/"]').evaluateAll((els) =>
    els
      .map((el) => ({
        href: (el as HTMLAnchorElement).getAttribute("href") ?? "",
        text: el.textContent ?? "",
      }))
      .filter((t) => /^\/trips\/[0-9a-f-]{36}$/.test(t.href)),
  );
  const findTripId = (needle: string): string => {
    const hit = tripsByName.find((t) => t.text.includes(needle));
    if (!hit) {
      throw new Error(
        `Trip „${needle}" nicht in Liste. Gefunden: ${JSON.stringify(tripsByName.map((t) => t.text.trim().slice(0, 40)))}`,
      );
    }
    return hit.href.replace("/trips/", "");
  };
  const tripId = findTripId("Ostseetörn");
  const tripCharterId = findTripId("Korsika");
  console.log(`  ↳ Ostseetörn (aktuell): ${tripId}`);
  console.log(`  ↳ Korsika (Charter): ${tripCharterId}`);

  // Hinweis: Screenshot „04-trip-overview" (Startseite des Törns) wird bewusst
  // aus der CREW-Sicht (Clara, reguläres Mitglied) aufgenommen — siehe
  // Clara-Block weiter unten. So zeigt die /about-Seite die Übersicht OHNE die
  // skipper-only Karte „Dein Törn im Überblick" (die separat als Screenshot 18
  // erscheint). Bewusst der Korsika-Törn (Zukunft, läuft noch nicht), damit
  // kein verfrühter „Törn vorbei — Abrechnung verschicken"-Banner auftaucht;
  // der Settlement-Banner wird stattdessen im Schulden-Screenshot (08) gezeigt.

  console.log("→ Buchungs-Liste");
  await page.goto(`${BASE_URL}/trips/${tripId}/transactions`);
  await waitForLoad(page);
  await shot(page, "05-buchungen");

  console.log("→ Neue Buchung (Aufteilungslogiken)");
  await page.goto(`${BASE_URL}/trips/${tripId}/transactions/new`);
  await waitForLoad(page);
  // Beispiel-Daten in das Formular eintippen
  await page.locator('input[name="description"]').fill("Lebensmittel Albert Heijn").catch(() => {});
  await page.locator('input[name="amount"]').fill("64,30").catch(() => {});
  await page.waitForTimeout(300);
  // Live-Vorschau „Wer zahlt wie viel?" aufklappen + in den Viewport scrollen,
  // damit der Screenshot die Pro-Person-Aufschlüsselung tatsächlich zeigt
  // (im UI default eingeklappt, sitzt am Ende des langen Formulars).
  await page
    .locator("details > summary", { hasText: "Wer zahlt wie viel" })
    .click()
    .catch(() => {});
  await page
    .locator('details:has(summary:has-text("Wer zahlt wie viel"))')
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await page.waitForTimeout(300);
  await shot(page, "06-buchung-neu");

  console.log("→ Buchung in Fremdwährung");
  await page.goto(`${BASE_URL}/trips/${tripId}/transactions/new`);
  await waitForLoad(page);
  // Fremdwährungs-Buchung: Währung wählen, Fremdbetrag + Kurs eintragen — zeigt
  // Währungswähler, Wechselkurs und die „Ergibt X €"-Umrechnung.
  await page.locator('input[name="description"]').fill("Restaurant Bergen").catch(() => {});
  await page.locator("#currency_select").selectOption("NOK").catch(() => {});
  await page.locator('input[name="amount"]').fill("480,00").catch(() => {});
  // Kurs deterministisch setzen (unabhängig vom Live-Abruf), damit der Screenshot
  // immer „Ergibt 40,80 €" zeigt.
  await page.locator("#exchange_rate_input").fill("0,085").catch(() => {});
  await page.waitForTimeout(300);
  // Kurs-Feld zentrieren → „Ergibt X €" darunter bleibt sichtbar, Währung darüber.
  await page.locator("#exchange_rate_input").scrollIntoViewIfNeeded().catch(() => {});
  await page.evaluate(() => window.scrollBy(0, 60));
  // Maus in die Ecke → kein ⓘ-Tooltip bleibt offen und verdeckt den Kurs.
  await page.mouse.move(5, 5).catch(() => {});
  await page.waitForTimeout(250);
  await shot(page, "19-fremdwaehrung");

  console.log("→ Bilanz");
  await page.goto(`${BASE_URL}/trips/${tripId}/balance`);
  await waitForLoad(page);
  await shot(page, "07-bilanz");

  console.log("→ Schulden");
  await page.goto(`${BASE_URL}/trips/${tripId}/debts`);
  await waitForLoad(page);
  await shot(page, "08-schulden");

  console.log("→ Statistik");
  await page.goto(`${BASE_URL}/trips/${tripId}/stats`);
  await waitForLoad(page);
  await shot(page, "09-statistik");

  console.log("→ Crew-Verwaltung (Settings)");
  await page.goto(`${BASE_URL}/trips/${tripId}/settings`);
  await waitForLoad(page);
  await shot(page, "10-crew");

  console.log("→ Kategorien (Settings — nach unten gescrollt)");
  // gleiche Seite, Kategorien sind weiter unten
  await page.evaluate(() => {
    const h = Array.from(document.querySelectorAll("h2, h3")).find((el) =>
      el.textContent?.toLowerCase().includes("kategor"),
    );
    h?.scrollIntoView({ block: "start" });
  });
  await page.waitForTimeout(400);
  await shot(page, "11-kategorien");

  console.log("→ Gutschrift");
  await page.goto(`${BASE_URL}/trips/${tripId}/transactions/new`);
  await waitForLoad(page);
  // Segmented Control: zweiter Button = Gutschrift
  await page.getByRole("button", { name: "Gutschrift", exact: true }).click();
  await page.waitForTimeout(400);
  await shot(page, "12-gutschrift");

  console.log("→ Offline-Banner");
  await page.goto(`${BASE_URL}/trips/${tripId}/transactions`);
  await waitForLoad(page);
  // Browser-offline-Mode aktivieren
  await context.setOffline(true);
  // navigator.onLine-Event triggern
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.waitForTimeout(1500);
  await shot(page, "13-offline");
  await context.setOffline(false);

  console.log("→ DSGVO-Auszug (Datenschutz, Abschnitt 5)");
  await page.goto(`${BASE_URL}/datenschutz`);
  await waitForLoad(page);
  await page.evaluate(() => {
    const h = Array.from(document.querySelectorAll("h2")).find((el) =>
      el.textContent?.includes("Speicherdauer"),
    );
    h?.scrollIntoView({ block: "start" });
  });
  await page.waitForTimeout(400);
  await shot(page, "14-dsgvo");

  // ────────────────────────────────────────────────────────────────────
  // Anzahlungs-Modul (Korsika {Folgejahr} — zukünftiger Charter)
  //   15-anzahlung-setup    Wizard Step 2 (Tranchen-Editor)
  //   16-anzahlung-matrix   Personenliste mit Charter-Block + Meldung + Vorstrecker-Zeile
  //   20-weitere-zahlungen  Karte „Flüge“ (weitere Zahlung) mit Personenliste
  //   17-anzahlung-crew-self  Crew-Self-View (als Clara, nicht-Skipper)
  // ────────────────────────────────────────────────────────────────────

  console.log("→ Anzahlungs-Wizard (Step 1 mit Kojen + Vorstrecker)");
  await page.goto(`${BASE_URL}/trips/${tripCharterId}/prepayments/setup`);
  await waitForLoad(page);
  // Wir zeigen Step 1 mit Kojen-Editor + Vorstrecker-Auswahl. Step 2
  // wäre der Tranchen-Editor, lässt sich aber nicht direkt anspringen
  // (nur via setState nach erfolgreichem Server-Save) — und ein Click
  // hier sendet sonst das ganze Plan-Payload nochmal an den Server. Step 1
  // erklärt das Konzept ohnehin am besten: Aufteilungs-Methode, Kojen,
  // Vorstrecker. Wir scrollen zur Kojen-Sektion, weil das der
  // visuell interessanteste Teil ist.
  await page.evaluate(() => {
    const h = Array.from(document.querySelectorAll("label, h2, h3")).find((el) =>
      (el.textContent ?? "").toLowerCase().includes("kojen"),
    );
    h?.scrollIntoView({ block: "start" });
  });
  await page.waitForTimeout(400);
  await shot(page, "15-anzahlung-setup");

  console.log("→ Anzahlungsplan (Personenliste: Meldung + Status je Person)");
  await page.goto(`${BASE_URL}/trips/${tripCharterId}/prepayments`);
  await waitForLoad(page);
  // Die Karte beginnt mit Kopf + Fortschritt; spannend ist die Personenliste.
  // Wir scrollen so, dass „Noch an Anbieter zu überweisen" bzw. der Banner
  // „Meldung wartet" oben steht und die ersten Personenzeilen darunter folgen.
  await page.evaluate(() => {
    const el =
      Array.from(document.querySelectorAll("p")).find((p) => /Noch an Anbieter zu überweisen/i.test(p.textContent ?? ""))
        ?.parentElement ?? null;
    el?.scrollIntoView({ block: "start" });
    window.scrollBy(0, -70); // Platz für den Header
  });
  await page.waitForTimeout(400);
  await shot(page, "16-anzahlung-matrix");

  // Damit die Crew-Ansicht (17) „So zahlst du an Anna“ zeigt. Braucht wie
  // 21-zahlungsdaten PAYMENT_DETAILS_KEY in der Umgebung des Servers.
  await page.getByRole("button", { name: "Zahlungsdaten freigeben" }).click();
  await page.locator("#pay-wero").fill("0151 12345678");
  await page.getByRole("button", { name: /^Für .+ freigeben$/ }).click();
  await page.getByText("Deine Zahlungsdaten sind für").waitFor({ timeout: 15_000 });

  console.log("→ Weitere Zahlungen (Karte „Flüge“, Skipper-Sicht)");
  await page.evaluate(() => {
    // Karte „Flüge“ (nicht die Sektions-Überschrift) nach oben: Kopf, Fortschritt, Personenliste.
    const card = Array.from(document.querySelectorAll("article h3")).find((h) => /Flüge/.test(h.textContent ?? ""))?.closest("article");
    card?.scrollIntoView({ block: "start" });
    window.scrollBy(0, -70);
  });
  await page.waitForTimeout(400);
  await shot(page, "20-weitere-zahlungen");

  console.log("→ Crew-Self-View — Re-Login als Clara");
  await logout(page, context);
  await loginAs(page, CREW_EMAIL);

  // Startseite des Törns aus CREW-Sicht: reguläre Crewmitglieder sehen die
  // Karte „Dein Törn im Überblick" NICHT (Skipper/Co-Skipper/Admin-only). Die
  // Übersicht bleibt damit auf Header + Schnellzugriff-Kacheln beschränkt —
  // genau das soll die /about-Seite für „Startseite des Törns" zeigen.
  console.log("→ Startseite des Törns (Crew-Ansicht, ohne Törn-Fortschritt-Karte)");
  await page.goto(`${BASE_URL}/trips/${tripCharterId}`);
  await waitForLoad(page);
  // PWA-Installations-Hinweis ausblenden (steht schon auf dem Welcome-Screenshot).
  await page.evaluate(() => {
    document.querySelectorAll('aside[role="note"]').forEach((el) => {
      if (/installier/i.test(el.textContent ?? "")) {
        (el as HTMLElement).style.display = "none";
      }
    });
  });
  await page.waitForTimeout(150);
  await shot(page, "04-trip-overview");

  console.log("→ Crew-Self-View — Anzahlungen");
  await page.goto(`${BASE_URL}/trips/${tripCharterId}/prepayments`);
  await waitForLoad(page);
  await shot(page, "17-anzahlung-crew-self");

  // Zurück zum Skipper, damit der finale About-Preview-Screenshot vom
  // eingeloggten Standardzustand kommt.
  await logout(page, context);
  await loginAs(page, SKIPPER_EMAIL);

  console.log("→ Törn-Fortschritt-Karte (Skipper, unter Schnellzugriff)");
  await page.goto(`${BASE_URL}/trips/${tripCharterId}`);
  await waitForLoad(page);
  // Die Karte „Dein Törn im Überblick“ sitzt unter dem Schnellzugriff-Fold —
  // erst in den Viewport scrollen, dann schießen.
  await page.evaluate(() => {
    const h = Array.from(document.querySelectorAll("h2")).find((el) =>
      el.textContent?.includes("Dein Törn im Überblick"),
    );
    h?.closest("section")?.scrollIntoView({ block: "start" });
  });
  await page.waitForTimeout(400);
  await hideDevArtifacts(page);
  await shot(page, "18-toern-fortschritt");

  // Zum Schluss, weil dafür der laufende Törn kurz als abgerechnet gilt.
  // Braucht PAYMENT_DETAILS_KEY (≥ 32 Zeichen) in der Umgebung des Servers.
  console.log("→ Zahlungsdaten (Anna gibt frei, Clara sieht sie)");
  await markTripSettled(tripId, new Date().toISOString());
  await page.goto(`${BASE_URL}/trips/${tripId}/debts`);
  await waitForLoad(page);
  await page.getByRole("button", { name: "Zahlungsdaten freigeben" }).click();
  await page.locator("#pay-wero").fill("0151 12345678");
  await page.locator("#pay-iban").fill("DE89 3704 0044 0532 0130 00"); // offizielles Beispiel
  await page.locator("#pay-account_holder").fill("Anna Beispiel");
  await page.getByRole("button", { name: /^Für .* freigeben$/ }).click();
  await page.getByText("Deine Zahlungsdaten sind für").waitFor({ timeout: 15_000 });
  await logout(page, context);
  await loginAs(page, CREW_EMAIL);
  await page.goto(`${BASE_URL}/trips/${tripId}/debts`);
  await waitForLoad(page);
  await page.locator("summary", { hasText: "So zahlst du an" }).click();
  await page.locator('img[alt^="QR-Code"]').waitFor({ timeout: 15_000 });
  await page.evaluate(() => {
    document.querySelector("main details")?.scrollIntoView({ block: "start" });
    window.scrollBy(0, -130); // Platz für Header und Namenszeile
  });
  await page.waitForTimeout(400);
  await shot(page, "21-zahlungsdaten");
  await markTripSettled(tripId, null);

  console.log("→ /about-Seite selbst (Preview)");
  await page.goto(`${BASE_URL}/about`);
  await waitForLoad(page);
  await shot(page, "00-about-preview");

  await browser.close();
  console.log("\n✓ Alle Screenshots in webapp/public/about/ abgelegt.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
