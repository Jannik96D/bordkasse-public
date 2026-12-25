/**
 * In-Memory-Fake für den Supabase-Query-Builder (nur Tests).
 *
 * Anders als die positionellen Skript-Mocks älterer Tests FILTERT dieser Fake
 * wirklich (`eq`/`neq`/`is`/`not … is null`/`in`/`gt`/`gte`/`lte`/`or` mit
 * `col.eq.val`), persistiert Inserts/Updates/Deletes und kennt die beiden
 * DB-Garantien, auf die sich die Posten-Actions verlassen:
 *   • UNIQUE (trip_id, idempotency_key) auf `transactions` → 23505
 *   • Primärschlüssel `id` (bzw. zusammengesetzt, siehe PRIMARY_KEYS) → 23505
 * Dadurch kann ein Test prüfen, was am Ende WIRKLICH in den Tabellen steht,
 * statt nur, welche Methoden aufgerufen wurden — und ein entfernter Filter
 * (Mutation) fällt auf, weil er andere Zeilen trifft.
 *
 * Fehler-Injektion: `failOn({ table, action, nth? })` lässt die n-te passende
 * Operation mit einem Fehler scheitern.
 *
 * Eingebettete Relationen: Filter wie `transactions.trip_id` auf
 * `transaction_participants` werden über `transaction_id` aufgelöst.
 */

export type Row = Record<string, unknown>;
type Action = "select" | "insert" | "update" | "delete" | "upsert";

export interface FailRule {
  table: string;
  action: Action;
  /** 1-basiert: die wievielte passende Operation scheitert (Default 1). */
  nth?: number;
  error?: { code?: string; message: string };
}

export interface WriteLog {
  table: string;
  action: Action;
  payload?: unknown;
  filters: string[];
}

const PRIMARY_KEYS: Record<string, string[]> = {
  prepayment_item_obligations: ["item_id", "person_id"],
  transaction_participants: ["transaction_id", "person_id"],
  trip_members: ["trip_id", "person_id"],
  prepayment_obligations: ["trip_id", "person_id"],
};

