-- 0068: abgehakte Zahlungen zählen als echte Zahlung.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(24);

INSERT INTO persons(id, display_name) VALUES
  ('64640000-0000-4000-8000-000000000001', 'Anna'),
  ('64640000-0000-4000-8000-000000000002', 'Ben');
INSERT INTO trips(id, name, start_date, end_date, skipper_id, settlement_announced_at)
  VALUES ('64640000-0000-4000-8000-000000000010', 'T', '2026-06-01', '2026-06-07',
          '64640000-0000-4000-8000-000000000001', now());
INSERT INTO trip_members(trip_id, person_id) VALUES
  ('64640000-0000-4000-8000-000000000010', '64640000-0000-4000-8000-000000000001'),
  ('64640000-0000-4000-8000-000000000010', '64640000-0000-4000-8000-000000000002');
INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type)
  VALUES ('64640000-0000-4000-8000-000000000010', 'expense', '2026-06-02', 'Essen', 100,
          '64640000-0000-4000-8000-000000000001', 'equal');

CREATE FUNCTION pg_temp.settle(numeric) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM settle_debt(
    '64640000-0000-4000-8000-000000000010', '64640000-0000-4000-8000-000000000002',
    '64640000-0000-4000-8000-000000000001', $1, '64640000-0000-4000-8000-000000000002');
$f$;
CREATE FUNCTION pg_temp.bal(uuid) RETURNS numeric LANGUAGE sql AS $f$
  SELECT ROUND(balance, 2) FROM v_balances
  WHERE trip_id = '64640000-0000-4000-8000-000000000010' AND person_id = $1;
$f$;

SELECT is(pg_temp.settle(49), 0::bigint, 'Fremder Betrag wird nicht gebucht');
SELECT is(pg_temp.settle(50), 1::bigint, 'Offene Schuld wird gebucht');
SELECT is(pg_temp.settle(50), 0::bigint, 'Zweiter Klick bucht nicht noch einmal');
SELECT is(pg_temp.bal('64640000-0000-4000-8000-000000000002'), 0.00, 'Gesamtbilanz ausgeglichen');
SELECT ok(all_debts_settled('64640000-0000-4000-8000-000000000010'), 'nichts mehr offen');

-- Neue Ausgabe: derselbe Betrag darf ein zweites Mal gezahlt werden.
INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type)
  VALUES ('64640000-0000-4000-8000-000000000010', 'expense', '2026-06-03', 'Essen 2', 100,
          '64640000-0000-4000-8000-000000000001', 'equal');
SELECT is(pg_temp.settle(50), 1::bigint, 'gleicher Betrag zweimal möglich');

-- Ausgabe fällt weg: die schon geflossene Zahlung kommt zurück.
UPDATE transactions SET deleted_at = now() WHERE description = 'Essen 2';
SELECT results_eq(
  $$SELECT from_person_id, to_person_id, amount FROM simplify_debts('64640000-0000-4000-8000-000000000010')$$,
  $$VALUES ('64640000-0000-4000-8000-000000000001'::uuid, '64640000-0000-4000-8000-000000000002'::uuid, 50.00::numeric(10,2))$$,
  'Zu viel Gezahltes wird zurückgefordert');
SELECT ok(NOT all_debts_settled('64640000-0000-4000-8000-000000000010'), 'wieder offen');

-- Crew bleibt, solange Geld an ihr hängt.
DELETE FROM trip_members WHERE person_id = '64640000-0000-4000-8000-000000000002';
SELECT is((SELECT count(*) FROM trip_members WHERE person_id = '64640000-0000-4000-8000-000000000002'),
  1::bigint, 'Person mit Zahlung wird nicht entfernt');

UPDATE settled_debts SET applies = FALSE WHERE trip_id = '64640000-0000-4000-8000-000000000010';
SELECT is(pg_temp.bal('64640000-0000-4000-8000-000000000002'), -50.00, 'alte Häkchen zählen nicht');
DELETE FROM trip_members WHERE person_id = '64640000-0000-4000-8000-000000000002';
SELECT is((SELECT count(*) FROM trip_members WHERE person_id = '64640000-0000-4000-8000-000000000002'),
  0::bigint, 'ohne zählende Zahlung entfernbar');

SELECT ok(NOT has_function_privilege('authenticated', 'settle_debt(uuid,uuid,uuid,numeric,uuid)', 'execute'),
  'authenticated darf nicht buchen');

