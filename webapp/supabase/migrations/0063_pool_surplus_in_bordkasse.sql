-- ═══════════════════════════════════════════════════════════════════════
-- 0063 — Überschüsse aus der Anzahlung mit der Bordkasse verrechnen
--
-- Kommen Personen dazu, sinken die Anteile; wer schon mehr gezahlt hat,
-- bekommt den Überschuss über Bilanz, Schuldenplan und Abrechnung zurück —
-- ohne eigene Rückzahlungs-Buchung. v_balances (Gesamtbilanz) bleibt
-- unverändert, sie enthält die Zahlungen schon vollständig.
-- ═══════════════════════════════════════════════════════════════════════

-- Wer beim Hinzufügen nicht in die Anzahlung aufgenommen wird, bleibt auch
-- beim späteren Speichern des Plans draußen.
ALTER TABLE trip_members ADD COLUMN IF NOT EXISTS in_prepayment BOOLEAN NOT NULL DEFAULT TRUE;

CREATE OR REPLACE VIEW v_transaction_shares AS
WITH crew AS (
  SELECT
    tm.trip_id,
    tm.person_id,
    COALESCE(tm.on_board_from, t.start_date) AS effective_from,
    COALESCE(tm.on_board_to,   t.end_date)   AS effective_to,
    (COALESCE(tm.on_board_to, t.end_date)
     - COALESCE(tm.on_board_from, t.start_date) + 1) AS days,
    COALESCE(tm.is_alcoholic, p.is_alcoholic, FALSE) AS is_alcoholic,
    tm.in_prepayment
  FROM trip_members tm
  JOIN trips t   ON t.id = tm.trip_id
  JOIN persons p ON p.id = tm.person_id
),
tx_per_crew AS (
  SELECT
    t.id AS transaction_id,
    t.trip_id,
    t.date,
    t.amount,
    t.alcohol_amount,
    t.tip_amount,
    t.tip_distribution,
    t.split_type,
    c.person_id,
    c.days,
    c.is_alcoholic,
    (t.date BETWEEN c.effective_from AND c.effective_to) AS is_present,
    (
      SELECT tp.amount FROM transaction_participants tp
      WHERE tp.transaction_id = t.id AND tp.person_id = c.person_id
    ) AS pp_amount,
    CASE t.split_type
      WHEN 'equal'             THEN TRUE
      WHEN 'on_board'          THEN t.date BETWEEN c.effective_from AND c.effective_to
      WHEN 'time_proportional' THEN c.days > 0
      WHEN 'individual'        THEN EXISTS (
        SELECT 1 FROM transaction_participants tp
        WHERE tp.transaction_id = t.id AND tp.person_id = c.person_id
      )
      WHEN 'per_person'        THEN EXISTS (
        SELECT 1 FROM transaction_participants tp
        WHERE tp.transaction_id = t.id
          AND tp.person_id = c.person_id
          AND COALESCE(tp.amount, 0) > 0
      )
    END
    -- 0063: Anzahlungs-Ausgaben tragen bei automatischer Aufteilung nur die
    -- Personen, die in der Anzahlung sind.
    AND (t.tranche_id IS NULL OR c.in_prepayment OR t.split_type IN ('individual', 'per_person'))
    AS is_in_active_set
  FROM transactions t
  JOIN crew c ON c.trip_id = t.trip_id
  WHERE t.type = 'expense'
    AND t.deleted_at IS NULL          -- ← Fix 0032
),
tx_stats AS (
  SELECT
    transaction_id,
    COUNT(*) FILTER (WHERE is_in_active_set) AS n_active,
    SUM(days) FILTER (WHERE is_in_active_set) AS active_days,
    COUNT(*) FILTER (WHERE is_in_active_set AND is_alcoholic) AS n_active_drinkers,
    SUM(days) FILTER (WHERE is_in_active_set AND is_alcoholic) AS active_drinker_days
  FROM tx_per_crew
  GROUP BY transaction_id
),
base AS (
  SELECT
    tx.transaction_id,
    tx.trip_id,
    tx.person_id,
    tx.amount,
    tx.tip_amount,
    tx.tip_distribution,
    tx.split_type,
    tx.is_in_active_set,
    s.n_active,
    CASE WHEN tx.is_in_active_set THEN
      CASE tx.split_type
        WHEN 'equal'             THEN (tx.amount - tx.alcohol_amount) / NULLIF(s.n_active, 0)
        WHEN 'on_board'          THEN (tx.amount - tx.alcohol_amount) / NULLIF(s.n_active, 0)
        WHEN 'time_proportional' THEN (tx.amount - tx.alcohol_amount) * tx.days / NULLIF(s.active_days, 0)
        WHEN 'individual'        THEN (tx.amount - tx.alcohol_amount) / NULLIF(s.n_active, 0)
        WHEN 'per_person'        THEN COALESCE(tx.pp_amount, 0)
      END
    ELSE 0 END AS base_share,
    CASE
      WHEN tx.split_type = 'per_person' THEN 0
      WHEN tx.alcohol_amount > 0 AND tx.is_in_active_set THEN
        CASE
          WHEN s.n_active_drinkers > 0 AND tx.is_alcoholic THEN
            CASE tx.split_type
              WHEN 'time_proportional' THEN tx.alcohol_amount * tx.days / NULLIF(s.active_drinker_days, 0)
              ELSE tx.alcohol_amount / s.n_active_drinkers
            END
          WHEN s.n_active_drinkers = 0 THEN
            CASE tx.split_type
              WHEN 'time_proportional' THEN tx.alcohol_amount * tx.days / NULLIF(s.active_days, 0)
              ELSE tx.alcohol_amount / NULLIF(s.n_active, 0)
            END
          ELSE 0
        END
      ELSE 0
    END AS alcohol_share
  FROM tx_per_crew tx
  JOIN tx_stats s ON s.transaction_id = tx.transaction_id
)
SELECT
  transaction_id,
  trip_id,
  person_id,
  CASE
    WHEN split_type = 'per_person' AND tip_distribution = 'equal' AND is_in_active_set THEN
      COALESCE(base_share, 0)
        + COALESCE(tip_amount, 0) / NULLIF(n_active, 0)
    ELSE
      (COALESCE(base_share, 0) + COALESCE(alcohol_share, 0))
        * (1 + COALESCE(tip_amount, 0) / NULLIF(amount, 0))
  END AS share
