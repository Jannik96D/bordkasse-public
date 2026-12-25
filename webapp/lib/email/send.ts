/**
 * Schickt transaktionale Mails über den konfigurierten SMTP-Server.
 *
 * Nutzt nodemailer + denselben SMTP, der bereits für Supabase-Auth-Mails
 * angebunden ist (Magic-Link). Credentials kommen aus den Env-Vars der
 * App-Ressource, NICHT aus Supabase — die App spricht den Mailserver
 * direkt an.
 *
 * Pflicht-Env-Vars:
 *   SMTP_HOST       z. B. mail.example.com
 *   SMTP_PORT       587 (STARTTLS) oder 465 (SSL)
 *   SMTP_USER       z. B. bordkasse@dieter.ms
 *   SMTP_PASS       Passwort / App-Token
 *   MAIL_FROM       z. B. "Bordkasse <bordkasse@dieter.ms>"
 *
 * Optional:
 *   MAIL_REPLY_TO   Antwortadresse (z. B. ein echtes, gelesenes Postfach des
 *                   Betreibers). Wird allen Mails ohne eigenes `replyTo`
 *                   mitgegeben. Antworten auf eine Mail sind ein positives
 *                   Reputationssignal und geben der Crew einen Rückweg;
 *                   fehlt die Variable, wird kein Reply-To-Header gesetzt.
 *
 * Einzelversand (`sendMail`) öffnet einen Transport pro Aufruf — stabil und
 * einfach. Für BATCHES an eine ganze Crew (Abrechnung, Schuld-Benachrichtigung)
 * gibt es `sendMails`: EIN gepoolter Transport mit begrenzten, wieder-
 * verwendeten Verbindungen, der alle Mails NEBENLÄUFIG verschickt statt N
 * sequenzieller TCP+TLS+AUTH-Handshakes (bei 12 Crew: ~Sekunden statt viele
 * Sekunden Block). Der Pool wird pro Aufruf erstellt und wieder geschlossen →
 * serverless-sicher (kein modul-globaler, hängender Transport).
 */

import nodemailer from "nodemailer";
import { safeMailErrorMessage } from "@/lib/errors";

export type SendResult =
  | { ok: true; id: string }
  | {
      ok: false;
      error: string;
      /** nodemailer-Fehlercode (z. B. "ETIMEDOUT", "EAUTH") — ohne Adressen, für Cron-JSON. */
      code?: string;
      /** SMTP-Antwortcode (z. B. 550), falls vorhanden. */
      responseCode?: number;
    };

/** Optionale Timeouts NUR für den jeweiligen Aufruf (andere Mails unberührt). */
export type SendOptions = { connectionTimeoutMs?: number; socketTimeoutMs?: number; greetingTimeoutMs?: number };
/** Eingebettetes Bild; `cid` wird im HTML als `cid:<…>` referenziert. */
export type MailAttachment = { filename: string; content: Buffer; cid: string; contentType: string };
export type MailMessage = {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  attachments?: MailAttachment[];
};

const FROM_DEFAULT = process.env.MAIL_FROM ?? "Bordkasse <bordkasse@example.com>";
/** Leere/Whitespace-Variable (Docker-ARG!) zählt als nicht gesetzt. */
function defaultReplyTo(): string | undefined {
  const v = process.env.MAIL_REPLY_TO?.trim();
  return v ? v : undefined;
}
const NOT_CONFIGURED = "Mail-Versand nicht konfiguriert (SMTP_HOST/PORT/USER/PASS fehlen).";

/** SMTP-Grundkonfiguration aus den Env-Vars; null, wenn unvollständig. */
function smtpConfig(): { host: string; port: number; secure: boolean; auth: { user: string; pass: string } } | null {
  const host = process.env.SMTP_HOST;
  const portRaw = process.env.SMTP_PORT;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !portRaw || !user || !pass) return null;
  const port = Number(portRaw);
  // Port 465 = implizites SSL, 587 = STARTTLS, alles andere → kein SSL.
  return { host, port, secure: port === 465, auth: { user, pass } };
}

