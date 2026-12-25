-- ═══════════════════════════════════════════════════════════════════════
-- 0069 — Wiederherstellen, Zahlungsdaten, Schulden-Erinnerung
--
-- Additiv: die alte App kennt die neuen Spalten/die Tabelle nicht und läuft
-- unverändert weiter. Die NEUE App braucht sie (Löschen einer Buchung schreibt
-- `deleted_pool`) → vor dem App-Redeploy einspielen, danach
-- `NOTIFY pgrst, 'reload schema';`.
-- Test: supabase/tests/crew_komfort_test.sql
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. Einmalige Erinnerung an offene Schulden ──────────────────────────
-- Dedup je Törn statt je Person: keine Personendaten, die der Purge räumen
-- müsste. Steht zuerst, damit die Sperren in derselben Reihenfolge kommen wie
-- beim Lesen der Bilanz-Views (trips vor transactions), sonst droht ein Deadlock
-- mit der noch laufenden App.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS debt_reminded_at TIMESTAMPTZ;

-- ── 2. Gelöschte Buchungen wiederherstellen ─────────────────────────────
-- Zu welchem Topf gehörte die Buchung beim Löschen? Wird danach die Rate
-- gelöscht, nullt der FK `tranche_id`, und eine Anbieter-Überweisung käme als
-- gewöhnliche Bordkasse-Ausgabe zurück. NULL = nicht wiederherstellbar
-- (vor 0069 gelöscht oder über Ablehnen/Entfernen einer Einzahlung).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS deleted_pool TEXT;
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS tx_deleted_pool;
ALTER TABLE transactions ADD CONSTRAINT tx_deleted_pool
  CHECK (deleted_pool IS NULL OR deleted_pool IN ('bordkasse', 'tranche', 'item'));

-- ── 3. Zahlungsdaten (Wero / IBAN / PayPal) ─────────────────────────────
-- Je Törn und Person, erst nach der Abrechnung eingegeben. `payer_ids` = für
-- wen die Person sie freigegeben hat (lib/payments/release.ts). Der Inhalt ist
-- verschlüsselt (lib/payments/seal.ts), der Schlüssel liegt nur in der App:
-- Backups und Datenbankzugriffe zeigen keine IBAN. Kein Direktzugriff für
-- Nutzer. Gelöscht wird, sobald alle gezahlt haben (lib/payments/retention.ts).
-- FKs mit CASCADE: Verlassen oder Löschen des Törns (trip_members) und
-- Kontolöschung (persons_private; die Mitgliedschaft kann dabei bestehen
-- bleiben) nehmen die Zeile mit.
CREATE TABLE IF NOT EXISTS trip_payment_details (
  trip_id    UUID NOT NULL,
  person_id  UUID NOT NULL REFERENCES persons_private(person_id) ON DELETE CASCADE,
  -- 'settlement': nach der Abrechnung; 'prepayment': Anzahlung/weitere Zahlungen.
  -- Sichtbar in beiden Fällen nur für payer_ids, solange sie etwas schulden.
  purpose    TEXT NOT NULL DEFAULT 'settlement' CHECK (purpose IN ('settlement', 'prepayment')),
  payer_ids  UUID[] NOT NULL,
  sealed     TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Seit wann niemand der Person mehr etwas schuldet (setzt der Purge-Cron).
  idle_since TIMESTAMPTZ,
  PRIMARY KEY (trip_id, person_id, purpose),
  FOREIGN KEY (trip_id, person_id) REFERENCES trip_members(trip_id, person_id) ON DELETE CASCADE,
  -- Gürtel gegen versehentlichen Klartext.
  CONSTRAINT tpd_sealed CHECK (sealed ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$')
);
ALTER TABLE trip_payment_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON trip_payment_details FROM PUBLIC, anon, authenticated;
GRANT ALL ON trip_payment_details TO service_role;

-- Der Wero-Kontakt im Anzahlungsplan lag im Klartext, lesbar für die ganze Crew.
-- Er wird gelöscht und von der vorstreckenden Person unter „Anzahlungen" neu
-- eingetragen (in SQL lässt er sich nicht verschlüsseln, der Schlüssel liegt nur
-- in der App). Die Spalte bleibt vorerst leer stehen: die alte App liest sie noch.
-- Bis zum neuen Deploy würde sie sie auch wieder füllen; das verhindert der Trigger.
UPDATE prepayment_plan SET wero_id = NULL WHERE wero_id IS NOT NULL;
CREATE OR REPLACE FUNCTION drop_plain_wero() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN NEW.wero_id := NULL; RETURN NEW; END $$;
REVOKE ALL ON FUNCTION drop_plain_wero() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS prepayment_plan_no_wero ON prepayment_plan;
CREATE TRIGGER prepayment_plan_no_wero BEFORE INSERT OR UPDATE ON prepayment_plan
  FOR EACH ROW EXECUTE FUNCTION drop_plain_wero();
COMMENT ON COLUMN prepayment_plan.wero_id IS
  'Seit 0069 unbenutzt und immer NULL. Zahlungsdaten: trip_payment_details (verschlüsselt).';