-- Törn löschen räumt alles ab.
UPDATE settled_debts SET applies = TRUE WHERE trip_id = '64640000-0000-4000-8000-000000000010';
DELETE FROM trips WHERE id = '64640000-0000-4000-8000-000000000010';
SELECT is((SELECT count(*) FROM trip_members WHERE trip_id = '64640000-0000-4000-8000-000000000010'),
  0::bigint, 'Törn-Löschung wird nicht aufgehalten');

-- Halbe Cents: nach dem Abhaken darf keine 1-Cent-Schuld entstehen.
INSERT INTO persons(id, display_name)
  SELECT ('64650000-0000-4000-8000-00000000000' || i)::uuid, 'P' || i FROM generate_series(1, 6) i;
CREATE FUNCTION pg_temp.p(int) RETURNS uuid LANGUAGE sql AS $f$
  SELECT ('64650000-0000-4000-8000-00000000000' || $1)::uuid $f$;
INSERT INTO trips(id, name, start_date, end_date, skipper_id) VALUES
  ('64650000-0000-4000-8000-000000000010', 'Cent', '2026-06-01', '2026-06-07', pg_temp.p(1)),
  ('64650000-0000-4000-8000-000000000020', 'Plan', '2026-06-01', '2026-06-07', pg_temp.p(1));
INSERT INTO trip_members(trip_id, person_id)
  SELECT '64650000-0000-4000-8000-000000000010'::uuid, pg_temp.p(i) FROM generate_series(1, 2) i
  UNION ALL SELECT '64650000-0000-4000-8000-000000000020'::uuid, pg_temp.p(i) FROM generate_series(1, 6) i;
INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type)
  VALUES ('64650000-0000-4000-8000-000000000010', 'expense', '2026-06-02', 'ungerade', 66.67, pg_temp.p(1), 'equal');
SELECT is((SELECT count(*) FROM settle_debt('64650000-0000-4000-8000-000000000010', pg_temp.p(2), pg_temp.p(1),
  (SELECT amount FROM simplify_debts('64650000-0000-4000-8000-000000000010')), pg_temp.p(2))), 1::bigint, 'halber Cent: gebucht');
SELECT ok(all_debts_settled('64650000-0000-4000-8000-000000000010'), 'halber Cent: nichts mehr offen');

-- Ein Häkchen verändert die Überweisungen der anderen nicht.
-- Salden: P1 -50, P2 -40, P3 -30, P4 +50, P5 +50, P6 +20.
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, confirmed_at)
SELECT '64650000-0000-4000-8000-000000000020'::uuid, 'credit', '2026-06-02', 'x', v.a, pg_temp.p(v.f), pg_temp.p(v.t), now()
FROM (VALUES (4, 1, 50), (5, 2, 40), (6, 3, 20), (5, 3, 10)) v(f, t, a);
CREATE TEMP TABLE before_plan AS SELECT * FROM simplify_debts('64650000-0000-4000-8000-000000000020');
CREATE TEMP TABLE picked AS SELECT * FROM before_plan ORDER BY amount, from_person_id LIMIT 1;
SELECT is((SELECT count(*) FROM picked, LATERAL settle_debt('64650000-0000-4000-8000-000000000020',
  picked.from_person_id, picked.to_person_id, picked.amount, pg_temp.p(1))), 1::bigint, 'eine Überweisung abgehakt');
SELECT set_eq(
  $$SELECT from_person_id, to_person_id, amount FROM simplify_debts('64650000-0000-4000-8000-000000000020')$$,
  $$SELECT from_person_id, to_person_id, amount FROM before_plan EXCEPT SELECT from_person_id, to_person_id, amount FROM picked$$,
  'alle anderen Überweisungen bleiben gleich');

-- Kontolöschung nach abgehakter Rückzahlung: keine Phantomschuld.
INSERT INTO prepayment_plan(trip_id, split_method, total_amount, advancer_person_id)
  VALUES ('64650000-0000-4000-8000-000000000010', 'individuell', 200, pg_temp.p(1));
INSERT INTO prepayment_obligations(trip_id, person_id, total_amount)
  VALUES ('64650000-0000-4000-8000-000000000010', pg_temp.p(2), 100);