function toSendResult(err: unknown): SendResult {
  const e = (err ?? {}) as { code?: unknown; responseCode?: unknown };
  // Nur Codes loggen — das nodemailer-Fehlerobjekt (und oft auch seine
  // Message) kann Empfängeradressen enthalten (keine PII in Logs).
  console.error("[bordkasse:mail] Versand fehlgeschlagen", { code: e.code, responseCode: e.responseCode });
  return {
    ok: false,
    // Slice 11: nie err.message — nodemailer nennt dort meist die Empfängeradresse.
    error: safeMailErrorMessage({
      code: typeof e.code === "string" ? e.code : undefined,
      responseCode: typeof e.responseCode === "number" ? e.responseCode : undefined,
    }),
    ...(typeof e.code === "string" ? { code: e.code } : {}),
    ...(typeof e.responseCode === "number" ? { responseCode: e.responseCode } : {}),
  };
}

export async function sendMail(
  { to, subject, html, text, replyTo, attachments }: MailMessage,
  opts: SendOptions = {},
): Promise<SendResult> {
  const cfg = smtpConfig();
  if (!cfg) return { ok: false, error: NOT_CONFIGURED };

  // Timeouts nur, wenn der Aufrufer sie setzt — sonst nodemailer-Defaults
  // (unverändertes Verhalten für alle bestehenden Mails).
  const transporter = nodemailer.createTransport({
    ...cfg,
    ...(opts.connectionTimeoutMs !== undefined ? { connectionTimeout: opts.connectionTimeoutMs } : {}),
    ...(opts.greetingTimeoutMs !== undefined ? { greetingTimeout: opts.greetingTimeoutMs } : {}),
    ...(opts.socketTimeoutMs !== undefined ? { socketTimeout: opts.socketTimeoutMs } : {}),
  });
  try {
    const info = await transporter.sendMail({ from: FROM_DEFAULT, to, subject, html, text, replyTo: replyTo ?? defaultReplyTo(), ...(attachments ? { attachments } : {}) });
    return { ok: true, id: info.messageId };
  } catch (err) {
    return toSendResult(err);
  } finally {
    transporter.close();
  }
}

/**
 * Versendet mehrere Mails über EINEN gepoolten Transport, nebenläufig
 * (bounded via maxConnections). Ergebnis-Array in EINGABE-Reihenfolge — der
 * Aufrufer aggregiert sent/failed selbst. Wirft nie (jede Mail liefert ihr
 * eigenes SendResult). Leere Liste → leeres Array.
 */
export async function sendMails(messages: MailMessage[], opts: SendOptions = {}): Promise<SendResult[]> {
  if (messages.length === 0) return [];
  const cfg = smtpConfig();
  if (!cfg) return messages.map(() => ({ ok: false, error: NOT_CONFIGURED }));

  const transporter = nodemailer.createTransport({
    ...cfg,
    ...(opts.connectionTimeoutMs !== undefined ? { connectionTimeout: opts.connectionTimeoutMs } : {}),
    ...(opts.greetingTimeoutMs !== undefined ? { greetingTimeout: opts.greetingTimeoutMs } : {}),
    ...(opts.socketTimeoutMs !== undefined ? { socketTimeout: opts.socketTimeoutMs } : {}),
    pool: true,
    maxConnections: 5, // schont den Mailserver (keine 12 gleichzeitigen Verbindungen)
    maxMessages: 100,
  });
  try {
    return await Promise.all(
      messages.map(async (m): Promise<SendResult> => {
        try {
          const info = await transporter.sendMail({ from: FROM_DEFAULT, ...m, replyTo: m.replyTo ?? defaultReplyTo() });
          return { ok: true, id: info.messageId };
        } catch (err) {
          return toSendResult(err);
        }
      }),
    );
  } finally {
    transporter.close();
  }
}
