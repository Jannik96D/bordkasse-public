-- Trockenlauf zu Migration 0068, siehe docs/self-hosting.md „Migration 0068".
-- Läuft NACH der Migration in derselben, noch offenen Transaktion und rollt sie
-- zurück. Gibt keine Namen aus.

-- 1. Neue Forderungen: advancer_id schuldet person_id den Mehrbetrag.
SELECT 'mehrbetrag' AS art, s.trip_id, s.person_id, s.advancer_id, s.amount, s.item_id,
       t.settlement_announced_at IS NOT NULL AS abgerechnet, t.archived
  FROM v_surplus s JOIN trips t ON t.id = s.trip_id
 WHERE t.retention_purged_at IS NULL
 ORDER BY abgerechnet DESC, s.trip_id;

-- 2. Rückzahlungen mit Rate „An Alle": keiner Person zuzuordnen, sie mindern
--    den Mehrbetrag nicht.
SELECT 'an_alle_mit_rate' AS art, trip_id, transaction_id, amount
  FROM v_pool_credits WHERE credit_to IS NULL;

ROLLBACK;
