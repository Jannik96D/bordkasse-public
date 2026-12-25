/**
 * Wessen Zahlungsdaten darf eine Person auf der Schuldenseite sehen?
 *
 * Nur die der Personen, denen sie laut VERSCHICKTER Abrechnung Geld schuldet.
 * Ist seither etwas geändert (`changesPendingSince`), bleiben die Daten
 * verborgen, bis die Update-Mail raus ist: sonst könnte sich jedes
 * Crewmitglied mit einer erfundenen Ausgabe eine Schuld bei einer beliebigen
 * Person anlegen, deren IBAN lesen und die Ausgabe wieder löschen, ohne dass
 * es jemand merkt.
 */
export function payableDebts<D extends { from_person_id: string }>(args: {
  debts: D[];
  personId: string | null | undefined;
  announcedAt: string | null | undefined;
  changesPendingSince: string | null | undefined;
}): { visible: D[]; waitingForUpdate: boolean } {
  const mine = args.personId && args.announcedAt ? args.debts.filter((d) => d.from_person_id === args.personId) : [];
  if (args.changesPendingSince) return { visible: [], waitingForUpdate: mine.length > 0 };
  return { visible: mine, waitingForUpdate: false };
}