FROM base;
ALTER VIEW v_transaction_shares SET (security_invoker = on);

-- Abgehakte Zahlungen (settled_debts) zählen ab jetzt als echte Zahlung in
-- beiden Salden. Damit dürfen zwei gleiche Beträge zwischen denselben Personen
-- nebeneinander stehen (Doppelklick-Schutz: settle_debt). Häkchen, die schon
-- vorher zu keiner offenen Überweisung mehr passten, waren unsichtbar und
-- zählen auch künftig nicht (applies = FALSE).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'settled_debts' AND column_name = 'applies'
  ) THEN
    ALTER TABLE settled_debts ADD COLUMN applies BOOLEAN NOT NULL DEFAULT TRUE;
    UPDATE settled_debts s
    SET applies = FALSE
    WHERE NOT EXISTS (
      SELECT 1 FROM simplify_debts(s.trip_id) d
      WHERE d.from_person_id = s.from_person_id
        AND d.to_person_id = s.to_person_id
        AND d.amount = s.amount
    );
  END IF;
END $$;

ALTER TABLE settled_debts DROP CONSTRAINT IF EXISTS settled_debts_unique;

-- Mehrbeträge: Wer netto mehr in die Anzahlung oder in eine weitere Zahlung
-- (Flüge usw.) gezahlt hat als den eigenen Anteil, bekommt den Überschuss in
-- der Bordkasse gut; schuldig ist, wer das Geld erhalten hat (credit_to der
-- letzten Zahlung bzw. die vorstreckende Person der weiteren Zahlung). Eine
-- Rückzahlung mit Rate wird abgezogen. Ohne Soll-Zeile kein Überschuss: nach
-- Kontolöschung oder während „Speichern" fehlen Zeilen, das darf keine
-- Schulden erzeugen. Bis 5 ct sind Rundung.
CREATE OR REPLACE VIEW v_surplus AS
WITH pool_tx AS (
  SELECT *
  FROM transactions
  WHERE tranche_id IS NOT NULL
    AND type = 'credit'
    AND credit_from IS NOT NULL
    AND deleted_at IS NULL
    AND confirmed_at IS NOT NULL
),
pool_paid AS (
  SELECT trip_id,
         credit_from AS person_id,
         SUM(amount) AS paid,
         (array_agg(credit_to ORDER BY date DESC, created_at DESC))[1] AS receiver_id
  FROM pool_tx
  GROUP BY trip_id, credit_from
),
plan_surplus AS (
  SELECT p.trip_id,
         p.person_id,
         COALESCE(p.receiver_id, pl.advancer_person_id, tr.skipper_id) AS advancer_id,
         p.paid - COALESCE(r.refunded, 0) - o.total_amount AS amount
  FROM pool_paid p
  JOIN prepayment_plan pl ON pl.trip_id = p.trip_id
  JOIN trips tr ON tr.id = p.trip_id
  JOIN prepayment_obligations o
    ON o.trip_id = p.trip_id AND o.person_id = p.person_id
  LEFT JOIN LATERAL (
    SELECT SUM(x.amount) AS refunded
    FROM pool_tx x
    WHERE x.trip_id = p.trip_id
      AND x.credit_to = p.person_id
      AND x.credit_from = p.receiver_id
      AND x.credit_from <> p.person_id
  ) r ON TRUE
  WHERE p.paid - COALESCE(r.refunded, 0) - o.total_amount > 0.05
    AND p.person_id <> COALESCE(p.receiver_id, pl.advancer_person_id, tr.skipper_id)
),
item_paid AS (
  SELECT trip_id, item_id, credit_from AS person_id, SUM(amount) AS paid
  FROM transactions
  WHERE item_id IS NOT NULL
    AND type = 'credit'
    AND credit_from IS NOT NULL
    AND deleted_at IS NULL
    AND confirmed_at IS NOT NULL
  GROUP BY trip_id, item_id, credit_from
)
SELECT trip_id, person_id, advancer_id, amount, NULL::uuid AS item_id
FROM plan_surplus
UNION ALL
SELECT p.trip_id, p.person_id, i.payee_person_id, p.paid - o.amount, p.item_id
FROM item_paid p
JOIN prepayment_items i ON i.id = p.item_id AND i.trip_id = p.trip_id
JOIN prepayment_item_obligations o
  ON o.item_id = p.item_id AND o.person_id = p.person_id
