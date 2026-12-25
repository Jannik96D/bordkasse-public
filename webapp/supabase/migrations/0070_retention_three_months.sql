-- 0070: Automatische Löschung spätestens 3 Monate nach Törnende bzw. nach
-- Versand der Abrechnung, auch wenn noch Schulden offen sind oder nie
-- abgerechnet wurde. Vorher bekommt die Leitung eine Mail mit dem letzten Stand
-- (lib/retention-warnings.ts). Ohne zugestellte Mail bleibt
-- retention_delete_on NULL, und es wird nicht zwangsweise gelöscht.

ALTER TABLE trips ADD COLUMN retention_delete_on DATE;
COMMENT ON COLUMN trips.retention_delete_on IS
  'In der Vorwarn-Mail genannter Löschtag. Gesetzt erst nach zugestellter Mail.';

CREATE FUNCTION retention_deadline(p_end_date DATE, p_announced_at TIMESTAMPTZ)
RETURNS DATE
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT (GREATEST(p_end_date, (p_announced_at AT TIME ZONE 'UTC')::date) + interval '3 months')::date;
$$;

-- Verschiebt sich die Frist nach der Vorwarnung nach hinten (Abrechnung doch noch
-- verschickt, Törnende geändert), gilt der genannte Tag nicht mehr: neu warnen.
-- Greift auch, wenn der Cron den Tag genau währenddessen einträgt.
CREATE FUNCTION trips_reset_stale_delete_on()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.retention_delete_on < retention_deadline(NEW.end_date, NEW.settlement_announced_at) THEN
    NEW.retention_delete_on := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trips_stale_delete_on
  BEFORE UPDATE OF end_date, settlement_announced_at, retention_delete_on ON trips
  FOR EACH ROW EXECUTE FUNCTION trips_reset_stale_delete_on();

-- Törns, deren Leitung jetzt gewarnt werden muss: 14 Tage vor der Frist, bei schon
-- überfälligen sofort, dann mit vollen 14 Tagen Vorlauf.
CREATE FUNCTION retention_warnings_due()
RETURNS TABLE (trip_id UUID, delete_on DATE)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT t.id, GREATEST(d.deadline, d.today + 14)
    FROM trips t
   CROSS JOIN LATERAL (
     SELECT retention_deadline(t.end_date, t.settlement_announced_at) AS deadline,
            (now() AT TIME ZONE 'UTC')::date AS today
   ) d
   WHERE t.retention_purged_at IS NULL
     AND t.retention_delete_on IS NULL
     AND d.deadline <= d.today + 14
   ORDER BY d.deadline, t.id;
$$;

