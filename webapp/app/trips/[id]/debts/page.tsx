import { ArrowRight } from "lucide-react";
import { getSimplifiedDebts } from "@/lib/queries/balances";
import { getSettledPayments } from "@/lib/queries/settled-debts";
import { getTrip, getTripMembers } from "@/lib/queries/trips";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { isAdmin } from "@/lib/auth/authz";
import { formatEuro } from "@/lib/utils";
import { getSurpluses } from "@/lib/queries/surplus";
import { tripVocab } from "@/lib/trip-vocab";
import { SettlementStatus } from "@/components/settlement-status";
import { InfoTooltip } from "@/components/info-tooltip";
import { DebtCheckbox } from "./debt-checkbox";

export default async function DebtsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [debts, settled, trip, members, person, admin] = await Promise.all([
    getSimplifiedDebts(id),
    getSettledPayments(id),
    getTrip(id),
    getTripMembers(id),
    getCurrentPerson(),
    isAdmin(),
  ]);

  const isMyTripSkipper = !!members.find((m) => m.person_id === person?.id)?.is_skipper;
  const canAnnounce = admin || isMyTripSkipper;
  const settlementAnnounced = !!trip?.settlement_announced_at;
  const vocab = tripVocab(trip?.trip_type);

  const nameById = new Map(members.map((m) => [m.person_id, m.display_name]));
  const name = (personId: string) => nameById.get(personId) ?? (vocab.member === "Crewmitglied" ? "Ehemaliges Crewmitglied" : "Nicht mehr dabei");
  const mayToggle = (from: string, to: string) => admin || person?.id === from || person?.id === to;

  if (debts.length === 0 && settled.length === 0) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-10 text-center">
        <div className="text-3xl mb-3">🎉</div>
        <p className="font-medium">Alles ausgeglichen</p>
        <p className="mt-1 text-sm text-ink-soft">
          Keine offenen Schulden: entweder noch nichts erfasst oder alle Salden = 0.
        </p>
      </main>
    );
  }

  const surplusIncluded = (await getSurpluses(id)).length > 0;
  const total = debts.reduce((a, d) => a + d.amount, 0);

  return (
    <main className="mx-auto max-w-2xl px-4 pb-24 pt-4">
      {trip && (
        <SettlementStatus
          tripId={id}
          endDate={trip.end_date}
          announcedAt={trip.settlement_announced_at ?? null}
          mailSentAt={trip.settlement_mail_sent_at ?? null}
          changesPendingSince={trip.changes_pending_since ?? null}
          lastResendAt={trip.last_settlement_resend_at ?? null}
          canAnnounce={canAnnounce}
          vocab={vocab}
        />
      )}
      <header className="mb-4">
        <h1 className="text-lg font-bold text-primary">
          Schulden
          <InfoTooltip
            label="Wie funktionieren die Bezahlt-Häkchen?"
            text={`Ein Häkchen heißt: Das Geld ist überwiesen. Die ${vocab.crew} sieht denselben Stand. Die Zahlung zählt in der Bilanz mit; ändert sich später etwas, zeigt die App nur noch den Rest. Versehentlich abgehakt? Häkchen wieder entfernen.`}
          />
        </h1>
        <p className="mt-1 text-xs text-ink-soft">
          {debts.length === 0
            ? "Nichts mehr offen"
            : `${debts.length} ${debts.length === 1 ? "Überweisung" : "Überweisungen"} offen · ${formatEuro(total)}`}
          {settled.length > 0 && (
            <>
              {" · "}
              <span className="text-success">{settled.length} bezahlt</span>
            </>
          )}
        </p>
        {surplusIncluded && debts.length > 0 && (
          <p className="mt-1 text-xs text-ink-soft">
            Zu viel gezahlte Anzahlungen sind eingerechnet. Nicht zusätzlich extra zurücküberweisen.
          </p>
        )}
      </header>

      <ul className="space-y-2" aria-label="Offene Überweisungen">
        {debts.map((d) => (
          <li
            key={`${d.from_person_id}-${d.to_person_id}-${d.amount}`}
            className="flex items-center gap-3 rounded-md border border-rule bg-paper p-3"
          >
            <DebtCheckbox
              tripId={id}
              fromPersonId={d.from_person_id}
              toPersonId={d.to_person_id}
              amount={d.amount}
              initialSettled={false}
              canToggle={settlementAnnounced && mayToggle(d.from_person_id, d.to_person_id)}
            />
            <div className="flex flex-1 items-center gap-2">
              <span className="font-medium">{d.from_name}</span>
              <ArrowRight className="h-4 w-4 text-ink-soft" />
              <span className="font-medium">{d.to_name}</span>
            </div>
            <span className="font-semibold tabular-nums text-primary">{formatEuro(d.amount)}</span>
          </li>
        ))}
      </ul>

      {settled.length > 0 && (
        <section className="mt-6" aria-labelledby="bezahlt">
          <h2 id="bezahlt" className="mb-2 text-sm font-semibold text-ink-soft">
            Bezahlt
          </h2>
          <ul className="space-y-2">
            {settled.map((p) => (
              <li key={p.id} className="flex items-center gap-3 rounded-md border border-rule bg-paper-soft p-3 opacity-60">
                <DebtCheckbox
                  tripId={id}
                  fromPersonId={p.from_person_id}
                  toPersonId={p.to_person_id}
                  amount={p.amount}
                  settlementId={p.id}
                  initialSettled
                  canToggle={mayToggle(p.from_person_id, p.to_person_id)}
                />
                <div className="flex flex-1 items-center gap-2">
                  <span className="font-medium line-through">{name(p.from_person_id)}</span>
                  <ArrowRight className="h-4 w-4 text-ink-soft" />
                  <span className="font-medium line-through">{name(p.to_person_id)}</span>
                </div>
                <span className="font-semibold tabular-nums text-ink-soft line-through">{formatEuro(p.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
