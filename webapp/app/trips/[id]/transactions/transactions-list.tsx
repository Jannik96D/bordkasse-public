"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Anchor, Info, Pencil, Search, X, Wine } from "lucide-react";
import type { TransactionListRow } from "@/lib/queries/transactions";
import { CategoryIcon } from "@/components/category-icon";
import { useTripVocab } from "@/components/trip-vocab-provider";
import { formatDate, formatEuro, formatAmount } from "@/lib/utils";
import { DeleteButton } from "./delete-button";
import { InlineIcon } from "@/components/inline-icon";

export function TransactionsList({
  tripId,
  rows,
  currentPersonId,
  isMyTripSkipper,
  isAdmin,
  initialQuery = "",
}: {
  tripId: string;
  rows: TransactionListRow[];
  currentPersonId: string | null;
  isMyTripSkipper: boolean;
  isAdmin: boolean;
  /** Vorbelegung des Suchfelds via URL-Param `?q=` (z. B. von Statistik-Drilldown). */
  initialQuery?: string;
}) {
  const vocab = useTripVocab();
  const SPLIT_LABEL = {
    equal: "Gleichmäßig",
    on_board: vocab.onBoard,
    time_proportional: "Zeitanteilig",
    individual: "Individuell",
    per_person: "Pro Person",
  } as const;
  // Skipper + Admin dürfen jede Buchung editieren; Ersteller nur die eigene
  // AUSGABE — Gutschriften sind Skipper/Admin-only (Fund 3, Code-Review
  // 2026-08), sonst könnte ein Crewmitglied seine eigene per
  // submitSelfPayment gemeldete Anzahlung frei verändern.
  const canEditRow = (row: TransactionListRow) =>
    isMyTripSkipper ||
    isAdmin ||
    (row.type === "expense" && currentPersonId !== null && row.created_by_id === currentPersonId);
  const [query, setQuery] = useState(initialQuery);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((t) => {
      const haystack = [
        t.description ?? "",
        t.paid_by_name ?? "",
        t.credit_from_name ?? "",
        t.credit_to_name ?? "",
        t.category_name ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [query, rows]);

  const byDate = useMemo(() => {
    const m = new Map<string, TransactionListRow[]>();
    for (const t of filtered) {
      if (!m.has(t.date)) m.set(t.date, []);
      m.get(t.date)!.push(t);
    }
    return m;
  }, [filtered]);

  return (
    <>
      {/* Suchfeld einblenden, wenn es genug zu filtern gibt — oder wenn
          schon ein Filter aus der URL gesetzt ist (Drill-Down aus Statistik). */}
      {(rows.length > 4 || query.length > 0) && (
        <div className="relative mb-4">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buchungen durchsuchen"
            aria-label="Buchungen filtern (Beschreibung, Person, Kategorie)"
            className="h-11 w-full rounded-md border border-rule bg-paper pl-9 pr-9 text-base outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Suche zurücksetzen"
              className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-soft hover:bg-paper-soft hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {filtered.length === 0 ? (
        <p className="rounded-md border border-dashed border-rule p-6 text-center text-sm text-ink-soft">
          Keine Treffer für „{query}“.
        </p>
      ) : (
        <div className="space-y-6">
          {Array.from(byDate.entries()).map(([date, items]) => (
            <section key={date}>
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-soft">
                {formatDate(date)}
              </h2>
              <ul className="space-y-2">
                {items.map((t) => {
                  // Bezahlt = Rechnungsbetrag + Trinkgeld (nur bei Ausgaben relevant).
                  const total = t.type === "expense" ? t.amount + t.tip_amount : t.amount;
                  return (
                  <li
                    key={t.id}
                    className="flex items-stretch overflow-hidden rounded-md border border-rule bg-paper"
                  >
                    {/* Haupt-Bereich → Detailseite. Edit/Delete als Sibling
                        außerhalb des Link, damit Tap die Aktion ausführt statt
                        zur Detailseite zu navigieren (keine nested links). */}
                    <Link
                      href={`/trips/${tripId}/transactions/${t.id}`}
                      className="flex min-w-0 flex-1 items-start justify-between gap-3 p-3 transition-colors hover:bg-paper-soft"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="hyphens-auto break-words font-medium">
                          {t.type === "credit" && (
                            <span className="mb-1 block w-fit rounded-full bg-navy-light px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-primary">
                              Gutschrift
                            </span>
                          )}
                          {t.description ?? (t.type === "credit" ? "Gutschrift" : "(ohne Beschreibung)")}
                        </p>
                        {t.tranche_label && (
                          <p className="mt-1">
                            <span
                              className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
                              aria-label={`Anzahlungspool, Tranche ${t.tranche_label} — nicht in der laufenden ${vocab.kitty}`}
                            >
                              <Anchor className="h-3 w-3" aria-hidden="true" />
                              Anzahlung · {t.tranche_label}
                            </span>
                          </p>
                        )}
                        <p className="mt-1 text-xs text-ink-soft">
                          {t.type === "expense" ? (
                            <>
                              <span className="font-medium text-ink">{t.paid_by_name ?? "?"}</span>
                              {" · "}
                              {t.split_type ? SPLIT_LABEL[t.split_type] : "?"}
                              {t.alcohol_amount > 0 && (
                                <>
                                  {" · "}
                                  <span className="whitespace-nowrap">
                                    <InlineIcon icon={Wine} />
                                    <span className="sr-only">Alkohol </span>
                                    {formatEuro(t.alcohol_amount)}
                                  </span>
                                </>
                              )}
                              {t.category_name && (
                                <>
                                  {" · "}
                                  <span className="inline-flex items-center gap-1 align-middle">
                                    <CategoryIcon
                                      icon={t.category_icon}
                                      name={t.category_name}
                                      className="h-3.5 w-3.5 text-ink-soft"
                                    />
                                    {t.category_name}
                                  </span>
                                </>
                              )}
                            </>
                          ) : (
                            <>
                              <span className="font-medium text-ink">
                                {t.credit_from_name ?? "?"}
                              </span>
                              {" → "}
                              <span className="font-medium text-ink">
                                {t.credit_to_all ? "Alle" : (t.credit_to_name ?? "Empfänger nicht mehr verfügbar")}
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className={`font-semibold ${t.type === "credit" ? "text-gold-dark" : "text-primary"}`}>
                          {formatEuro(total)}
                        </p>
                        {t.original_currency && t.original_amount != null && (
                          <p className="text-[11px] text-ink-soft tabular-nums" title="Originalbetrag in Fremdwährung">
                            {formatAmount(t.original_amount)} {t.original_currency}
                          </p>
                        )}
                        {t.tip_amount > 0 && (
                          <p className="text-[11px] text-ink-soft">
                            inkl. {formatEuro(t.tip_amount)} Trinkgeld
                          </p>
                        )}
                      </div>
                    </Link>
                    <div className="flex shrink-0 items-center gap-1 border-l border-rule px-2 max-[359px]:flex-col max-[359px]:justify-center max-[359px]:px-0">
                      {canEditRow(t) ? (
                        <>
                          <Link
                            href={`/trips/${tripId}/transactions/${t.id}/edit`}
                            className="inline-flex min-h-touch min-w-touch items-center justify-center rounded-md text-ink-soft hover:bg-paper-soft hover:text-primary"
                            aria-label="Buchung bearbeiten"
                            title="Bearbeiten"
                          >
                            <Pencil className="h-4 w-4" />
                          </Link>
                          <DeleteButton transactionId={t.id} tripId={tripId} />
                        </>
                      ) : (
                        <Link
                          href={`/trips/${tripId}/transactions/${t.id}`}
                          className="inline-flex min-h-touch min-w-touch items-center justify-center rounded-md text-ink-soft hover:bg-paper-soft hover:text-primary"
                          aria-label="Buchungsdetails ansehen"
                          title="Details ansehen"
                        >
                          <Info className="h-4 w-4" />
                        </Link>
                      )}
                    </div>
                  </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