-- Rumpf von purge_trip_data (0061, unverändert), ohne Vorbedingungen.
CREATE FUNCTION anonymize_trip_data(p_trip_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- Aggregate sichern (idempotent). Posten-Ausgaben zählen wie Tranchen-
  -- Ausgaben mit (type='expense').
  INSERT INTO trip_statistics (trip_id, date, category_name, total_amount, alcohol_amount, count)
  SELECT
    t.trip_id,
    t.date,
    COALESCE(c.name, 'Ohne Kategorie') AS category_name,
    SUM(t.amount) AS total_amount,
    SUM(t.alcohol_amount) AS alcohol_amount,
    COUNT(*) AS count
  FROM transactions t
  LEFT JOIN trip_categories c ON c.id = t.category_id
  WHERE t.trip_id = p_trip_id
    AND t.type = 'expense'
    AND t.deleted_at IS NULL
  GROUP BY t.trip_id, t.date, c.name
  ON CONFLICT (trip_id, date, category_name) DO NOTHING;

  INSERT INTO trip_statistics_audience (person_id, trip_id)
  SELECT tm.person_id, tm.trip_id
    FROM trip_members tm
    JOIN persons p ON p.id = tm.person_id
   WHERE tm.trip_id = p_trip_id
     AND p.auth_user_id IS NOT NULL
  ON CONFLICT DO NOTHING;

  -- ⚠️ MUSS VOR dem Löschen der Anzahlungs- und Posten-Tabellen laufen
  -- (siehe 0048): sonst nullt der FK `ON DELETE SET NULL` das `tranche_id`
  -- einer Selbst-Verrechnung und `tx_credit_self` schlägt zu. Nach diesem
  -- UPDATE ist credit_to NULL, der Check also unabhängig erfüllt.
  -- 0058: zusätzlich `item_id = NULL` — der Lösch-Schutz-Trigger auf
  -- prepayment_items blockt sonst (bestätigte Zahlungen hängen dran). Die
  -- Topf-Zuordnung geht damit verloren, genau wie tranche_id über den FK.
  UPDATE transactions
     SET paid_by = NULL,
         credit_from = NULL,
         credit_to = NULL,
         created_by = NULL,
         item_id = NULL,
         description = CASE WHEN type = 'credit' THEN NULL ELSE description END
   WHERE trip_id = p_trip_id;

  DELETE FROM transaction_participants
    WHERE transaction_id IN (SELECT id FROM transactions WHERE trip_id = p_trip_id);
  DELETE FROM settled_debts WHERE trip_id = p_trip_id;

  DELETE FROM prepayment_reminder_log WHERE trip_id = p_trip_id;
  DELETE FROM prepayment_obligations WHERE trip_id = p_trip_id;
  DELETE FROM prepayment_tranches WHERE trip_id = p_trip_id;
  DELETE FROM cabin_types WHERE trip_id = p_trip_id;
  DELETE FROM prepayment_plan WHERE trip_id = p_trip_id;

  -- 0058: Posten-Soll (personenbezogen) + Posten (payee_person_id). Beide
  -- hängen per trip_id-CASCADE an trips, das feuert hier aber nie — die
  -- trips-Zeile wird nur anonymisiert, nicht gelöscht.
  -- 0061: Erinnerungs-Log der Posten (person_id!). Hinge per Composite-FK
  -- auch per CASCADE am Posten, explizit ist es unabhängig davon, ob ein
  -- späterer Umbau den Posten-Delete einmal weglässt.
  DELETE FROM prepayment_item_reminder_log WHERE trip_id = p_trip_id;
  DELETE FROM prepayment_item_obligations WHERE trip_id = p_trip_id;
  DELETE FROM prepayment_items WHERE trip_id = p_trip_id;

  DELETE FROM trip_members WHERE trip_id = p_trip_id;

  DELETE FROM audit_log WHERE trip_id = p_trip_id;

  UPDATE trips
     SET skipper_id = NULL,
         settlement_announced_by = NULL,
         retention_purged_at = now()
   WHERE id = p_trip_id;

  -- Verwaiste Personen nur löschen, wenn sie NIRGENDS mehr referenziert
  -- sind. 0058: auch nicht als Posten-Empfänger (FK RESTRICT — sonst bräche
  -- der ganze Purge ab, wenn eine Ex-Person in einem ANDEREN Törn noch
  -- Empfänger eines Postens ist) und nicht mit Posten-Soll in einem anderen
  -- Törn (FK CASCADE — sonst verschwände dort still ein Soll).
  DELETE FROM persons p
   WHERE p.auth_user_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM trip_members tm WHERE tm.person_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM trips t
                      WHERE t.skipper_id = p.id OR t.settlement_announced_by = p.id)
     AND NOT EXISTS (SELECT 1 FROM transactions tx
                      WHERE tx.paid_by = p.id OR tx.credit_from = p.id
                         OR tx.credit_to = p.id OR tx.created_by = p.id)
     AND NOT EXISTS (SELECT 1 FROM transaction_participants tp WHERE tp.person_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM prepayment_items pi WHERE pi.payee_person_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM prepayment_item_obligations pio WHERE pio.person_id = p.id);

  RETURN 'ok';
