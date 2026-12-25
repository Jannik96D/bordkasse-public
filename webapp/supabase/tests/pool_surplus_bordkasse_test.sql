-- pgTAP zu 0068: Überschuss aus der Anzahlung landet in der Bordkasse.
BEGIN;
SELECT plan(22);

INSERT INTO persons(id, display_name) VALUES ('63630000-0000-4000-8000-000000000001', 'Vor'), ('63630000-0000-4000-8000-000000000002', 'Alt'), ('63630000-0000-4000-8000-000000000003', 'Neu');
INSERT INTO trips(id, name, start_date, end_date, skipper_id)
  VALUES ('63630000-0000-4000-8000-000000000010', 'pgTAP Überschuss', '2026-05-01', '2026-05-10', '63630000-0000-4000-8000-000000000001');
INSERT INTO trip_members(trip_id, person_id) VALUES ('63630000-0000-4000-8000-000000000010', '63630000-0000-4000-8000-000000000001'), ('63630000-0000-4000-8000-000000000010', '63630000-0000-4000-8000-000000000002'), ('63630000-0000-4000-8000-000000000010', '63630000-0000-4000-8000-000000000003');
INSERT INTO prepayment_plan(trip_id, split_method, total_amount, advancer_person_id)
  VALUES ('63630000-0000-4000-8000-000000000010', 'gleichmaessig', 900, '63630000-0000-4000-8000-000000000001');
INSERT INTO prepayment_tranches(id, trip_id, label, due_date, percent, sort_order)
  VALUES ('63630000-0000-4000-8000-000000000020', '63630000-0000-4000-8000-000000000010', 'Endzahlung', '2026-04-01', 100, 0);
INSERT INTO prepayment_obligations(trip_id, person_id, total_amount)
  VALUES ('63630000-0000-4000-8000-000000000010', '63630000-0000-4000-8000-000000000001', 300), ('63630000-0000-4000-8000-000000000010', '63630000-0000-4000-8000-000000000002', 300), ('63630000-0000-4000-8000-000000000010', '63630000-0000-4000-8000-000000000003', 300);
-- B hatte vor dem Zuwachs 450 gezahlt, C meldet nur.
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, tranche_id, confirmed_at)
  VALUES ('63630000-0000-4000-8000-000000000010', 'credit', '2026-03-01', 'B', 450, '63630000-0000-4000-8000-000000000002', '63630000-0000-4000-8000-000000000001', '63630000-0000-4000-8000-000000000020', now()),
         ('63630000-0000-4000-8000-000000000010', 'credit', '2026-03-01', 'C', 999, '63630000-0000-4000-8000-000000000003', '63630000-0000-4000-8000-000000000001', '63630000-0000-4000-8000-000000000020', NULL);

CREATE FUNCTION pg_temp.bal(p uuid) RETURNS numeric AS $$
  SELECT COALESCE((SELECT balance FROM v_balances_bordkasse_only WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND person_id = p), 0)
$$ LANGUAGE sql;

SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000002'), 150.00, 'Überzahlte Person bekommt den Überschuss');
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000001'), -150.00, 'Vorstreckende Person schuldet ihn');
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000003'), 0::numeric, 'Unbestätigte Meldung zählt nicht');
SELECT is((SELECT amount FROM simplify_debts('63630000-0000-4000-8000-000000000010')), 150.00, 'Schuldenplan enthält die Verrechnung');

-- Mit späteren Ausgaben verrechnet: B trägt 50 von 150 € (A zahlt).
INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type)
  VALUES ('63630000-0000-4000-8000-000000000010', 'expense', '2026-05-02', 'Essen', 150, '63630000-0000-4000-8000-000000000001', 'equal');
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000002'), 100.00, 'Ausgabe mindert das Guthaben');

UPDATE prepayment_obligations SET total_amount = 450 WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND person_id = '63630000-0000-4000-8000-000000000002';
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000002'), -50.00, 'Kein Überschuss mehr → nur noch Bordkasse');

UPDATE prepayment_obligations SET total_amount = 300 WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND person_id = '63630000-0000-4000-8000-000000000002';
DELETE FROM transactions WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND type = 'expense';

-- Zweite Rate: erst über dem GESAMTEN Anteil entsteht ein Mehrbetrag.
INSERT INTO prepayment_tranches(id, trip_id, label, due_date, percent, sort_order)
  VALUES ('63630000-0000-4000-8000-000000000021', '63630000-0000-4000-8000-000000000010', 'Rest', '2026-04-15', 50, 1);
