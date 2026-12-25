-- Endgültiges Löschen eines abgerechneten Törns (deleteTrip in
-- lib/actions/trips.ts): purge_trip_data(force) + DELETE FROM trips.
-- Danach darf weder in den Buchungen noch in der Statistik etwas übrig sein,
-- und Personen ohne Login, die nur hier Crew waren, sind samt E-Mail weg.
BEGIN;
SELECT plan(12);

INSERT INTO persons(id, display_name) VALUES
  ('70700000-0000-4000-8000-000000000001', 'Anna'),
  ('70700000-0000-4000-8000-000000000002', 'Ben');
INSERT INTO persons_private(person_id, email) VALUES
  ('70700000-0000-4000-8000-000000000002', 'ben-70700@example.test');
INSERT INTO trips(id, name, start_date, end_date, skipper_id, settlement_announced_at) VALUES
  ('70700000-0000-4000-8000-0000000000aa', 'Testtörn', CURRENT_DATE - 5, CURRENT_DATE - 1,
   '70700000-0000-4000-8000-000000000001', now()),
  ('70700000-0000-4000-8000-0000000000bb', 'Echter Törn', CURRENT_DATE - 5, CURRENT_DATE - 1,
   '70700000-0000-4000-8000-000000000001', now());
INSERT INTO trip_members(trip_id, person_id) VALUES
  ('70700000-0000-4000-8000-0000000000aa', '70700000-0000-4000-8000-000000000001'),
  ('70700000-0000-4000-8000-0000000000aa', '70700000-0000-4000-8000-000000000002'),
  ('70700000-0000-4000-8000-0000000000bb', '70700000-0000-4000-8000-000000000001');
INSERT INTO trip_categories(id, trip_id, name) VALUES
  ('70700000-0000-4000-8000-0000000000c1', '70700000-0000-4000-8000-0000000000aa', 'Essen');

-- Bordkasse-Ausgabe, dazu eine weitere Zahlung mit Selbstverrechnung.
INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type, category_id) VALUES
  ('70700000-0000-4000-8000-0000000000aa', 'expense', CURRENT_DATE - 3, 'Pizza', 100,
   '70700000-0000-4000-8000-000000000001', 'equal', '70700000-0000-4000-8000-0000000000c1'),
  ('70700000-0000-4000-8000-0000000000bb', 'expense', CURRENT_DATE - 3, 'Echt', 80,
   '70700000-0000-4000-8000-000000000001', 'equal', NULL);
INSERT INTO prepayment_items(id, trip_id, label, total_amount, payee_person_id, split_type) VALUES
  ('70700000-0000-4000-8000-0000000000d1', '70700000-0000-4000-8000-0000000000aa', 'Flug', 50,
   '70700000-0000-4000-8000-000000000001', 'individuell');
INSERT INTO prepayment_item_obligations(item_id, trip_id, person_id, amount) VALUES
  ('70700000-0000-4000-8000-0000000000d1', '70700000-0000-4000-8000-0000000000aa',
   '70700000-0000-4000-8000-000000000001', 50);
INSERT INTO transactions(trip_id, type, date, amount, credit_from, credit_to, item_id, confirmed_at) VALUES
  ('70700000-0000-4000-8000-0000000000aa', 'credit', CURRENT_DATE - 4, 50,
   '70700000-0000-4000-8000-000000000001', '70700000-0000-4000-8000-000000000001',
   '70700000-0000-4000-8000-0000000000d1', now());

SELECT is(purge_trip_data('70700000-0000-4000-8000-0000000000aa', TRUE), 'debts_open',
  'offene Schuld blockt auch das erzwungene Löschen');
SELECT is((SELECT count(*) FROM settle_debt('70700000-0000-4000-8000-0000000000aa',
  '70700000-0000-4000-8000-000000000002', '70700000-0000-4000-8000-000000000001', 50,
  '70700000-0000-4000-8000-000000000001')), 1::bigint, 'Schuld abgehakt');
SELECT is(purge_trip_data('70700000-0000-4000-8000-0000000000aa', TRUE), 'ok', 'Daten geleert');
SELECT isnt_empty($$SELECT 1 FROM trip_statistics WHERE trip_id = '70700000-0000-4000-8000-0000000000aa'$$,
  'Statistik steht vor dem Löschen der Zeile noch');
SELECT lives_ok($$DELETE FROM trips WHERE id = '70700000-0000-4000-8000-0000000000aa'$$,
  'geleerter Törn ist löschbar');

SELECT is_empty($$SELECT 1 FROM trip_statistics WHERE trip_id = '70700000-0000-4000-8000-0000000000aa'$$, 'keine Statistik');
SELECT is_empty($$SELECT 1 FROM transactions WHERE trip_id = '70700000-0000-4000-8000-0000000000aa'$$, 'keine Buchungen');
SELECT is_empty($$SELECT 1 FROM trip_categories WHERE trip_id = '70700000-0000-4000-8000-0000000000aa'$$, 'keine Kategorien');
SELECT is_empty($$SELECT 1 FROM persons_private WHERE person_id = '70700000-0000-4000-8000-000000000002'$$,
  'E-Mail einer nur hier geführten Person ist weg');
SELECT isnt_empty($$SELECT 1 FROM persons WHERE id = '70700000-0000-4000-8000-000000000001'$$,
  'Person aus einem anderen Törn bleibt');
SELECT is((SELECT count(*) FROM transactions WHERE trip_id = '70700000-0000-4000-8000-0000000000bb'), 1::bigint,
  'Buchungen des anderen Törns bleiben');
SELECT isnt_empty($$SELECT 1 FROM trips WHERE id = '70700000-0000-4000-8000-0000000000bb'$$, 'anderer Törn bleibt');

SELECT * FROM finish();
ROLLBACK;
