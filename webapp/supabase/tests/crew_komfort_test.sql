-- 0069: Zahlungsdaten sind nur für die Service-Role lesbar, nie Klartext, und
-- verschwinden mit Konto, Mitgliedschaft und Törn; deleted_pool kennt drei Töpfe.
BEGIN;
SELECT plan(14);

INSERT INTO persons(id, display_name)
  SELECT ('69690000-0000-4000-8000-00000000000' || n)::uuid, 'P' || n FROM generate_series(1, 3) n;
INSERT INTO persons_private(person_id, email)
  SELECT ('69690000-0000-4000-8000-00000000000' || n)::uuid, 'p' || n || '-0069@example.test' FROM generate_series(1, 3) n;
INSERT INTO trips(id, name, start_date, end_date, skipper_id, settlement_announced_at)
  SELECT ('69690000-0000-4000-8000-0000000000' || n)::uuid, 'T', '2026-06-01', '2026-06-07',
         '69690000-0000-4000-8000-000000000002', now() FROM generate_series(10, 11) n;
INSERT INTO trip_members(trip_id, person_id)
  SELECT ('69690000-0000-4000-8000-0000000000' || t)::uuid, ('69690000-0000-4000-8000-00000000000' || n)::uuid
    FROM generate_series(10, 11) t, generate_series(1, 3) n;
-- Buchung: bei der Kontolöschung bleibt die Mitgliedschaft bestehen.
INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type)
  VALUES ('69690000-0000-4000-8000-000000000010', 'expense', '2026-06-02', 'x', 10, '69690000-0000-4000-8000-000000000001', 'equal');
INSERT INTO trip_payment_details(trip_id, person_id, payer_ids, sealed)
  SELECT ('69690000-0000-4000-8000-0000000000' || t)::uuid, ('69690000-0000-4000-8000-00000000000' || n)::uuid, '{}',
         'v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.abc' FROM generate_series(10, 11) t, generate_series(1, 3) n;
CREATE FUNCTION pg_temp.left_for(n int) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM trip_payment_details WHERE person_id = ('69690000-0000-4000-8000-00000000000' || n)::uuid $f$;

SELECT ok(NOT has_table_privilege('anon', 'trip_payment_details', 'SELECT'), 'anon liest keine Zahlungsdaten');
SELECT ok(NOT has_table_privilege('authenticated', 'trip_payment_details', 'SELECT, INSERT, UPDATE, DELETE'),
  'authenticated hat keinen Direktzugriff');
SELECT ok(has_table_privilege('service_role', 'trip_payment_details', 'SELECT'), 'service_role liest');
SELECT is((SELECT relrowsecurity FROM pg_class WHERE oid = 'trip_payment_details'::regclass), TRUE, 'RLS aktiv');
SELECT is((SELECT count(*) FROM pg_publication_tables WHERE tablename = 'trip_payment_details'), 0::bigint, 'nicht in Realtime');
SELECT throws_ok($$UPDATE trip_payment_details SET purpose = 'x'$$, '23514', NULL, 'nur die zwei bekannten Zwecke');
SELECT throws_ok($$UPDATE trip_payment_details SET sealed = 'DE89370400440532013000'$$, '23514', NULL, 'Klartext wird abgelehnt');

INSERT INTO prepayment_plan(trip_id, split_method, total_amount, wero_id) VALUES ('69690000-0000-4000-8000-000000000010', 'gleichmaessig', 10, '+4915112345678');
SELECT is((SELECT wero_id FROM prepayment_plan WHERE trip_id = '69690000-0000-4000-8000-000000000010'), NULL, 'Klartext-Kontakt landet nie im Plan');
SELECT is(admin_delete_person_data('69690000-0000-4000-8000-000000000001'), 'ok', 'Konto gelöscht');
SELECT is(pg_temp.left_for(1), 0::bigint, 'Kontolöschung nimmt sie mit, auch wenn die Mitgliedschaft bleibt');
DELETE FROM trip_members WHERE person_id = '69690000-0000-4000-8000-000000000003' AND trip_id = '69690000-0000-4000-8000-000000000010';
SELECT is(pg_temp.left_for(3), 1::bigint, 'Verlassen eines Törns löscht nur dessen Daten');
SELECT is(purge_trip_data('69690000-0000-4000-8000-000000000011', TRUE), 'ok', 'Törn gelöscht');
SELECT is(pg_temp.left_for(3), 0::bigint, 'Törn-Löschung nimmt sie mit');

SELECT throws_ok(
  $$INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type, deleted_pool)
    VALUES ('69690000-0000-4000-8000-000000000010', 'expense', '2026-06-02', 'x', 1, '69690000-0000-4000-8000-000000000002', 'equal', 'quatsch')$$,
  '23514', NULL, 'unbekannter Topf abgelehnt');

SELECT * FROM finish();
ROLLBACK;