WHERE p.paid - o.amount > 0.05
  AND p.person_id <> i.payee_person_id;

ALTER VIEW v_surplus SET (security_invoker = on);
REVOKE SELECT ON v_surplus FROM anon;
GRANT SELECT ON v_surplus TO authenticated;

CREATE OR REPLACE VIEW v_balances_bordkasse_only AS
WITH bordkasse_tx AS (
  SELECT *
  FROM transactions
  WHERE tranche_id IS NULL
    AND item_id IS NULL
    AND deleted_at IS NULL
    AND (type <> 'credit' OR confirmed_at IS NOT NULL)
),
shares AS (
  SELECT s.*
  FROM v_transaction_shares s
  WHERE s.transaction_id IN (SELECT id FROM bordkasse_tx)
),
paid AS (
  SELECT t.trip_id, t.paid_by AS person_id, SUM(t.amount + COALESCE(t.tip_amount, 0)) AS amount
  FROM bordkasse_tx t
  WHERE t.type = 'expense' AND t.paid_by IS NOT NULL
  GROUP BY t.trip_id, t.paid_by
),
share_per_person AS (
  SELECT s.trip_id, s.person_id, SUM(s.share) AS amount
  FROM shares s
  GROUP BY s.trip_id, s.person_id
),
credit_given AS (
  SELECT trip_id, person_id, SUM(amount) AS amount
  FROM (
    SELECT t.trip_id, t.credit_from AS person_id, t.amount
    FROM bordkasse_tx t
    WHERE t.type = 'credit' AND t.credit_from IS NOT NULL
    UNION ALL
    SELECT trip_id, person_id, amount FROM v_surplus
    UNION ALL
    SELECT trip_id, from_person_id, amount FROM settled_debts WHERE applies
  ) g
  GROUP BY trip_id, person_id
),
credit_received_direct AS (
  SELECT t.trip_id, t.credit_to AS person_id, SUM(t.amount) AS amount
  FROM bordkasse_tx t
  WHERE t.type = 'credit' AND t.credit_to IS NOT NULL
  GROUP BY t.trip_id, t.credit_to
),
credit_received_alle AS (
  SELECT t.trip_id, tm.person_id, SUM(t.amount / NULLIF(member_count - 1, 0)) AS amount
  FROM bordkasse_tx t
  JOIN trip_members tm ON tm.trip_id = t.trip_id AND tm.person_id <> t.credit_from
  JOIN (
    SELECT trip_id, COUNT(*)::INT AS member_count
    FROM trip_members
    GROUP BY trip_id
  ) mc ON mc.trip_id = t.trip_id
  WHERE t.type = 'credit' AND t.credit_to IS NULL
  GROUP BY t.trip_id, tm.person_id
),
credit_received AS (
  SELECT trip_id, person_id, SUM(amount) AS amount
  FROM (
    SELECT trip_id, person_id, amount FROM credit_received_direct
    UNION ALL
    SELECT trip_id, person_id, amount FROM credit_received_alle
    UNION ALL
    SELECT trip_id, advancer_id, amount FROM v_surplus
    UNION ALL
    SELECT trip_id, to_person_id, amount FROM settled_debts WHERE applies
  ) u
  GROUP BY trip_id, person_id
),
settled_net AS (
  SELECT trip_id, person_id, SUM(amount) AS net
  FROM (
    SELECT trip_id, from_person_id AS person_id, amount FROM settled_debts WHERE applies
    UNION ALL
    SELECT trip_id, to_person_id, -amount FROM settled_debts WHERE applies
  ) n
  GROUP BY trip_id, person_id
)
SELECT
  COALESCE(p.trip_id, s.trip_id, cg.trip_id, cr.trip_id) AS trip_id,
  COALESCE(p.person_id, s.person_id, cg.person_id, cr.person_id) AS person_id,
  COALESCE(p.amount, 0) AS paid,
  COALESCE(s.amount, 0) AS share,
  COALESCE(cg.amount, 0) AS credit_given,
  COALESCE(cr.amount, 0) AS credit_received,
  -- Erst auf Cent runden, dann die (centgenauen) Häkchen verrechnen: sonst
  -- kippt ein Rest von ±0,005 nach dem Abhaken in eine neue 1-Cent-Schuld.
  ROUND(
    COALESCE(p.amount, 0) - COALESCE(s.amount, 0)
    + COALESCE(cg.amount, 0) - COALESCE(cr.amount, 0)
    - COALESCE(sp.net, 0)
  , 2) + COALESCE(sp.net, 0) AS balance
