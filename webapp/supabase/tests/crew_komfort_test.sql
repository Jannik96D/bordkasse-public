-- 0069: Zahlungsdaten sind nur für die Service-Role lesbar und verschwinden
-- mit der Kontolöschung; deleted_pool kennt nur die drei Töpfe.
BEGIN;
SELECT plan(11);

INSERT INTO persons(id, display_name) VALUES ('69690000-0000-4000-8000-000000000001', 'Anna'), ('69690000-0000-4000-8000-000000000002', 'Ben');
INSERT INTO persons_private(person_id, email) VALUES ('69690000-0000-4000-8000-000000000001', 'anna-0069@example.test');
INSERT INTO person_payment_details(person_id, account_holder, iban, paypal_handle)
  VALUES ('69690000-0000-4000-8000-000000000001', 'Anna A', 'DE89370400440532013000', 'annaA');

SELECT ok(NOT has_table_privilege('anon', 'person_payment_details', 'SELECT'), 'anon liest keine Zahlungsdaten');
SELECT ok(NOT has_table_privilege('authenticated', 'person_payment_details', 'SELECT, INSERT, UPDATE, DELETE'),
  'authenticated hat keinen Direktzugriff');
SELECT ok(has_table_privilege('service_role', 'person_payment_details', 'SELECT'), 'service_role liest');
SELECT is((SELECT relrowsecurity FROM pg_class WHERE oid = 'person_payment_details'::regclass), TRUE, 'RLS aktiv');
SELECT throws_ok(
  $$INSERT INTO person_payment_details(person_id, paypal_handle) VALUES ('69690000-0000-4000-8000-000000000002', 'ben')$$,
  '23503', NULL, 'nur Personen mit Kontodaten');
SELECT throws_ok(
  $$UPDATE person_payment_details SET account_holder = NULL$$, '23514', NULL, 'IBAN braucht einen Kontoinhaber');

SELECT lives_ok($$UPDATE person_payment_details SET wero_id = '+4915112345678'$$, 'Wero-Handynummer');
SELECT throws_ok($$UPDATE person_payment_details SET wero_id = 'keine nummer'$$, '23514', NULL, 'Wero: nur Nummer oder Adresse');

SELECT is(admin_delete_person_data('69690000-0000-4000-8000-000000000001'), 'ok', 'Konto gelöscht');
SELECT is((SELECT count(*) FROM person_payment_details WHERE person_id = '69690000-0000-4000-8000-000000000001'),
  0::bigint, 'Zahlungsdaten sind mit weg');

INSERT INTO trips(id, name, start_date, end_date, skipper_id)
  VALUES ('69690000-0000-4000-8000-000000000010', 'T', '2026-06-01', '2026-06-07', '69690000-0000-4000-8000-000000000002');
SELECT throws_ok(
  $$INSERT INTO transactions(trip_id, type, date, description, amount, paid_by, split_type, deleted_pool)
    VALUES ('69690000-0000-4000-8000-000000000010', 'expense', '2026-06-02', 'x', 1, '69690000-0000-4000-8000-000000000002', 'equal', 'quatsch')$$,
  '23514', NULL, 'unbekannter Topf abgelehnt');

SELECT * FROM finish();
ROLLBACK;
