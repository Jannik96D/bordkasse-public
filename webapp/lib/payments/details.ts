/**
 * Zahlungsdaten einer Person (Tabelle person_payment_details, 0069): Prüfung,
 * Anzeige und die Texte für Überweisung und QR-Code. Rein, ohne DB/Browser.
 */

export interface PaymentDetails {
  accountHolder: string | null;
  /** Ohne Leerzeichen, Großbuchstaben. */
  iban: string | null;
  paypalHandle: string | null;
  /** Handynummer (+49…) oder E-Mail-Adresse. */
  weroId: string | null;
}

/** Leerzeichen raus, groß. Leer → null. */
export function normalizeIban(raw: string): string | null {
  const v = raw.replace(/[\s\u00a0-]/g, "").toUpperCase();
  return v || null;
}

/** Aufbau und Prüfsumme (ISO 13616, mod 97) — fängt Tippfehler und Zahlendreher. */
export function isValidIban(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith("DE") && iban.length !== 22) return false;
  let rest = 0;
  for (const ch of iban.slice(4) + iban.slice(0, 4)) {
    const digits = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1;
}

/** „DE89 3704 0044 0532 0130 00" */
export function formatIban(iban: string): string {
  return iban.replace(/(.{4})(?=.)/g, "$1 ");
}

/**
 * Nimmt „annaA", „@annaA" oder einen PayPal.Me-Link. undefined = ungültig,
 * null = leer. Gespeichert wird nur der Name, nie eine fremde URL.
 */
export function normalizePaypal(raw: string): string | null | undefined {
  const v = raw.trim();
  if (!v) return null;
  // Geteilte Links tragen oft Parameter (?country.x=DE…): nur bei einer
  // PayPal-Adresse abschneiden, sonst bleibt das Fragezeichen ein Fehler.
  const m = /^(?:(?:https?:\/\/)?(?:www\.)?(?:paypal\.me|paypal\.com\/paypalme)\/([A-Za-z0-9]{1,20})\/?(?:[?#].*)?|@?([A-Za-z0-9]{1,20}))$/i.exec(v);
  return m ? (m[1] ?? m[2]) : undefined;
}

/**
 * Wero findet Personen über Handynummer oder E-Mail-Adresse. Nummern werden
 * international gespeichert. +49 ergänzt die App nur bei eindeutig deutschen
 * Mobilnummern (015/016/017): eine französische „06 …" oder belgische „0470 …"
 * würde sonst still zur Nummer einer fremden Person. Alles andere braucht die
 * Ländervorwahl. undefined = ungültig, null = leer.
 */
export function normalizeWero(raw: string): string | null | undefined {
  // Unsichtbare Richtungszeichen kommen beim Kopieren aus den Kontakten mit.
  const v = raw.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069]/g, "").trim();
  if (!v) return null;
  if (v.includes("@")) {
    const mail = v.replace(/^mailto:/i, "").toLowerCase();
    return mail.length <= 254 && /^[^\s@:]+@[^\s@]+\.[^\s@]+$/.test(mail) ? mail : undefined;
  }
  let n = v.replace(/[\s\u00a0()/.\u2010-\u2015-]/g, "").replace(/^00/, "+");
  if (/^01[567]\d{8,9}$/.test(n)) n = `+49${n.slice(1)}`;
  n = n.replace(/^\+490/, "+49"); // „+49 (0)151 …"
  if (n.startsWith("+49")) return /^\+491[567]\d{8,9}$/.test(n) ? n : undefined;
  return /^\+[1-9]\d{7,14}$/.test(n) ? n : undefined;
}

export function paypalUrl(handle: string, amount: number): string {
  return `https://paypal.me/${encodeURIComponent(handle)}/${amount.toFixed(2)}EUR`;
}

/** Zeilenumbrüche würden im QR-Code ein weiteres Feld beginnen. */
const oneLine = (s: string, max: number) =>
  // eslint-disable-next-line no-control-regex
  [...s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim()].slice(0, max).join("").trim();

/** Verwendungszweck: Törn und zahlende Person, damit die Zahlung zuordenbar ist. */
export function paymentReference(tripName: string, payerName: string): string {
  return oneLine(`${oneLine(tripName, 90)}, ${oneLine(payerName, 40)}`, 140);
}

/**
 * Inhalt eines GiroCodes (EPC069-12, Version 002, SCT). null, wenn IBAN oder
 * Kontoinhaber fehlt oder der Betrag außerhalb des erlaubten Bereichs liegt.
 */
export function epcPayload(details: PaymentDetails, amount: number, reference: string): string | null {
  if (!details.iban || !details.accountHolder) return null;
  if (!(amount >= 0.01 && amount <= 999_999_999.99)) return null;
  return [
    "BCD",
    "002",
    "1", // UTF-8
    "SCT",
    "", // BIC: ab Version 002 im EWR nicht nötig
    oneLine(details.accountHolder, 70),
    details.iban,
    `EUR${amount.toFixed(2)}`,
    "", // Zweck-Code
    "", // strukturierte Referenz
    oneLine(reference, 140),
  ].join("\n");
}

/** Der eigene Wero-Kontakt aus dem Anzahlungsplan; "" für alle außer der vorstreckenden Person. */
export function planWeroOf(
  plan: { advancer_person_id: string | null; wero_id: string | null } | null | undefined,
  tripSkipperId: string | null | undefined,
  personId: string | null | undefined,
): string {
  if (!plan || !personId || (plan.advancer_person_id ?? tripSkipperId) !== personId) return "";
  return plan.wero_id?.trim() ?? "";
}