FROM paid p
FULL OUTER JOIN share_per_person s
  ON p.trip_id = s.trip_id AND p.person_id = s.person_id
FULL OUTER JOIN credit_given cg
  ON COALESCE(p.trip_id, s.trip_id) = cg.trip_id
  AND COALESCE(p.person_id, s.person_id) = cg.person_id
FULL OUTER JOIN credit_received cr
  ON COALESCE(p.trip_id, s.trip_id, cg.trip_id) = cr.trip_id
  AND COALESCE(p.person_id, s.person_id, cg.person_id) = cr.person_id
LEFT JOIN settled_net sp
  ON sp.trip_id = COALESCE(p.trip_id, s.trip_id, cg.trip_id, cr.trip_id)
  AND sp.person_id = COALESCE(p.person_id, s.person_id, cg.person_id, cr.person_id);

ALTER VIEW v_balances_bordkasse_only SET (security_invoker = on);
REVOKE SELECT ON v_balances_bordkasse_only FROM anon;
GRANT SELECT ON v_balances_bordkasse_only TO authenticated;

-- Bereits abgerechnete Törns mit Überschuss: Abrechnung als geändert markieren,
-- damit Banner und Update-Mail möglich sind. Vor dem Einspielen prüfen, ob
-- solche Beträge schon außerhalb der App zurückgezahlt wurden (dann als
-- Gutschrift erfassen).
UPDATE trips t
SET changes_pending_since = now()
WHERE t.settlement_announced_at IS NOT NULL
  AND t.changes_pending_since IS NULL
  AND EXISTS (SELECT 1 FROM v_surplus v WHERE v.trip_id = t.id);

-- ── Gesamtbilanz: abgehakte Zahlungen ebenfalls zählen ──
CREATE OR REPLACE VIEW v_balances AS
WITH crew AS (
  SELECT trip_id, person_id FROM trip_members
),
crew_count AS (
  SELECT trip_id, COUNT(*) AS n FROM trip_members GROUP BY trip_id
),
paid_per AS (
  SELECT t.trip_id, t.paid_by AS person_id, SUM(t.amount + COALESCE(t.tip_amount, 0)) AS paid
  FROM transactions t
  WHERE t.type = 'expense' AND t.paid_by IS NOT NULL
    AND t.deleted_at IS NULL
  GROUP BY t.trip_id, t.paid_by
),
share_per AS (
  SELECT trip_id, person_id, SUM(share) AS share
  FROM v_transaction_shares
  GROUP BY trip_id, person_id
),
credit_given_per AS (
  SELECT trip_id, person_id, SUM(amount) AS credit_given
  FROM (
    SELECT t.trip_id, t.credit_from AS person_id, t.amount
    FROM transactions t
    WHERE t.type = 'credit' AND t.credit_from IS NOT NULL
      AND t.deleted_at IS NULL
      AND t.confirmed_at IS NOT NULL
    UNION ALL
    SELECT trip_id, from_person_id, amount FROM settled_debts WHERE applies
  ) g
  GROUP BY trip_id, person_id
),
credit_received_direct AS (
  SELECT t.trip_id, t.credit_to AS person_id, SUM(t.amount) AS amount
  FROM transactions t
  WHERE t.type = 'credit' AND t.credit_to IS NOT NULL
    AND t.deleted_at IS NULL
    AND t.confirmed_at IS NOT NULL
  GROUP BY t.trip_id, t.credit_to
),
credit_received_alle AS (
  SELECT t.trip_id, c.person_id, SUM(t.amount / NULLIF(cc.n - 1, 0)) AS amount
  FROM transactions t
  JOIN crew_count cc ON cc.trip_id = t.trip_id
  JOIN crew c        ON c.trip_id  = t.trip_id
  WHERE t.type = 'credit'
    AND t.credit_to IS NULL
    AND t.deleted_at IS NULL
    AND t.confirmed_at IS NOT NULL
    AND c.person_id <> t.credit_from
  GROUP BY t.trip_id, c.person_id
),
credit_received_per AS (
  SELECT trip_id, person_id, SUM(amount) AS credit_received
  FROM (
    SELECT trip_id, person_id, amount FROM credit_received_direct
    UNION ALL
    SELECT trip_id, person_id, amount FROM credit_received_alle
    UNION ALL
    SELECT trip_id, to_person_id, amount FROM settled_debts WHERE applies
  ) u
  GROUP BY trip_id, person_id
)
SELECT
  c.trip_id,
  c.person_id,
  COALESCE(p.paid, 0)             AS paid,
  COALESCE(s.share, 0)            AS share,
  COALESCE(g.credit_given, 0)     AS credit_given,
  COALESCE(r.credit_received, 0)  AS credit_received,
  ROUND(
    COALESCE(p.paid, 0)
    + COALESCE(g.credit_given, 0)
    - COALESCE(s.share, 0)
    - COALESCE(r.credit_received, 0)
    - COALESCE(sp.net, 0)
  , 2) + COALESCE(sp.net, 0) AS balance
