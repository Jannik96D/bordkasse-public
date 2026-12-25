import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChevronLeft, Pencil, Wine } from "lucide-react";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { isAdmin } from "@/lib/auth/authz";
import { getTransactionDetail } from "@/lib/queries/transactions";
import { getTrip, getTripMembers } from "@/lib/queries/trips";
import { tripVocab, type TripVocab } from "@/lib/trip-vocab";
import { CategoryIcon } from "@/components/category-icon";
import { InfoTooltip } from "@/components/info-tooltip";
import { formatDate, formatEuro } from "@/lib/utils";
import { InlineIcon } from "@/components/inline-icon";

type SplitKey = "equal" | "on_board" | "time_proportional" | "individual" | "per_person";

function splitLabel(vocab: TripVocab): Record<SplitKey, string> {
  return {
    equal: "Gleichmäßig",
    on_board: vocab.onBoard,
    time_proportional: "Zeitanteilig",
    individual: "Individuell",
    per_person: "Pro Person",
  };
}

function splitHint(vocab: TripVocab): Record<SplitKey, string> {
  return {
    equal: `Alle ${vocab.member === "Crewmitglied" ? "Crewmitglieder" : "Mitreisenden"} zahlen gleich viel, unabhängig von Anwesenheit.`,
    on_board: `Nur Personen, die am Tag der Ausgabe ${vocab.onBoard === "An Bord" ? "an Bord" : "anwesend"} waren, zahlen mit.`,
    time_proportional: "Anteil proportional zu den Bordtagen pro Person.",
    individual: "Nur die markierten Personen zahlen, alle gleich viel.",
    per_person: "Jede Person zahlt einen eigenen Betrag (z. B. Restaurant).",
  };
}