export function createFakeSupabase(initial: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(initial)) tables[k] = v.map((r) => ({ ...r }));
  const writes: WriteLog[] = [];
  const rpcCalls: Array<{ name: string; args: unknown }> = [];
  const failRules: Array<FailRule & { seen: number }> = [];
  const rpcHandlers: Record<string, (args: Record<string, unknown>) => { data?: unknown; error?: { message: string } | null }> = {};
  let idCounter = 0;

  const t = (name: string) => (tables[name] ??= []);

  const shouldFail = (table: string, action: Action) => {
    // Alle passenden Regeln zählen mit (sonst verschluckte die erste Regel die
    // Zählung der zweiten), danach entscheidet die erste, die dran ist.
    let hit: { code?: string; message: string } | null = null;
    for (const r of failRules) {
      if (r.table === table && r.action === action) {
        r.seen += 1;
        if (!hit && r.seen === (r.nth ?? 1)) hit = r.error ?? { message: `injected failure ${table}.${action}` };
      }
    }
    return hit;
  };

  const resolveCol = (row: Row, col: string): unknown => {
    if (!col.includes(".")) return row[col];
    const [rel, field] = col.split(".");
    const fk = `${rel.replace(/s$/, "")}_id`;
    const related = t(rel).find((r) => r.id === row[fk]);
    return related ? related[field] : undefined;
  };

  function builder(table: string) {
    let action: Action = "select";
    let payload: unknown = null;
    let wantsRows = false;
    let orderBy: { col: string; ascending: boolean } | null = null;
    let limitN: number | null = null;
    let count: string | undefined;
    let head = false;
    const preds: Array<(r: Row) => boolean> = [];
    const filterDesc: string[] = [];
    let upsertConflict: string[] | null = null;
    let upsertIgnore = false;

    const b: Record<string, unknown> = {};
    const add = (desc: string, p: (r: Row) => boolean) => {
      filterDesc.push(desc);
      preds.push(p);
      return b;
    };

    b.select = (_cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (action !== "select") wantsRows = true;
      count = opts?.count;
      head = !!opts?.head;
      return b;
    };
    b.insert = (p: unknown) => {
      action = "insert";
      payload = p;
      return b;
    };
    b.upsert = (p: unknown, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
      action = "upsert";
      upsertIgnore = !!opts?.ignoreDuplicates;
      payload = p;
      upsertConflict = opts?.onConflict ? opts.onConflict.split(",") : ["id"];
      return b;
    };
    b.update = (p: unknown) => {
      action = "update";
      payload = p;
      return b;
    };
    b.delete = () => {
      action = "delete";
      return b;
    };
    b.eq = (col: string, val: unknown) => add(`${col}=${String(val)}`, (r) => resolveCol(r, col) === val);
    b.neq = (col: string, val: unknown) => add(`${col}!=${String(val)}`, (r) => resolveCol(r, col) !== val);
    // Zahlen numerisch, sonst (ISO-Zeitstempel) als String — NULL ist nie größer.
    b.gt = (col: string, val: number | string) =>
      add(`${col}>${val}`, (r) => {
        const v = resolveCol(r, col);
        if (typeof val === "number") return Number(v) > val;
        return v !== null && v !== undefined && String(v) > val;
      });
    b.gte = (col: string, val: unknown) => add(`${col}>=${String(val)}`, (r) => String(resolveCol(r, col)) >= String(val));
    b.lte = (col: string, val: unknown) => add(`${col}<=${String(val)}`, (r) => String(resolveCol(r, col)) <= String(val));
    // NULL ist wie in SQL nie kleiner (sonst verglich "null" als String).
    b.lt = (col: string, val: unknown) =>
      add(`${col}<${String(val)}`, (r) => {
        const v = resolveCol(r, col);
        return v !== null && v !== undefined && String(v) < String(val);
      });
    b.is = (col: string, val: unknown) =>
      add(`${col} is ${String(val)}`, (r) => {
        const v = resolveCol(r, col);
        return val === null ? v === null || v === undefined : v === val;
      });
    b.not = (col: string, op: string, val: unknown) => {
      if (op === "is" && val === null) {
        return add(`${col} not null`, (r) => {
          const v = resolveCol(r, col);
          return v !== null && v !== undefined;
        });
      }
      throw new Error(`fake-supabase: not(${op}) nicht unterstützt`);
    };
    b.in = (col: string, vals: unknown[]) => add(`${col} in`, (r) => vals.includes(resolveCol(r, col)));
    b.or = (expr: string) => {
      const conds = expr.split(",").map((part) => {
        const [col, op, ...rest] = part.split(".");
        if (op !== "eq") throw new Error(`fake-supabase: or(${op}) nicht unterstützt`);
        return { col, val: rest.join(".") };
      });
      return add(`or(${expr})`, (r) => conds.some((c) => String(resolveCol(r, c.col)) === c.val));
    };
    // Sortierung/Limit wie PostgREST (nur bei SELECT mit Limit ausgewertet).
    b.order = (col: string, opts?: { ascending?: boolean }) => {
      orderBy = { col, ascending: opts?.ascending ?? true };
      return b;
    };
    b.limit = (n: number) => {
      limitN = n;
      return b;
    };

    const matches = (r: Row) => preds.every((p) => p(r));

    const pkOf = (row: Row) => (PRIMARY_KEYS[table] ?? ["id"]).map((k) => String(row[k])).join("|");

    const exec = (): { data: unknown; error: unknown; count?: number } => {
      const injected = shouldFail(table, action);
      if (injected) return { data: null, error: injected };

      if (action === "select") {
        let rows = t(table).filter(matches).map((r) => ({ ...r }));
        // Sortiert wird nur zusammen mit `.limit()` (Top-N-Abfragen); ohne
        // Limit bleibt die Einfüge-Reihenfolge, auf die ältere Tests bauen.
        if (orderBy && limitN !== null) {
          const { col, ascending } = orderBy;
          rows.sort((a, z) => {
            const x = String(resolveCol(a, col));
            const y = String(resolveCol(z, col));
            return (x < y ? -1 : x > y ? 1 : 0) * (ascending ? 1 : -1);
          });
        }
        if (limitN !== null) rows = rows.slice(0, limitN);
        if (count) return { data: head ? null : rows, error: null, count: rows.length };
        return { data: rows, error: null };
      }
      if (action === "insert") {
        const list = (Array.isArray(payload) ? payload : [payload]) as Row[];
        const toInsert: Row[] = [];
        for (const raw of list) {
          const row: Row = { ...raw };
          if (!PRIMARY_KEYS[table] && row.id === undefined) row.id = `fake-${table}-${++idCounter}`;
          const existing = [...t(table), ...toInsert];
          if (existing.some((r) => pkOf(r) === pkOf(row))) {
            return { data: null, error: { code: "23505", message: `duplicate key ${table}` } };
          }
          if (
            table === "transactions" &&
            row.idempotency_key &&
            existing.some((r) => r.trip_id === row.trip_id && r.idempotency_key === row.idempotency_key)
          ) {
            return { data: null, error: { code: "23505", message: "idx_transactions_idempotency" } };
          }
          toInsert.push(row);
        }
        t(table).push(...toInsert);
        writes.push({ table, action, payload, filters: [] });
        return { data: wantsRows ? toInsert.map((r) => ({ ...r })) : null, error: null };
      }
      if (action === "upsert") {
        const list = (Array.isArray(payload) ? payload : [payload]) as Row[];
        // `ignoreDuplicates` = ON CONFLICT DO NOTHING: bestehende Zeilen bleiben
        // unverändert und kommen NICHT im RETURNING zurück.
        const returned: Row[] = [];
        for (const raw of list) {
          const key = (r: Row) => upsertConflict!.map((k) => String(r[k])).join("|");
          const idx = t(table).findIndex((r) => key(r) === key(raw));
          if (idx >= 0) {
            if (!upsertIgnore) {
              t(table)[idx] = { ...t(table)[idx], ...raw };
              returned.push(t(table)[idx]);
            }
          } else {
            const row = { ...raw };
            t(table).push(row);
            returned.push(row);
          }
        }
        writes.push({ table, action, payload, filters: [] });
        return { data: wantsRows ? returned.map((r) => ({ ...r })) : null, error: null };
      }
      if (action === "update") {
        const hit = t(table).filter(matches);
        // PK-Kollision wie beim INSERT (z. B. person_id umhängen auf eine
        // Person, die für dieselbe Buchung schon eine Zeile hat).
        const others = t(table).filter((r) => !hit.includes(r));
        const after = hit.map((r) => ({ ...r, ...(payload as Row) }));
        const keys = new Set(others.map(pkOf));
        for (const a of after) {
          if (keys.has(pkOf(a))) return { data: null, error: { code: "23505", message: `duplicate key ${table}` } };
          keys.add(pkOf(a));
        }
        for (const r of hit) Object.assign(r, payload as Row);
        writes.push({ table, action, payload, filters: filterDesc });
        return { data: wantsRows ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      // delete (mit CASCADE transactions → transaction_participants wie in der DB)
      if (table === "transactions") {
        const gone = new Set(t(table).filter(matches).map((r) => r.id));
        tables.transaction_participants = t("transaction_participants").filter((p) => !gone.has(p.transaction_id));
      }
      const keep = t(table).filter((r) => !matches(r));
      const removedRows = t(table).filter(matches).map((r) => ({ ...r }));
      const removed = removedRows.length;
      tables[table] = keep;
      writes.push({ table, action, payload: { removed }, filters: filterDesc });
      return { data: wantsRows ? removedRows : null, error: null };
    };

    b.maybeSingle = () => {
      const res = exec();
      if (res.error) return Promise.resolve(res);
      const rows = (res.data as Row[] | null) ?? [];
      // Wie PostgREST: mehr als eine Zeile ist ein Fehler, kein „erste nehmen".
      if (rows.length > 1) {
        return Promise.resolve({ data: null, error: { code: "PGRST116", message: "multiple rows returned" } });
      }
      return Promise.resolve({ data: rows[0] ?? null, error: null });
    };
    b.single = () => {
      const res = exec();
      if (res.error) return Promise.resolve(res);
      const rows = (res.data as Row[] | null) ?? [];
      if (rows.length !== 1) return Promise.resolve({ data: null, error: { message: "not single" } });
      return Promise.resolve({ data: rows[0], error: null });
    };
    b.then = (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
      Promise.resolve(exec()).then(onFulfilled, onRejected);
    return b;
  }

  const fromHooks: Array<{ table: string; nth: number; seen: number; fn: () => void }> = [];
  const client = {
    from: (table: string) => {
      for (const h of fromHooks) {
        if (h.table === table) {
          h.seen += 1;
          if (h.seen === h.nth) h.fn();
        }
      }
      return builder(table);
    },
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      const h = rpcHandlers[name];
      // Ohne registrierten Handler KEIN stiller Erfolg: Fehler wie bei einer
      // fehlenden Funktion (PostgREST PGRST202). Tests müssen jede erwartete
      // RPC ausdrücklich registrieren.
      const res = h ? h(args) : { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` } };
      return Promise.resolve({ data: res.data ?? null, error: res.error ?? null });
    },
  };

  return {
    client,
    tables,
    writes,
    rpcCalls,
    failOn(rule: FailRule) {
      failRules.push({ ...rule, seen: 0 });
    },
    /** Führt `fn` aus, wenn `from(table)` zum `nth`-ten Mal aufgerufen wird
     *  (simuliert einen parallelen Schreibzugriff zwischen zwei Requests). */
    onFrom(table: string, nth: number, fn: () => void) {
      fromHooks.push({ table, nth, seen: 0, fn });
    },
    onRpc(name: string, handler: (args: Record<string, unknown>) => { data?: unknown; error?: { message: string } | null }) {
      rpcHandlers[name] = handler;
    },
    rows(table: string): Row[] {
      return t(table);
    },
  };
}