FROM crew c
LEFT JOIN paid_per            p ON p.trip_id = c.trip_id AND p.person_id = c.person_id
LEFT JOIN share_per           s ON s.trip_id = c.trip_id AND s.person_id = c.person_id
LEFT JOIN credit_given_per    g ON g.trip_id = c.trip_id AND g.person_id = c.person_id
LEFT JOIN credit_received_per r ON r.trip_id = c.trip_id AND r.person_id = c.person_id
LEFT JOIN (
  SELECT trip_id, person_id, SUM(amount) AS net
  FROM (
    SELECT trip_id, from_person_id AS person_id, amount FROM settled_debts WHERE applies
    UNION ALL
    SELECT trip_id, to_person_id, -amount FROM settled_debts WHERE applies
  ) n
  GROUP BY trip_id, person_id
) sp ON sp.trip_id = c.trip_id AND sp.person_id = c.person_id;

ALTER VIEW v_balances SET (security_invoker = on);
REVOKE SELECT ON v_balances FROM anon;
GRANT SELECT ON v_balances TO authenticated;

-- ── Stabiler Schuldenplan ──
-- Der Plan wird OHNE die Häkchen berechnet, passende Häkchen werden davon
-- abgezogen. So verändert ein Häkchen nie die Überweisungen der anderen.
-- Passt ein Häkchen nicht (mehr) zum Plan, weil sich Buchungen geändert
-- haben, fließt es in die Ausgangssalden ein und es wird neu gerechnet.
CREATE OR REPLACE FUNCTION simplify_debts(p_trip_id UUID)
RETURNS TABLE (
  from_person_id  UUID,
  from_name       TEXT,
  to_person_id    UUID,
  to_name         TEXT,
  amount          NUMERIC(10, 2)
)
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  base      JSONB;          -- Person → Saldo ohne Häkchen
  adjust    JSONB := '{}';  -- Person → Korrektur aus nicht passenden Häkchen
  absorbed  UUID[] := '{}';
  plan      JSONB;          -- [{f, t, a}]
  debtors   JSONB;
  creditors JSONB;
  s_idx     INT;
  g_idx     INT;
  s_open    NUMERIC(12, 2);
  g_open    NUMERIC(12, 2);
  pay       NUMERIC(12, 2);
  chk       RECORD;
  edge      INT;
  misfit    BOOLEAN;
BEGIN
  SELECT COALESCE(jsonb_object_agg(b.person_id, ROUND(
    b.balance
    - COALESCE((SELECT SUM(sd.amount) FROM settled_debts sd
                 WHERE sd.trip_id = p_trip_id AND sd.applies AND sd.from_person_id = b.person_id), 0)
    + COALESCE((SELECT SUM(sd.amount) FROM settled_debts sd
                 WHERE sd.trip_id = p_trip_id AND sd.applies AND sd.to_person_id = b.person_id), 0)
  , 2)), '{}')
  INTO base
  FROM v_balances_bordkasse_only b
  WHERE b.trip_id = p_trip_id;

  LOOP
    -- Größter Schuldner zahlt an größten Gläubiger, bei Gleichstand nach ID.
    WITH o AS (
      SELECT key AS id, value::NUMERIC + COALESCE((adjust->>key)::NUMERIC, 0) AS open
      FROM jsonb_each_text(base)
    )
    SELECT
      COALESCE(jsonb_agg(jsonb_build_object('id', id, 'open', -open) ORDER BY -open DESC, id)
               FILTER (WHERE open < -0.005), '[]'),
      COALESCE(jsonb_agg(jsonb_build_object('id', id, 'open', open) ORDER BY open DESC, id)
               FILTER (WHERE open > 0.005), '[]')
    INTO debtors, creditors
    FROM o;

    plan := '[]';
    s_idx := 0;
    g_idx := 0;
    WHILE s_idx < jsonb_array_length(debtors) AND g_idx < jsonb_array_length(creditors) LOOP
      s_open := (debtors->s_idx->>'open')::NUMERIC;
      g_open := (creditors->g_idx->>'open')::NUMERIC;
      pay := LEAST(s_open, g_open);
      IF pay > 0.005 THEN
        plan := plan || jsonb_build_object(
          'f', debtors->s_idx->>'id', 't', creditors->g_idx->>'id', 'a', pay);
      END IF;
      s_open := s_open - pay;
      g_open := g_open - pay;
      debtors   := jsonb_set(debtors,   ARRAY[s_idx::TEXT, 'open'], to_jsonb(s_open));
      creditors := jsonb_set(creditors, ARRAY[g_idx::TEXT, 'open'], to_jsonb(g_open));
      IF s_open <= 0.005 THEN s_idx := s_idx + 1; END IF;
      IF g_open <= 0.005 THEN g_idx := g_idx + 1; END IF;
    END LOOP;

    misfit := FALSE;
    FOR chk IN
      SELECT sd.id, sd.from_person_id AS f, sd.to_person_id AS t, sd.amount AS a
        FROM settled_debts sd
       WHERE sd.trip_id = p_trip_id AND sd.applies AND NOT (sd.id = ANY(absorbed))
       ORDER BY sd.settled_at, sd.id
    LOOP
      edge := NULL;
      SELECT x.ord - 1 INTO edge
        FROM jsonb_array_elements(plan) WITH ORDINALITY AS x(e, ord)
       WHERE x.e->>'f' = chk.f::TEXT AND x.e->>'t' = chk.t::TEXT
         AND (x.e->>'a')::NUMERIC >= chk.a - 0.005
       LIMIT 1;
      IF edge IS NULL THEN
        absorbed := absorbed || chk.id;
        adjust := adjust || jsonb_build_object(
          chk.f::TEXT, COALESCE((adjust->>chk.f::TEXT)::NUMERIC, 0) + chk.a,
          chk.t::TEXT, COALESCE((adjust->>chk.t::TEXT)::NUMERIC, 0) - chk.a);
        misfit := TRUE;
        EXIT;
      END IF;
      plan := jsonb_set(plan, ARRAY[edge::TEXT, 'a'],
                        to_jsonb((plan->edge->>'a')::NUMERIC - chk.a));
    END LOOP;
    EXIT WHEN NOT misfit;
  END LOOP;

  RETURN QUERY
    SELECT (x.e->>'f')::UUID, pf.display_name::TEXT, (x.e->>'t')::UUID, pt.display_name::TEXT,
           (x.e->>'a')::NUMERIC(10, 2)
      FROM jsonb_array_elements(plan) WITH ORDINALITY AS x(e, ord)
      JOIN persons pf ON pf.id = (x.e->>'f')::UUID
      JOIN persons pt ON pt.id = (x.e->>'t')::UUID
     WHERE (x.e->>'a')::NUMERIC > 0.005
     ORDER BY x.ord;
