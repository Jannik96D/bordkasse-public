import "server-only";
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { PaymentDetails } from "./details";

/**
 * Zahlungsdaten liegen nur verschlüsselt in der Datenbank (AES-256-GCM). Der
 * Schlüssel steckt allein in der App-Umgebung: ein gestohlenes Datenbank-Backup
 * oder ein Lesezugriff auf die Datenbank verrät weder IBAN noch Handynummer.
 * Gegen jemanden, der den App-Server selbst übernimmt, schützt das nicht.
 *
 * Abgeleitet aus SUPABASE_SERVICE_ROLE_KEY (ohnehin Pflicht, nur Runtime), wie
 * beim Login-Intent-Cookie. Wird er gewechselt, sind gespeicherte Angaben
 * unlesbar und müssen neu eingegeben werden; bei Daten, die nach jeder
 * Abrechnung gelöscht werden, ist das vertretbar.
 */
function key(): Buffer | null {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return null;
  return createHmac("sha256", secret).update("bordkasse:payment-details:v1").digest();
}

/** null, wenn kein Schlüssel da ist (dann nicht speichern statt im Klartext). */
export function sealPaymentDetails(personId: string, details: PaymentDetails): string | null {
  const k = key();
  if (!k) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  // Bindet den Inhalt an die Person: eine umkopierte Zeile lässt sich nicht öffnen.
  cipher.setAAD(Buffer.from(personId));
  const body = Buffer.concat([cipher.update(JSON.stringify(details), "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), body].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

/** null, wenn der Inhalt fehlt, verändert wurde oder zu einem anderen Schlüssel gehört. */
export function openPaymentDetails(personId: string, sealed: string): PaymentDetails | null {
  const k = key();
  const [version, iv, tag, body] = sealed.split(".");
  if (!k || version !== "v1" || !iv || !tag || !body) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(personId));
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