UPDATE transactions SET amount = 200 WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND credit_from = '63630000-0000-4000-8000-000000000002';
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, tranche_id, confirmed_at, deleted_at)
  VALUES ('63630000-0000-4000-8000-000000000010', 'credit', '2026-03-02', 'B2', 150, '63630000-0000-4000-8000-000000000002', '63630000-0000-4000-8000-000000000001', '63630000-0000-4000-8000-000000000021', now(), NULL),
         ('63630000-0000-4000-8000-000000000010', 'credit', '2026-03-03', 'gelöscht', 500, '63630000-0000-4000-8000-000000000002', '63630000-0000-4000-8000-000000000001', '63630000-0000-4000-8000-000000000021', now(), now());
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000002'), 50.00, 'Über beide Raten summiert, Gelöschtes zählt nicht');

-- Wechsel der vorstreckenden Person: geschuldet wird von der, die das Geld bekam.
UPDATE prepayment_plan SET advancer_person_id = '63630000-0000-4000-8000-000000000003' WHERE trip_id = '63630000-0000-4000-8000-000000000010';
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000001'), -50.00, 'Empfängerin der Zahlung schuldet');

-- Rückzahlung mit Rate gleicht aus.
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, tranche_id, confirmed_at)
  VALUES ('63630000-0000-4000-8000-000000000010', 'credit', '2026-03-04', 'zurück', 50, '63630000-0000-4000-8000-000000000001', '63630000-0000-4000-8000-000000000002', '63630000-0000-4000-8000-000000000021', now());
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000002'), 0::numeric, 'Rückzahlung mit Rate wird abgezogen');

UPDATE transactions SET amount = 0.03 WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND description = 'zurück';
UPDATE transactions SET amount = 100.04 WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND description = 'B2';
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000002'), 0::numeric, 'Wenige Cent sind Rundung');

-- Kontolöschung entfernt die Soll-Zeile: keine Phantom-Schuld.
UPDATE transactions SET amount = 300 WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND description = 'B2';
DELETE FROM prepayment_obligations WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND person_id = '63630000-0000-4000-8000-000000000002';
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000002'), 0::numeric, 'Ohne Soll-Zeile kein Mehrbetrag');

-- Weitere Zahlung (Flug): C zahlt 200, das Soll sinkt auf 120.
INSERT INTO prepayment_items(id, trip_id, label, total_amount, payee_person_id, split_type)
  VALUES ('63630000-0000-4000-8000-000000000030', '63630000-0000-4000-8000-000000000010', 'Flug', 240,
          '63630000-0000-4000-8000-000000000001', 'individuell');
INSERT INTO prepayment_item_obligations(item_id, trip_id, person_id, amount)
  VALUES ('63630000-0000-4000-8000-000000000030', '63630000-0000-4000-8000-000000000010',
          '63630000-0000-4000-8000-000000000003', 120);
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, item_id, confirmed_at)
  VALUES ('63630000-0000-4000-8000-000000000010', 'credit', '2026-03-05', 'Flug C', 200,
          '63630000-0000-4000-8000-000000000003', '63630000-0000-4000-8000-000000000001',
          '63630000-0000-4000-8000-000000000030', now());
SELECT results_eq(
  $$SELECT person_id, advancer_id, amount FROM v_surplus WHERE item_id = '63630000-0000-4000-8000-000000000030'$$,
  $$VALUES ('63630000-0000-4000-8000-000000000003'::uuid, '63630000-0000-4000-8000-000000000001'::uuid, 80.00::numeric)$$,
  'Mehrbetrag der weiteren Zahlung');
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000003'), 80.00, 'steht in der Bordkasse');
UPDATE prepayment_item_obligations SET amount = 0 WHERE item_id = '63630000-0000-4000-8000-000000000030';
SELECT is(pg_temp.bal('63630000-0000-4000-8000-000000000003'), 200.00, 'Soll 0: alles zurück');

-- Rückzahlungen der vorstreckenden Person sind keine eigene Einzahlung.
DELETE FROM transactions WHERE trip_id = '63630000-0000-4000-8000-000000000010';
DELETE FROM prepayment_items WHERE trip_id = '63630000-0000-4000-8000-000000000010';
DELETE FROM prepayment_obligations WHERE trip_id = '63630000-0000-4000-8000-000000000010';
UPDATE prepayment_plan SET advancer_person_id = '63630000-0000-4000-8000-000000000001' WHERE trip_id = '63630000-0000-4000-8000-000000000010';
INSERT INTO prepayment_obligations(trip_id, person_id, total_amount)
  SELECT '63630000-0000-4000-8000-000000000010', ('63630000-0000-4000-8000-00000000000' || n)::uuid, 50 FROM generate_series(1, 3) n;
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, tranche_id, confirmed_at)
  SELECT '63630000-0000-4000-8000-000000000010', 'credit', d::date, 'x', a,
         ('63630000-0000-4000-8000-00000000000' || f)::uuid, ('63630000-0000-4000-8000-00000000000' || t)::uuid,
         '63630000-0000-4000-8000-000000000021', now()
  FROM (VALUES ('2026-03-01', 50, 1, 1), ('2026-03-02', 150, 2, 1), ('2026-03-02', 150, 3, 1),
               ('2026-03-03', 100, 1, 2), ('2026-03-04', 100, 1, 3)) v(d, a, f, t);