END $$;

GRANT EXECUTE ON FUNCTION simplify_debts(UUID) TO authenticated;

-- Erledigt = es ist nichts mehr zu überweisen.
CREATE OR REPLACE FUNCTION all_debts_settled(p_trip_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM simplify_debts(p_trip_id));
$$;

-- Häkchen setzen: unter Törn-Sperre prüfen und buchen, sonst könnten zwei
-- gleichzeitige Klicks dieselbe Zahlung doppelt erfassen.
CREATE OR REPLACE FUNCTION settle_debt(
  p_trip_id UUID, p_from UUID, p_to UUID, p_amount NUMERIC, p_by UUID
)
RETURNS TABLE (id UUID, amount NUMERIC)
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_amount NUMERIC(10, 2);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_trip_id::text, 63));
  SELECT d.amount INTO v_amount
  FROM simplify_debts(p_trip_id) d
  WHERE d.from_person_id = p_from
    AND d.to_person_id = p_to
    AND abs(d.amount - p_amount) < 0.005;
  IF v_amount IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    INSERT INTO settled_debts (trip_id, from_person_id, to_person_id, amount, settled_by_person_id)
    VALUES (p_trip_id, p_from, p_to, v_amount, p_by)
    RETURNING settled_debts.id, settled_debts.amount;
END $$;

REVOKE ALL ON FUNCTION settle_debt(UUID, UUID, UUID, NUMERIC, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_debt(UUID, UUID, UUID, NUMERIC, UUID) TO service_role;

-- Wer eine zählende Zahlung hat, bleibt Crew: die Bilanz ist mitgliedschafts-
-- getrieben, sonst verschwände das Geld (z. B. bei der Kontolöschung). Beim
-- Löschen des ganzen Törns (Törn-Zeile schon weg) wird nichts aufgehalten.
CREATE OR REPLACE FUNCTION keep_member_with_payments()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM trips WHERE id = OLD.trip_id)
     AND EXISTS (
       SELECT 1 FROM settled_debts s
       WHERE s.trip_id = OLD.trip_id AND s.applies
         AND (s.from_person_id = OLD.person_id OR s.to_person_id = OLD.person_id)
     ) THEN
    RETURN NULL;
  END IF;
  RETURN OLD;
END $$;

DROP TRIGGER IF EXISTS tm_keep_with_payments ON trip_members;
CREATE TRIGGER tm_keep_with_payments
  BEFORE DELETE ON trip_members
  FOR EACH ROW EXECUTE FUNCTION keep_member_with_payments();

