import "server-only";
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { PaymentDetails } from "./details";

/**
 * Zahlungsdaten liegen nur verschlüsselt in der Datenbank (AES-256-GCM). Der
 * Schlüssel `PAYMENT_DETAILS_KEY` steht allein in der App-Umgebung (nur
 * Runtime): ein gestohlenes Backup oder ein Lesezugriff auf die Datenbank
 * verrät weder IBAN noch Handynummer. Gegen jemanden, der den App-Server selbst
 * übernimmt, schützt das nicht.
 *
 * Bewusst NICHT aus SUPABASE_SERVICE_ROLE_KEY abgeleitet: den kann nachbauen,
 * wer das JWT-Secret kennt, und das liegt in der Umgebung der Datenbank.
 *
 * Fehlt der Schlüssel oder ist er zu kurz, ist die Funktion aus (nie Klartext).
 */
function key(): Buffer | null {
  const secret = process.env.PAYMENT_DETAILS_KEY?.trim();
  if (!secret || secret.length < 32) return null;
  return createHmac("sha256", secret).update("bordkasse:payment-details:v1").digest();
}

export function paymentDetailsEnabled(): boolean {
  return key() !== null;
}

/** `context` = `<Törn>:<Person>`: eine umkopierte Zeile lässt sich nicht öffnen. */
export function sealPaymentDetails(context: string, details: PaymentDetails): string | null {
  const k = key();
  if (!k) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(JSON.stringify(details), "utf8"), cipher.final()]);
  return ["v1", ...[iv, cipher.getAuthTag(), body].map((p) => p.toString("base64url"))].join(".");
}

/** null, wenn der Inhalt verändert wurde oder zu einem anderen Schlüssel gehört. */
export function openPaymentDetails(context: string, sealed: string): PaymentDetails | null {
  const k = key();
  const [version, iv, tag, body] = sealed.split(".");
  if (!k || version !== "v1" || !iv || !tag || !body) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    const json = Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
    const d = JSON.parse(json) as Partial<PaymentDetails>;
    return {
      accountHolder: d.accountHolder ?? null,
      iban: d.iban ?? null,
      paypalHandle: d.paypalHandle ?? null,
      weroId: d.weroId ?? null,
    };
  } catch {
    return null;
  }
}