INSERT INTO prepayment_tranches(id, trip_id, label, due_date, percent, sort_order)
  VALUES ('64650000-0000-4000-8000-000000000030', '64650000-0000-4000-8000-000000000010', 'E', '2026-05-01', 100, 0);
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, tranche_id, confirmed_at)
  VALUES ('64650000-0000-4000-8000-000000000010', 'credit', '2026-06-03', 'z', 150, pg_temp.p(2), pg_temp.p(1),
          '64650000-0000-4000-8000-000000000030', now());
SELECT is((SELECT count(*) FROM simplify_debts('64650000-0000-4000-8000-000000000010') d,
  LATERAL settle_debt('64650000-0000-4000-8000-000000000010', d.from_person_id, d.to_person_id, d.amount, pg_temp.p(1))),
  1::bigint, 'Rückzahlung abgehakt');
UPDATE trips SET end_date = '2026-06-07' WHERE id = '64650000-0000-4000-8000-000000000010';
SELECT is(admin_delete_person_data(pg_temp.p(2)), 'ok', 'Konto gelöscht');
SELECT ok(all_debts_settled('64650000-0000-4000-8000-000000000010'), 'keine Phantomschuld nach Kontolöschung');

-- Mehrbetrag, der nur mit Ausgaben verrechnet ist (ohne eigenes Häkchen).
INSERT INTO trips(id, name, start_date, end_date, skipper_id)
  VALUES ('64650000-0000-4000-8000-000000000040', 'Netto', '2026-06-01', '2026-06-07', pg_temp.p(1));
INSERT INTO trip_members(trip_id, person_id) VALUES
  ('64650000-0000-4000-8000-000000000040', pg_temp.p(3)), ('64650000-0000-4000-8000-000000000040', pg_temp.p(4));
INSERT INTO prepayment_plan(trip_id, split_method, total_amount, advancer_person_id)
  VALUES ('64650000-0000-4000-8000-000000000040', 'individuell', 100, pg_temp.p(3));
INSERT INTO prepayment_obligations(trip_id, person_id, total_amount)
  VALUES ('64650000-0000-4000-8000-000000000040', pg_temp.p(4), 100);
INSERT INTO prepayment_tranches(id, trip_id, label, due_date, percent, sort_order)
  VALUES ('64650000-0000-4000-8000-000000000050', '64650000-0000-4000-8000-000000000040', 'E', '2026-05-01', 100, 0);
INSERT INTO transactions(trip_id, type, date, description, amount, credit_from, credit_to, tranche_id, confirmed_at)
  VALUES ('64650000-0000-4000-8000-000000000040', 'credit', '2026-06-03', 'z', 150, pg_temp.p(4), pg_temp.p(3),
          '64650000-0000-4000-8000-000000000050', now());
INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type)
  VALUES ('64650000-0000-4000-8000-000000000040', 'expense', '2026-06-02', 'Essen', 100, pg_temp.p(3), 'equal');
SELECT ok(all_debts_settled('64650000-0000-4000-8000-000000000040'), 'mit Ausgaben verrechnet');
SELECT is(admin_delete_person_data(pg_temp.p(4)), 'ok', 'Konto gelöscht (verrechnet)');
SELECT ok(all_debts_settled('64650000-0000-4000-8000-000000000040'), 'bleibt nach Kontolöschung ausgeglichen');

-- Wer nicht in der Anzahlung ist, trägt die Anbieter-Überweisung nicht mit.
UPDATE trip_members SET in_prepayment = FALSE
 WHERE trip_id = '64650000-0000-4000-8000-000000000020' AND person_id = pg_temp.p(6);
INSERT INTO prepayment_tranches(id, trip_id, label, due_date, percent, sort_order)
  VALUES ('64650000-0000-4000-8000-000000000060', '64650000-0000-4000-8000-000000000020', 'E', '2026-05-01', 100, 0);
INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type, tranche_id)
  VALUES ('64650000-0000-4000-8000-000000000020', 'expense', '2026-06-02', 'Charter', 500, pg_temp.p(1), 'equal',
          '64650000-0000-4000-8000-000000000060');
SELECT results_eq(
  $$SELECT COUNT(*) FILTER (WHERE share > 0), MAX(share)::numeric(10,2), SUM(share)::numeric(10,2)
      FROM v_transaction_shares s JOIN transactions t ON t.id = s.transaction_id
     WHERE t.description = 'Charter'$$,
  $$VALUES (5::bigint, 100.00::numeric(10,2), 500.00::numeric(10,2))$$,
  'nur die Zahlenden tragen die Anzahlung');

SELECT * FROM finish();
ROLLBACK;