export default async function TransactionDetailPage({
  params,
}: {
  params: Promise<{ id: string; txId: string }>;
}) {
  const { id: tripId, txId } = await params;
  const person = await getCurrentPerson();
  if (!person) redirect(`/login?redirect=/trips/${tripId}/transactions`);

  const [detail, members, admin, trip] = await Promise.all([
    getTransactionDetail(txId, tripId),
    getTripMembers(tripId),
    isAdmin(),
    getTrip(tripId),
  ]);
  if (!detail) notFound();

  const vocab = tripVocab(trip?.trip_type);
  const SPLIT_LABEL = splitLabel(vocab);
  const SPLIT_HINT = splitHint(vocab);

  // Wer darf bearbeiten? Skipper / Co-Skipper / Admin / Ersteller (analog Edit-Page).
  const myMember = members.find((m) => m.person_id === person.id);
  const isMyTripSkipper = !!myMember?.is_skipper;
  const isCreator = detail.created_by_id === person.id;
  const canEdit = isMyTripSkipper || admin || isCreator;

  const isExpense = detail.type === "expense";
  const total = isExpense ? detail.amount + detail.tip_amount : detail.amount;

  return (
    <main>
      <header className="sticky top-0 z-10 border-b border-rule bg-paper/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-md items-center gap-2 px-4 py-3">
          <Link
            href={`/trips/${tripId}/transactions`}
            className="-ml-3 flex h-touch w-touch shrink-0 items-center justify-center rounded-full text-ink-soft hover:bg-paper-soft hover:text-primary"
            aria-label="Zurück zur Liste"
          >
            <ChevronLeft className="h-5 w-5" />
          </Link>
          <h1 className="flex-1 truncate text-xl font-bold text-primary">
            {isExpense ? "Ausgabe" : "Gutschrift"}
          </h1>
          {canEdit && (
            <Link
              href={`/trips/${tripId}/transactions/${txId}/edit`}
              className="inline-flex h-10 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-primary hover:bg-paper-soft"
            >
              <Pencil className="h-4 w-4" />
              Bearbeiten
            </Link>
          )}
        </div>
      </header>

      <div className="mx-auto max-w-md px-4 py-6">
      <section className="space-y-4 rounded-md border border-rule bg-paper p-4">
        <div>
          <h2 className="text-lg font-semibold text-primary">
            {detail.description ?? (isExpense ? "(ohne Beschreibung)" : "Gutschrift")}
          </h2>
          <p className="mt-1 text-sm text-ink-soft">{formatDate(detail.date)}</p>
        </div>

        <div className="grid grid-cols-2 gap-3 text-sm">
          <Field label="Betrag">
            <p className="text-lg font-semibold text-primary">{formatEuro(total)}</p>
            {detail.tip_amount > 0 && (
              <p className="mt-0.5 text-xs text-ink-soft">
                {formatEuro(detail.amount)} + {formatEuro(detail.tip_amount)} Trinkgeld
              </p>
            )}
            {detail.alcohol_amount > 0 && (
              <p className="mt-0.5 text-xs text-ink-soft">
                davon <InlineIcon icon={Wine} />{formatEuro(detail.alcohol_amount)} Alkohol
              </p>
            )}
          </Field>

          {isExpense ? (
            <Field label="Bezahlt von">
              <p className="font-medium">{detail.paid_by_name ?? "?"}</p>
            </Field>
          ) : (
            <Field label="Zahlt">
              <p className="font-medium">{detail.credit_from_name ?? "?"}</p>
            </Field>
          )}

          {isExpense && detail.category_name && (
            <Field label="Kategorie">
              <p className="inline-flex items-center gap-1.5 font-medium">
                <CategoryIcon icon={detail.category_icon} name={detail.category_name} className="h-4 w-4 text-primary" />
                {detail.category_name}
              </p>
            </Field>
          )}

          {isExpense && detail.split_type && (
            <Field label="Aufteilung">
              <p className="font-medium">{SPLIT_LABEL[detail.split_type]}</p>
              <p className="mt-0.5 text-xs text-ink-soft">{SPLIT_HINT[detail.split_type]}</p>
            </Field>
          )}

          {!isExpense && (
            <Field label="Geht an">
              <p className="font-medium">
                {detail.credit_to_all
                  ? `Alle ${vocab.member === "Crewmitglied" ? "Crewmitglieder" : "Mitreisenden"} anteilig`
                  : (detail.credit_to_name ?? "Empfänger nicht mehr verfügbar")}
                {detail.credit_to_all && (
                  <InfoTooltip
                    label="Was bedeutet „An Alle“?"
                    text={`Der Betrag wird gleichmäßig auf alle ${vocab.member === "Crewmitglied" ? "Crewmitglieder" : "Mitreisenden"} außer die zahlende Person verteilt.`}
                  />
                )}
              </p>
            </Field>
          )}
        </div>

        {detail.created_by_name && (
          <p className="border-t border-rule pt-3 text-xs text-ink-soft">
            Eingetragen von <span className="font-medium text-ink">{detail.created_by_name}</span>
          </p>
        )}
      </section>

      {isExpense && (
        <section className="mt-6">
          <h3 className="mb-2 text-sm font-semibold text-primary">Anteil pro Person</h3>
          <p className="mb-3 text-xs text-ink-soft">
            So verteilt sich der Betrag laut Aufteilung „{SPLIT_LABEL[detail.split_type!]}“
            {detail.tip_amount > 0 ? " inkl. Trinkgeld" : ""}
            {detail.alcohol_amount > 0 ? " inkl. Alkoholmodifikator" : ""}
            .
          </p>
          <ul className="space-y-1.5 rounded-md border border-rule bg-paper p-3">
            {detail.shares
              .slice()
              .sort((a, b) => b.share - a.share)
              .map((s) => {
                const isPaidBy = s.person_id === detail.paid_by_id;
                const hasShare = s.share > 0;
                return (
                  <li
                    key={s.person_id}
                    className="flex items-center justify-between gap-3 text-sm"
                  >
                    <span className={hasShare ? "" : "text-ink-soft"}>
                      {s.display_name}
                      {isPaidBy && (
                        <span className="ml-2 rounded-full bg-navy-light/40 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-primary">
                          hat bezahlt
                        </span>
                      )}
                      {s.is_alcoholic && detail.alcohol_amount > 0 && (
                        <span
                          className="ml-1"
                          title="Zahlt den Alkoholanteil mit"
                        >
                          <InlineIcon icon={Wine} className="text-ink-soft" />
                          <span className="sr-only">trinkt Alkohol mit</span>
                        </span>
                      )}
                    </span>
                    <span className={hasShare ? "font-semibold tabular-nums" : "tabular-nums text-ink-soft"}>
                      {hasShare ? formatEuro(s.share) : "—"}
                    </span>
                  </li>
                );
              })}
          </ul>
          {detail.split_type === "per_person" && (
            <p className="mt-2 text-xs text-ink-soft">
              Pro-Person-Beträge:{" "}
              {detail.shares
                .filter((s) => s.is_participant && (s.participant_amount ?? 0) > 0)
                .map((s) => `${s.display_name} ${formatEuro(s.participant_amount ?? 0)}`)
                .join(" · ")}
              {detail.tip_amount > 0 &&
                ` (+ ${formatEuro(detail.tip_amount)} Trinkgeld ${detail.tip_distribution === "equal" ? "gleich pro Beteiligter" : "proportional"} verteilt)`}
            </p>
          )}
        </section>
      )}

      </div>
    </main>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-ink-soft">{label}</p>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}