END;
$$;

CREATE OR REPLACE FUNCTION purge_trip_data(p_trip_id UUID, p_force BOOLEAN DEFAULT FALSE)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_trip RECORD;
BEGIN
  SELECT id, end_date, settlement_announced_at, retention_purged_at
    INTO v_trip
    FROM trips
   WHERE id = p_trip_id;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_trip.retention_purged_at IS NOT NULL THEN
    RETURN 'already_purged';
  END IF;

  IF NOT p_force THEN
    IF v_trip.end_date >= (now() - interval '30 days')::date THEN
      RETURN 'too_young';
    END IF;
    IF v_trip.settlement_announced_at IS NULL THEN
      RETURN 'no_settlement';
    END IF;
  END IF;

  IF NOT all_debts_settled(p_trip_id) THEN
    RETURN 'debts_open';
  END IF;

  RETURN anonymize_trip_data(p_trip_id);
END;
$$;

-- Wie 0054, zusätzlich Törns, deren angekündigter Löschtag erreicht ist.
CREATE OR REPLACE FUNCTION purge_expired_trip_data()
RETURNS TABLE (purged INTEGER, failed INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  trip_rec RECORD;
  v_purged INTEGER := 0;
  v_failed INTEGER := 0;
  result TEXT;
BEGIN
  FOR trip_rec IN
    SELECT id,
           COALESCE(retention_delete_on <= (now() AT TIME ZONE 'UTC')::date, FALSE) AS expired
      FROM trips
     WHERE retention_purged_at IS NULL
       AND ((end_date < (now() - interval '30 days')::date
             AND settlement_announced_at IS NOT NULL)
            OR retention_delete_on <= (now() AT TIME ZONE 'UTC')::date)
  LOOP
    -- Jeden Törn in einem eigenen Subtransaktions-Block purgen (0042 Q3b):
    -- ein Fehler rollt nur DIESEN Törn zurück, der Lauf geht weiter.
    BEGIN
      IF trip_rec.expired THEN
        -- Gleiche Sperre wie settle_debt, dann neu prüfen: eine währenddessen
        -- verschickte Abrechnung hebt den Löschtag auf.
        PERFORM pg_advisory_xact_lock(hashtextextended(trip_rec.id::text, 63));
        PERFORM 1 FROM trips
          WHERE id = trip_rec.id
            AND retention_purged_at IS NULL
            AND retention_delete_on <= (now() AT TIME ZONE 'UTC')::date
          FOR UPDATE;
        IF NOT FOUND THEN
          CONTINUE;
        END IF;
        result := anonymize_trip_data(trip_rec.id);
      ELSE
        result := purge_trip_data(trip_rec.id, FALSE);
      END IF;
      IF result = 'ok' THEN
        v_purged := v_purged + 1;
      END IF;
      -- 'debts_open' & Co. sind KEIN Fehler: solche Törns landen bewusst
      -- wieder im nächsten Lauf, sobald die Crew abgehakt hat.
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      RAISE WARNING 'purge_trip_data(%) fehlgeschlagen: %', trip_rec.id, SQLERRM;
    END;
  END LOOP;

  -- Audit-Zeilen hart gelöschter Törns (0054, D6), Fehler hier zählen nicht mit.
  BEGIN
    DELETE FROM audit_log
     WHERE trip_id IS NULL
       AND created_at < now() - interval '90 days';
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'audit_log-Bereinigung (trip_id IS NULL, 90 Tage) fehlgeschlagen: %', SQLERRM;
  END;

  purged := v_purged;
  failed := v_failed;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION retention_deadline(DATE, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION trips_reset_stale_delete_on() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION retention_warnings_due() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION anonymize_trip_data(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION retention_deadline(DATE, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION retention_warnings_due() TO service_role;
GRANT EXECUTE ON FUNCTION anonymize_trip_data(UUID) TO service_role;
