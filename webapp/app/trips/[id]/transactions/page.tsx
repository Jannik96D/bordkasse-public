import Link from "next/link";
import { Euro, Users, Plus } from "lucide-react";
import { listDeletedTransactions, listTransactions } from "@/lib/queries/transactions";
import { getPlan } from "@/lib/queries/prepayments";
import { getTrip, getTripMembers } from "@/lib/queries/trips";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { isAdmin } from "@/lib/auth/authz";
import { tripVocab } from "@/lib/trip-vocab";
import { FabAddTransaction } from "@/components/bottom-nav";
import { TransactionsList } from "./transactions-list";
import { DeletedTransactions } from "./deleted-transactions";
import { PendingTransactions } from "./pending-transactions";
import { InlineIcon } from "@/components/inline-icon";

export default async function TransactionsListPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const initialQuery = typeof sp.q === "string" ? sp.q : "";
  const [txs, deleted, members, person, admin, trip, plan] = await Promise.all([
    listTransactions(id),
    listDeletedTransactions(id),
    getTripMembers(id),
    getCurrentPerson(),
    isAdmin(),
    getTrip(id),
    getPlan(id),
  ]);
  const vocab = tripVocab(trip?.trip_type);
  // canEdit-Check pro Row: Skipper / Co-Skipper / Admin / Ersteller.
  const myMember = members.find((m) => m.person_id === person?.id);
  const isMyTripSkipper = !!myMember?.is_skipper;
  // Wiederherstellen darf, wer löschen darf; eine Überweisung mit Rate nur, wer
  // Raten zuordnen darf. Der Server prüft dasselbe (restoreTransaction).
  const isLead = isMyTripSkipper || admin;
  const isAdvancer = !!plan && !!person && (plan.advancer_person_id ?? trip?.skipper_id) === person.id;
  const deletedRows =
    trip?.archived || trip?.retention_purged_at
      ? []
      : deleted.map((r) => ({
          ...r,
          can_restore:
            isLead ||
            (r.type === "expense" && !!person && r.created_by_id === person.id && (!r.has_tranche || isAdvancer)),
        }));
  // Ohne Crew lässt sich keine sinnvolle Buchung anlegen (kein „Bezahlt von",
  // keine Aufteilung). FAB + CTA daher nur mit Crew zeigen — sonst landet man
  // in einem Formular ohne wählbare Personen (Sackgasse).
  const hasMembers = members.length > 0;
  const memberNames = Object.fromEntries(members.map((m) => [m.person_id, m.display_name]));

  // pb-36: der FAB reicht bis ~136px über den unteren Rand (bottom-20 + h-14).
  // Die Liste braucht so viel Polster, damit der FAB die Edit-/Lösch-Icons der
  // untersten Buchung nicht überdeckt (U-1).
  return (
    <main className="mx-auto max-w-2xl px-4 pb-36 pt-4">
      {/* Noch nicht gesyncte Offline-Entwürfe (client-seitig aus IndexedDB). */}
      <PendingTransactions tripId={id} memberNames={memberNames} currentPersonId={person?.id} />

      {!hasMembers ? (
        <div className="rounded-lg border border-dashed border-rule p-10 text-center">
          <Users className="mx-auto mb-3 h-10 w-10 text-ink-soft" />
          <p className="font-medium">Noch keine {vocab.crew}</p>
          <p className="mt-1 text-sm text-ink-soft">
            Lege zuerst die {vocab.crew} an, danach kannst du Ausgaben erfassen und auf
            die {vocab.crew} aufteilen.
          </p>
          <Link
            href={`/trips/${id}/settings`}
            className="mt-4 inline-flex min-h-touch items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-paper hover:bg-navy-dark"
          >
            {vocab.crew} hinzufügen
          </Link>
        </div>
      ) : txs.length === 0 ? (
        <div className="rounded-lg border border-dashed border-rule p-10 text-center">
          <Euro className="mx-auto mb-3 h-10 w-10 text-ink-soft" />
          <p className="font-medium">Noch keine Buchung</p>
          <p className="mt-1 text-sm text-ink-soft">
            Tippe auf das <InlineIcon icon={Plus} className="mr-0 text-primary" /><span className="sr-only">„Neue Buchung“</span> unten rechts, um die erste Ausgabe zu erfassen.
          </p>
        </div>
      ) : (
        <TransactionsList
          tripId={id}
          rows={txs}
          currentPersonId={person?.id ?? null}
          isMyTripSkipper={isMyTripSkipper}
          isAdmin={admin}
          initialQuery={initialQuery}
        />
      )}

      <DeletedTransactions tripId={id} rows={deletedRows} />

      {hasMembers && <FabAddTransaction tripId={id} />}
    </main>
  );
}