SELECT is_empty(
  $$SELECT person_id FROM v_surplus WHERE trip_id = '63630000-0000-4000-8000-000000000010'$$,
  'Alles zurückgezahlt: kein Mehrbetrag, auch nicht bei der vorstreckenden Person');

SELECT is((SELECT count(*) FROM v_pool_credits
            WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND is_refund), 2::bigint,
  'v_pool_credits markiert genau die beiden Rückzahlungen');
SELECT ok(NOT has_table_privilege('anon', 'v_pool_credits', 'SELECT'), 'anon liest v_pool_credits nicht');

-- Einzahlung nach der Rückzahlung neu erfasst (später datiert): Richtung bleibt.
UPDATE transactions SET date = '2026-03-09'
  WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND credit_from = '63630000-0000-4000-8000-000000000003';
UPDATE transactions SET amount = 60
  WHERE trip_id = '63630000-0000-4000-8000-000000000010' AND credit_to = '63630000-0000-4000-8000-000000000003';
SELECT results_eq(
  $$SELECT person_id, amount FROM v_surplus WHERE trip_id = '63630000-0000-4000-8000-000000000010'$$,
  $$VALUES ('63630000-0000-4000-8000-000000000003'::uuid, 40.00::numeric)$$,
  'Teil-Rückzahlung vor der Einzahlung: Überschuss bleibt');

-- Person 2 zahlt an 1, danach streckt 2 vor: bleibt eine Einzahlung.
DELETE FROM transactions WHERE trip_id = '63630000-0000-4000-8000-000000000010';
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, tranche_id, confirmed_at)
  VALUES ('63630000-0000-4000-8000-000000000010', 'credit', '2026-03-01', 'früh', 500, '63630000-0000-4000-8000-000000000002', '63630000-0000-4000-8000-000000000001', '63630000-0000-4000-8000-000000000021', now());
UPDATE prepayment_plan SET advancer_person_id = '63630000-0000-4000-8000-000000000002' WHERE trip_id = '63630000-0000-4000-8000-000000000010';
SELECT is((SELECT is_refund FROM v_pool_credits WHERE trip_id = '63630000-0000-4000-8000-000000000010'), FALSE,
  'Einzahlung vor dem Wechsel der vorstreckenden Person ist keine Rückzahlung');
-- 3 hatte an 1 gezahlt, 2 (streckt jetzt vor) erstattet: Rückzahlung.
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, tranche_id, confirmed_at)
  VALUES ('63630000-0000-4000-8000-000000000010', 'credit', '2026-03-02', 'drei', 90, '63630000-0000-4000-8000-000000000003', '63630000-0000-4000-8000-000000000001', '63630000-0000-4000-8000-000000000021', now()),
         ('63630000-0000-4000-8000-000000000010', 'credit', '2026-03-03', 'erstattet', 40, '63630000-0000-4000-8000-000000000002', '63630000-0000-4000-8000-000000000003', '63630000-0000-4000-8000-000000000021', now());
SELECT is((SELECT is_refund FROM v_pool_credits WHERE amount = 40 AND trip_id = '63630000-0000-4000-8000-000000000010'), TRUE,
  'Erstattung durch die neue vorstreckende Person zählt als Rückzahlung');

-- RLS wirkt durch die View hindurch.
INSERT INTO auth.users(id) VALUES ('63630000-0000-4000-8000-0000000000a1'), ('63630000-0000-4000-8000-0000000000a2');
UPDATE persons SET auth_user_id = '63630000-0000-4000-8000-0000000000a1' WHERE id = '63630000-0000-4000-8000-000000000003';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"63630000-0000-4000-8000-0000000000a1","role":"authenticated"}';
SELECT is((SELECT count(*) FROM v_pool_credits WHERE trip_id = '63630000-0000-4000-8000-000000000010'), 3::bigint, 'Crew liest v_pool_credits');
SET LOCAL request.jwt.claims = '{"sub":"63630000-0000-4000-8000-0000000000a2","role":"authenticated"}';
SELECT is((SELECT count(*) FROM v_pool_credits WHERE trip_id = '63630000-0000-4000-8000-000000000010'), 0::bigint, 'Fremde sehen nichts');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
