-- pgTAP zu Migration 0070: Löschung nach 3 Monaten, nur nach Vorwarnung.
BEGIN;
SELECT plan(24);

CREATE FUNCTION pg_temp.today() RETURNS DATE LANGUAGE sql AS $$ SELECT (now() AT TIME ZONE 'UTC')::date $$;
CREATE FUNCTION pg_temp.trip(n INT) RETURNS UUID LANGUAGE sql AS $$
  SELECT ('70700000-0000-4000-8000-0000000000a' || n)::uuid $$;
CREATE FUNCTION pg_temp.del(n INT) RETURNS DATE LANGUAGE sql AS $$
  SELECT retention_delete_on FROM trips WHERE id = pg_temp.trip(n) $$;
CREATE FUNCTION pg_temp.purged(n INT) RETURNS BOOLEAN LANGUAGE sql AS $$
  SELECT retention_purged_at IS NOT NULL FROM trips WHERE id = pg_temp.trip(n) $$;

SELECT is(retention_deadline('2026-09-19', NULL), '2026-12-19'::date, 'ohne Abrechnung zählt das Törnende');
SELECT is(retention_deadline('2026-09-19', '2026-11-05 12:00+00'), '2027-02-05'::date, 'spätere Abrechnung zählt ab Versand');
SELECT is(retention_deadline('2026-09-19', '2026-09-01 12:00+00'), '2026-12-19'::date, 'frühere Abrechnung verkürzt nicht');

INSERT INTO persons(id, display_name) VALUES
  ('70700000-0000-4000-8000-000000000001', 'Frist Skipper'),
  ('70700000-0000-4000-8000-000000000002', 'Frist Crew');
-- 1: lange vorbei, nie abgerechnet · 2: abgerechnet vor 5 Tagen · 3: Frist in 10 Tagen
-- 4: Frist in rund 6 Wochen · 5: wie 1, bleibt ungewarnt
INSERT INTO trips(id, name, start_date, end_date, skipper_id, settlement_announced_at)
SELECT pg_temp.trip(n), 'Frist ' || n, e - 7, e, '70700000-0000-4000-8000-000000000001', a
  FROM (VALUES
    (1, pg_temp.today() - 200, NULL::timestamptz),
    (2, pg_temp.today() - 200, now() - interval '5 days'),
    (3, (pg_temp.today() + 10 - interval '3 months')::date, NULL),
    (4, pg_temp.today() - 45, NULL),
    (5, pg_temp.today() - 200, NULL)) v(n, e, a);
INSERT INTO trip_members(trip_id, person_id)
SELECT pg_temp.trip(n), p FROM generate_series(1, 5) n,
  unnest(ARRAY['70700000-0000-4000-8000-000000000001', '70700000-0000-4000-8000-000000000002']::uuid[]) p;
INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type, created_by)
SELECT pg_temp.trip(n), 'expense', pg_temp.today() - 200, 'Einkauf', 100,
       '70700000-0000-4000-8000-000000000001', 'equal', '70700000-0000-4000-8000-000000000001'
  FROM generate_series(1, 5) n;
-- eine abgehakte Teilzahlung darf die Löschung nicht stören
INSERT INTO settled_debts(trip_id, from_person_id, to_person_id, amount) VALUES
  (pg_temp.trip(1), '70700000-0000-4000-8000-000000000002', '70700000-0000-4000-8000-000000000001', 20);

SELECT is((SELECT delete_on FROM retention_warnings_due() WHERE trip_id = pg_temp.trip(1)),
          pg_temp.today() + 14, 'überfällig: Warnung jetzt, 14 Tage Vorlauf');
SELECT ok(NOT EXISTS (SELECT 1 FROM retention_warnings_due() WHERE trip_id = pg_temp.trip(2)), 'frisch abgerechnet: keine Warnung');
SELECT ok((SELECT delete_on >= pg_temp.today() + 14 FROM retention_warnings_due() WHERE trip_id = pg_temp.trip(3)),
          'Frist in 10 Tagen: trotzdem volle 14 Tage');
SELECT ok(NOT EXISTS (SELECT 1 FROM retention_warnings_due() WHERE trip_id = pg_temp.trip(4)), 'Frist noch weit weg: keine Warnung');

SELECT is((SELECT failed FROM purge_expired_trip_data()), 0, 'Lauf ohne Fehler');
SELECT ok(NOT pg_temp.purged(1), 'ohne Vorwarnung wird nicht gelöscht');

UPDATE trips SET retention_delete_on = pg_temp.today() + 1 WHERE id = pg_temp.trip(1);
SELECT ok(NOT EXISTS (SELECT 1 FROM retention_warnings_due() WHERE trip_id = pg_temp.trip(1)), 'schon gewarnt: keine zweite Mail');
SELECT is((SELECT failed FROM purge_expired_trip_data()), 0, 'Lauf vor dem Löschtag ohne Fehler');
SELECT ok(NOT pg_temp.purged(1), 'vor dem Löschtag wird nicht gelöscht');

UPDATE trips SET retention_delete_on = pg_temp.today() WHERE id = pg_temp.trip(1);
SELECT is(purge_trip_data(pg_temp.trip(1), TRUE), 'debts_open', 'von Hand weiterhin nur ohne offene Schulden');
SELECT is((SELECT failed FROM purge_expired_trip_data()), 0, 'Lauf am Löschtag ohne Fehler');
SELECT ok(pg_temp.purged(1), 'am Löschtag wird trotz offener Schulden gelöscht');
SELECT ok(NOT pg_temp.purged(5), 'andere Törns bleiben');
SELECT is((SELECT count(*) FROM trip_members WHERE trip_id = pg_temp.trip(1)), 0::bigint, 'Crew ist weg');
SELECT is((SELECT count(*) FROM settled_debts WHERE trip_id = pg_temp.trip(1)), 0::bigint, 'Häkchen sind weg');
SELECT ok((SELECT paid_by IS NULL AND amount = 100 FROM transactions WHERE trip_id = pg_temp.trip(1)), 'Buchung bleibt ohne Personenbezug');
SELECT is((SELECT sum(total_amount) FROM trip_statistics WHERE trip_id = pg_temp.trip(1)), 100::numeric, 'Statistik ist gesichert');

-- Abrechnung nach der Warnung: der genannte Tag gilt nicht mehr
UPDATE trips SET retention_delete_on = pg_temp.today() + 14 WHERE id = pg_temp.trip(5);
UPDATE trips SET settlement_announced_at = now() WHERE id = pg_temp.trip(5);
SELECT is(pg_temp.del(5), NULL::date, 'neue Frist setzt den Löschtag zurück');
UPDATE trips SET retention_delete_on = pg_temp.today() WHERE id = pg_temp.trip(5);
SELECT is(pg_temp.del(5), NULL::date, 'ein veralteter Löschtag lässt sich nicht nachträglich eintragen');

SELECT ok(NOT has_function_privilege('authenticated', 'anonymize_trip_data(uuid)', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'anonymize_trip_data(uuid)', 'EXECUTE')
      AND NOT has_function_privilege('authenticated', 'retention_warnings_due()', 'EXECUTE'), 'nur der Server darf das aufrufen');
SELECT ok(has_function_privilege('service_role', 'anonymize_trip_data(uuid)', 'EXECUTE')
      AND has_function_privilege('service_role', 'retention_warnings_due()', 'EXECUTE'), 'service_role darf');

SELECT * FROM finish();
ROLLBACK;
