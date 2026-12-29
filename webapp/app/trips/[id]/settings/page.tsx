import { getTrip, getTripMembers, getCategories } from "@/lib/queries/trips";
import { countPresenceBlindBookings } from "@/lib/queries/date-blind-expenses";
import { getPlan } from "@/lib/queries/prepayments";
import { getItems } from "@/lib/queries/prepayment-items";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { isAdmin } from "@/lib/auth/authz";
import { tripVocab } from "@/lib/trip-vocab";
import { todayIso } from "@/lib/utils";
import { CrewSection } from "./crew-section";
import { CategorySection } from "./category-section";
import { ArchiveBlock } from "./archive-block";
import { NameSection } from "./name-section";
import { DatesSection } from "./dates-section";
import { TripTypeSection } from "./trip-type-section";
import { CurrencySection } from "./currency-section";
import { PrepaymentPlanSection } from "./prepayment-plan-section";
import { RetentionBlock } from "./retention-block";

export default async function SettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [trip, members, categories, person, admin, plan, presenceBlindCount, items] = await Promise.all([
    getTrip(id),
    getTripMembers(id),
    getCategories(id),
    getCurrentPerson(),
    isAdmin(),
    getPlan(id),
    // Für die Crewwechsel-Warnung: Buchungen mit anwesenheitsblinder
    // Aufteilung treffen nach einem Wechsel mitten im Törn beide Personen
    // (siehe countPresenceBlindBookings).
    countPresenceBlindBookings(id),
    getItems(id),
  ]);
  if (!trip) return null;

  // Co-Skipper-Logik: jeder Member mit is_skipper=TRUE darf editieren,
  // ebenso jeder Admin (auch wenn er nicht Member ist).
  const myMember = members.find((m) => m.person_id === person?.id);
  const canEdit = admin || !!myMember?.is_skipper;
  const isOwnerOrAdmin = admin || (!!person && trip.skipper_id === person.id);
  const vocab = tripVocab(trip.trip_type);

  return (
    <main className="mx-auto max-w-2xl space-y-8 px-4 py-6">
      {!canEdit && (
        <p className="rounded-md border border-rule bg-paper-soft px-3 py-2 text-sm text-ink-soft">
          Du siehst die Einstellungen nur zur Ansicht. {vocab.crew} und Kategorien
          können nur {vocab.skipper} oder Admin bearbeiten.
        </p>
      )}
      {canEdit && !trip.retention_purged_at && <NameSection tripId={id} name={trip.name} />}
      {canEdit && (
        <DatesSection
          tripId={id}
          startDate={trip.start_date}
          endDate={trip.end_date}
        />
      )}
      {canEdit && (
        <TripTypeSection
          tripId={id}
          tripType={trip.trip_type === "other" ? "other" : "sailing"}
        />
      )}
      <CrewSection
        tripId={id}
        members={members}
        canEdit={canEdit}
        ownerId={trip.skipper_id}
        startDate={trip.start_date}
        endDate={trip.end_date}
        presenceBlindCount={presenceBlindCount}
        joinOptions={{ hasPlan: !!plan, items: items.map((i) => ({ id: i.id, label: i.label })) }}
        tripType={trip.trip_type === "other" ? "other" : "sailing"}
      />
      {canEdit && (
        <CurrencySection tripId={id} selected={trip.foreign_currencies ?? []} />
      )}
      {canEdit && (
        <PrepaymentPlanSection
          tripId={id}
          planExists={!!plan}
          declined={!!trip.prepayment_declined_at}
          tripType={trip.trip_type === "other" ? "other" : "sailing"}
        />
      )}
      <CategorySection tripId={id} categories={categories} canEdit={canEdit} />
      {canEdit && (
        <ArchiveBlock
          tripId={id}
          archived={trip.archived}
          canDelete={isOwnerOrAdmin}
          confirmName={
            trip.retention_purged_at || (trip.settlement_announced_at && trip.end_date < todayIso())
              ? trip.name
              : undefined
          }
        />
      )}
      {canEdit && !trip.retention_purged_at && <RetentionBlock tripId={id} canForce={isOwnerOrAdmin} />}
    </main>
  );
}
