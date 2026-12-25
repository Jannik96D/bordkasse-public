-- ═══════════════════════════════════════════════════════════════════════
-- 0069 — Wiederherstellen, Zahlungsdaten, Schulden-Erinnerung
--
-- Additiv: die alte App kennt die neuen Spalten/die Tabelle nicht und läuft
-- unverändert weiter. Die NEUE App braucht sie (Löschen einer Buchung schreibt
-- `deleted_pool`) → vor dem App-Redeploy einspielen, danach
-- `NOTIFY pgrst, 'reload schema';`.
-- Test: supabase/tests/crew_komfort_test.sql
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. Gelöschte Buchungen wiederherstellen ─────────────────────────────
-- Zu welchem Topf gehörte die Buchung beim Löschen? Wird danach die Rate
-- gelöscht, nullt der FK `tranche_id`, und eine Anbieter-Überweisung käme als
-- gewöhnliche Bordkasse-Ausgabe zurück. NULL = nicht wiederherstellbar
-- (vor 0069 gelöscht oder über Ablehnen/Entfernen einer Einzahlung).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS deleted_pool TEXT;
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS tx_deleted_pool;
ALTER TABLE transactions ADD CONSTRAINT tx_deleted_pool
  CHECK (deleted_pool IS NULL OR deleted_pool IN ('bordkasse', 'tranche', 'item'));

-- ── 2. Zahlungsdaten (Wero / IBAN / PayPal) ────────────────────────────────────
-- Eigene Tabelle statt Spalten in persons_private: dort darf der Skipper die
-- Zeilen seiner Crew lesen, eine IBAN geht ihn nichts an. Kein Direktzugriff;
-- die App zeigt die Daten nur der Person selbst und denen, die ihr nach der
-- Abrechnung Geld schulden.
-- FK auf persons_private mit CASCADE: admin_delete_person_data löscht die
-- persons_private-Zeile (die persons-Zeile bleibt anonymisiert stehen) und
-- nimmt die Zahlungsdaten damit automatisch mit.
-- Der Inhalt ist verschlüsselt (lib/payments/seal.ts), der Schlüssel liegt nur
-- in der App: Backups und Datenbankzugriffe zeigen keine IBAN. Gelöscht wird,
-- sobald nach der Abrechnung alle gezahlt haben (lib/payments/retention.ts).
CREATE TABLE IF NOT EXISTS person_payment_details (
  person_id  UUID PRIMARY KEY REFERENCES persons_private(person_id) ON DELETE CASCADE,
  sealed     TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Gürtel gegen versehentlichen Klartext.
  CONSTRAINT ppd_sealed CHECK (sealed ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$')
);
ALTER TABLE person_payment_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON person_payment_details FROM PUBLIC, anon, authenticated;
GRANT ALL ON person_payment_details TO service_role;

-- ── 3. Einmalige Erinnerung an offene Schulden ──────────────────────────
-- Dedup je Törn statt je Person: keine Personendaten, die der Purge räumen
-- müsste.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS debt_reminded_at TIMESTAMPTZ;