-- ── Kontolöschung ──
-- 1:1 aus 0061. Einzige Änderung: die Soll-Zeilen bleiben (anonym), solange
-- die Person in dem Törn Einzahlungen oder abgehakte Zahlungen hat. Ohne sie
-- verschwände ein Mehrbetrag, der schon mit anderem verrechnet sein kann, und
-- es entstünde eine neue Schuld.
CREATE OR REPLACE FUNCTION admin_delete_person_data(p_person_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_active_with_bookings INTEGER;
BEGIN
  IF p_person_id IS NULL OR NOT EXISTS (SELECT 1 FROM persons WHERE id = p_person_id) THEN
    RETURN 'not_authenticated';
  END IF;

  SELECT COUNT(*) INTO v_active_with_bookings
    FROM trips t
   WHERE t.retention_purged_at IS NULL
     AND t.end_date >= CURRENT_DATE
     AND (
       EXISTS (
         SELECT 1 FROM transactions tx
          WHERE tx.trip_id = t.id
            AND tx.deleted_at IS NULL
            AND (
              tx.paid_by      = p_person_id OR
              tx.credit_from  = p_person_id OR
              tx.credit_to    = p_person_id
            )
       )
       OR EXISTS (
         SELECT 1 FROM transaction_participants tp
           JOIN transactions tx ON tx.id = tp.transaction_id
          WHERE tx.trip_id = t.id
            AND tx.deleted_at IS NULL
            AND tp.person_id = p_person_id
       )
     );

  IF v_active_with_bookings > 0 THEN
    RETURN 'has_active_bookings';
  END IF;

  -- 0058: Posten-Empfänger in einem laufenden Törn (siehe Kopfkommentar).
  IF EXISTS (
    SELECT 1 FROM prepayment_items pi
      JOIN trips t ON t.id = pi.trip_id
     WHERE pi.payee_person_id = p_person_id
       AND t.retention_purged_at IS NULL
       AND t.end_date >= CURRENT_DATE
  ) THEN
    RETURN 'is_active_item_payee';
  END IF;

  DELETE FROM push_subscriptions WHERE person_id = p_person_id;

  DELETE FROM prepayment_reminder_log WHERE person_id = p_person_id;
  DELETE FROM prepayment_obligations o WHERE o.person_id = p_person_id
     AND NOT EXISTS (SELECT 1 FROM settled_debts sd
                      WHERE sd.trip_id = o.trip_id AND sd.applies
                        AND p_person_id IN (sd.from_person_id, sd.to_person_id))
     AND NOT EXISTS (SELECT 1 FROM transactions tx
                      WHERE tx.trip_id = o.trip_id AND tx.type = 'credit' AND tx.tranche_id IS NOT NULL
                        AND tx.credit_from = p_person_id AND tx.credit_to IS DISTINCT FROM p_person_id
                        AND tx.deleted_at IS NULL AND tx.confirmed_at IS NOT NULL);
  -- 0058: Posten-Soll (gleiche CASCADE-feuert-nicht-Logik).
  DELETE FROM prepayment_item_obligations o WHERE o.person_id = p_person_id
     AND NOT EXISTS (SELECT 1 FROM settled_debts sd
                      WHERE sd.trip_id = o.trip_id AND sd.applies
                        AND p_person_id IN (sd.from_person_id, sd.to_person_id))
     AND NOT EXISTS (SELECT 1 FROM transactions tx
                      WHERE tx.trip_id = o.trip_id AND tx.type = 'credit' AND tx.item_id = o.item_id
                        AND tx.credit_from = p_person_id AND tx.credit_to IS DISTINCT FROM p_person_id
                        AND tx.deleted_at IS NULL AND tx.confirmed_at IS NOT NULL);
  -- 0061: Posten-Erinnerungs-Log der Person.
  DELETE FROM prepayment_item_reminder_log WHERE person_id = p_person_id;

  DELETE FROM persons_private WHERE person_id = p_person_id;

  DELETE FROM trip_statistics_audience WHERE person_id = p_person_id;

  DELETE FROM trip_members tm
   WHERE tm.person_id = p_person_id
     AND NOT EXISTS (
       SELECT 1 FROM transactions tx
        WHERE tx.trip_id = tm.trip_id
          AND tx.deleted_at IS NULL
          AND (
            tx.paid_by     = p_person_id OR
            tx.credit_from = p_person_id OR
            tx.credit_to   = p_person_id
          )
     )
     AND NOT EXISTS (
       SELECT 1 FROM transaction_participants tp
         JOIN transactions tx ON tx.id = tp.transaction_id
        WHERE tx.trip_id = tm.trip_id
          AND tx.deleted_at IS NULL
          AND tp.person_id = p_person_id
     )
     -- 0058: Posten-Empfänger bleibt Crew dieses Törns (Grill-Fund), auch
     -- nach Törnende: späte Rückzahlungen der Crew (credit_to = Empfänger)
     -- wirken sonst nicht mehr in der mitgliedschaftsgetriebenen
     -- v_balances → Σ ≠ 0.
     AND NOT EXISTS (
       SELECT 1 FROM prepayment_items pi
        WHERE pi.trip_id = tm.trip_id
          AND pi.payee_person_id = p_person_id
     );

  UPDATE audit_log SET actor_person_id = NULL WHERE actor_person_id = p_person_id;

  UPDATE persons
     SET display_name = 'Ehemaliges Crew-Mitglied',
         auth_user_id = NULL,
         is_alcoholic = FALSE
   WHERE id = p_person_id;

  RETURN 'ok';
END;
$$;

CREATE OR REPLACE FUNCTION delete_my_account()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_person_id UUID;
  v_active_with_bookings INTEGER;
BEGIN
  SELECT id INTO v_person_id
    FROM persons
   WHERE auth_user_id = auth.uid();

  IF v_person_id IS NULL THEN
    RETURN 'not_authenticated';
  END IF;

  SELECT COUNT(*) INTO v_active_with_bookings
    FROM trips t
   WHERE t.retention_purged_at IS NULL
     AND t.end_date >= CURRENT_DATE
     AND (
       EXISTS (
         SELECT 1 FROM transactions tx
          WHERE tx.trip_id = t.id
            AND tx.deleted_at IS NULL
            AND (
              tx.paid_by      = v_person_id OR
              tx.credit_from  = v_person_id OR
              tx.credit_to    = v_person_id
            )
       )
       OR EXISTS (
         SELECT 1 FROM transaction_participants tp
           JOIN transactions tx ON tx.id = tp.transaction_id
          WHERE tx.trip_id = t.id
            AND tx.deleted_at IS NULL
            AND tp.person_id = v_person_id
       )
     );

  IF v_active_with_bookings > 0 THEN
    RETURN 'has_active_bookings';
  END IF;

  -- 0058: Posten-Empfänger in einem laufenden Törn (wie admin_delete_person_data).
  IF EXISTS (
    SELECT 1 FROM prepayment_items pi
      JOIN trips t ON t.id = pi.trip_id
     WHERE pi.payee_person_id = v_person_id
       AND t.retention_purged_at IS NULL
       AND t.end_date >= CURRENT_DATE
  ) THEN
    RETURN 'is_active_item_payee';
  END IF;

  DELETE FROM push_subscriptions WHERE person_id = v_person_id;

  DELETE FROM prepayment_reminder_log WHERE person_id = v_person_id;
  DELETE FROM prepayment_obligations o WHERE o.person_id = v_person_id
     AND NOT EXISTS (SELECT 1 FROM settled_debts sd
                      WHERE sd.trip_id = o.trip_id AND sd.applies
                        AND v_person_id IN (sd.from_person_id, sd.to_person_id))
     AND NOT EXISTS (SELECT 1 FROM transactions tx
                      WHERE tx.trip_id = o.trip_id AND tx.type = 'credit' AND tx.tranche_id IS NOT NULL
                        AND tx.credit_from = v_person_id AND tx.credit_to IS DISTINCT FROM v_person_id
                        AND tx.deleted_at IS NULL AND tx.confirmed_at IS NOT NULL);
  -- 0058
  DELETE FROM prepayment_item_obligations o WHERE o.person_id = v_person_id
     AND NOT EXISTS (SELECT 1 FROM settled_debts sd
                      WHERE sd.trip_id = o.trip_id AND sd.applies
                        AND v_person_id IN (sd.from_person_id, sd.to_person_id))
     AND NOT EXISTS (SELECT 1 FROM transactions tx
                      WHERE tx.trip_id = o.trip_id AND tx.type = 'credit' AND tx.item_id = o.item_id
                        AND tx.credit_from = v_person_id AND tx.credit_to IS DISTINCT FROM v_person_id
                        AND tx.deleted_at IS NULL AND tx.confirmed_at IS NOT NULL);
  -- 0061
  DELETE FROM prepayment_item_reminder_log WHERE person_id = v_person_id;

  DELETE FROM persons_private WHERE person_id = v_person_id;

  DELETE FROM trip_statistics_audience WHERE person_id = v_person_id;

  DELETE FROM trip_members tm
   WHERE tm.person_id = v_person_id
     AND NOT EXISTS (
       SELECT 1 FROM transactions tx
        WHERE tx.trip_id = tm.trip_id
          AND tx.deleted_at IS NULL
          AND (
            tx.paid_by     = v_person_id OR
            tx.credit_from = v_person_id OR
            tx.credit_to   = v_person_id
          )
     )
     AND NOT EXISTS (
       SELECT 1 FROM transaction_participants tp
         JOIN transactions tx ON tx.id = tp.transaction_id
        WHERE tx.trip_id = tm.trip_id
          AND tx.deleted_at IS NULL
          AND tp.person_id = v_person_id
     )
     -- 0058: Posten-Empfänger bleibt Crew dieses Törns (Grill-Fund), auch
     -- nach Törnende: späte Rückzahlungen der Crew (credit_to = Empfänger)
     -- wirken sonst nicht mehr in der mitgliedschaftsgetriebenen
     -- v_balances → Σ ≠ 0.
     AND NOT EXISTS (
       SELECT 1 FROM prepayment_items pi
        WHERE pi.trip_id = tm.trip_id
          AND pi.payee_person_id = v_person_id
     );

  UPDATE persons
     SET display_name = 'Ehemaliges Crew-Mitglied',
         auth_user_id = NULL,
         is_alcoholic = FALSE
   WHERE id = v_person_id;

  RETURN 'ok';
END;
$$;
