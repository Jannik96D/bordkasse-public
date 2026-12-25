/** Lade-Skeleton für die Anzahlungsseite: gleicher Rahmen wie die Seite, damit nichts springt. */
export default function Loading() {
  return (
    <main className="mx-auto max-w-2xl px-4 pb-24 pt-4" aria-hidden="true">
      <div className="mb-4 h-6 w-36 animate-pulse rounded bg-navy-light" />
      <div className="space-y-4">
        {["h-28", "h-72", "h-40"].map((h) => (
          <div key={h} className={`${h} animate-pulse rounded-lg border border-rule bg-paper-soft`} />
        ))}
      </div>
    </main>
  );
}
