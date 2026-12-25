import { notFound } from "next/navigation";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { isAdmin } from "@/lib/auth/authz";
import { getTrip, getTripMembers, getCategories } from "@/lib/queries/trips";
import { getTranches, getPlan, getPlanExclusions, getPrepaymentNavState } from "@/lib/queries/prepayments";
import { tripVocab } from "@/lib/trip-vocab";
import { round2 } from "@/lib/utils";
import { getCurrencyOptions } from "@/lib/rates/currency-options";
import { TransactionForm } from "./transaction-form";
import { DraftOrNewForm } from "../draft-or-new";

export default async function NewTransactionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [trip, members, categories, person, tranches, plan, admin] = await Promise.all([
    getTrip(id),
    getTripMembers(id),
    getCategories(id),
    getCurrentPerson(),
    getTranches(id),
    getPlan(id),
    isAdmin(),
  ]);
  if (!trip) notFound();
  const vocab = tripVocab(trip.trip_type);
  const myMember = members.find((m) => m.person_id === person?.id);
  const isMyTripSkipper = !!myMember?.is_skipper;
  const isSkipper = isMyTripSkipper || person?.id === trip.skipper_id;
  // Tranche-Feld nur für Skipper/Admin/Vorstrecker sichtbar (sonst Verwirrung).
  const isAdvancer = !!plan && !!person && (plan.advancer_person_id ?? trip.skipper_id) === person.id;
  const canEditTranche = admin || isSkipper || isAdvancer;
  // Tranche-Zuordnung nur anbieten, solange die Anzahlung noch relevant ist.
  // Ist der Plan vollständig beglichen (Crew + Anbieter), liefert
  // getPrepaymentNavState `show=false` → dann kein Tranche-Feld mehr im
  // Buchungsformular (gleiche „erfüllt"-Definition wie Tab + Bilanz-Collapse).
  const { show: prepaymentRelevant } = await getPrepaymentNavState(id, {
    personId: person?.id ?? null,
    isAdmin: admin,
    isTripSkipper: isMyTripSkipper,
    tripSkipperId: trip.skipper_id,
  });

  if (members.length === 0) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-10 text-center">
        <p className="font-medium text-danger">Keine {vocab.crew} angelegt</p>
        <p className="mt-2 text-sm text-ink-soft">
          Bevor du Buchungen erfasst, lege mindestens eine Person in der {vocab.crew} an.
        </p>
      </main>
    );
  }

  const notInPrepayment = new Set(await getPlanExclusions(id));
  const mappedMembers = members.map((m) => ({
    person_id: m.person_id,
    display_name: m.display_name,
    on_board_from: m.on_board_from,
    on_board_to: m.on_board_to,
    is_alcoholic_effective: m.is_alcoholic_effective,
    in_prepayment: !notInPrepayment.has(m.person_id),
  }));
  const mappedCategories = categories.map((c) => ({ id: c.id, name: c.name, icon: c.icon }));
  // Fremdwährungen (Migration 0041): Kurse live/offline vorbefüllen, falls der
  // Törn welche aktiviert hat. Leer → Formular bleibt Euro-only.
  const currencyOptions = await getCurrencyOptions(id, trip.foreign_currencies ?? []);
  // Bei vollständig beglichenem Plan keine Tranchen ans Formular geben →
  // TrancheField rendert dann nichts (zeigt sich nur bei tranches.length ≥ 1).
  // `amount` = Tranchen-Betrag (Plansumme × Prozent) für die Auto-Vorbelegung.
  const mappedTranches = prepaymentRelevant
    ? tranches.map((t) => ({
        id: t.id,
        label: t.label,
        due_date: t.due_date,
        // Ohne Plansumme (> 0) ist kein Betrag ableitbar → gar keine
        // Vorbelegung statt einer sinnlosen 0,00 €, die wie ein leeres Feld
        // aussieht und den echten Betrag überschreiben würde.
        amount:
          plan && plan.total_amount > 0
            ? round2((plan.total_amount * t.percent) / 100)
            : undefined,
      }))
    : [];

  return (
    <main className="mx-auto max-w-md px-4 py-6">
      {/*
        Ob ein Outbox-Entwurf bearbeitet wird, hängt am URL-FRAGMENT
        (`#draft=<id>`), NICHT an `searchParams` (Fund 2, PR 5) — ein
        Query-Parameter überlebt die Offline-Auslieferung durch den Service
        Worker nicht zuverlässig (siehe Kommentar in draft-or-new.tsx).
        DraftOrNewForm liest das Fragment client-seitig und entscheidet.
      */}
      <DraftOrNewForm
        tripId={id}
        isSkipper={isSkipper}
        currentPersonId={person?.id}
        tripStart={trip.start_date}
        tripEnd={trip.end_date}
        members={mappedMembers}
        categories={mappedCategories}
        tranches={mappedTranches}
        canEditTranche={canEditTranche}
        currencyOptions={currencyOptions}
        formElement={
          <TransactionForm
            tripId={id}
            isSkipper={isSkipper}
            currentPersonId={person?.id}
            tripStart={trip.start_date}
            tripEnd={trip.end_date}
            members={mappedMembers}
            categories={mappedCategories}
            tranches={mappedTranches}
            canEditTranche={canEditTranche}
            currencyOptions={currencyOptions}
          />
        }
      />
    </main>
  );
}
