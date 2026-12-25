"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2, UserPlus } from "lucide-react";
import { savePrepaymentPlan, saveTranches } from "@/lib/actions/prepayments";
import { inviteMember } from "@/lib/actions/trip-members";
import { defaultWhatsappTemplate } from "@/lib/prepayments/whatsapp";
import { formatEuro, formatAmount, parseAmountDe, todayIso } from "@/lib/utils";
import { InfoTooltip } from "@/components/info-tooltip";
import { tripVocab, type TripType, type TripVocab } from "@/lib/trip-vocab";
import type {
  PrepaymentPlan,
  CabinType,
  Tranche,
  Obligation,
} from "@/lib/queries/prepayments";
import type { PrepaymentSplitMethod } from "@/lib/validation/prepayment-schema";

interface MemberLite { id: string; display_name: string }

interface Props {
  tripId: string;
  tripType?: TripType;
  members: MemberLite[];
  plan: PrepaymentPlan | null;
  cabins: CabinType[];
  tranches: Tranche[];
  obligations: Obligation[];
  /** Personen, die nicht mitzahlen (gleichmäßig/zeitanteilig). */
  excludedIds?: string[];
}

interface CabinDraft {
  /** Stable Client-ID: für neue Kojen client-seitig per crypto.randomUUID() generiert,
   *  bestehende DB-Kojen erben ihre echte UUID. Wird im Cabin-Dropdown als value verwendet. */
  id: string;
  label: string;
  price_per_person: string;
  capacity: string;
}

interface TrancheDraft {
  id?: string;
  due_date: string;
  percent: string;
}

export function PrepaymentWizard({ tripId, tripType = "sailing", members, plan, cabins, tranches, obligations, excludedIds = [] }: Props) {
  const vocab = tripVocab(tripType);
  const router = useRouter();
  const [step, setStep] = useState<1 | 2>(1);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const [splitMethod, setSplitMethod] = useState<PrepaymentSplitMethod>(plan?.split_method ?? "kojen");
  // Bestandspläne aus der Zeit, in der das Feld optional war, tragen 0 — als
  // „0,00" wäre das ein Wert, der nach Absicht aussieht. Leer lassen, damit
  // Platzhalter, Σ-Übernahme-Button und Pflicht-Hinweis greifen.
  const [totalAmount, setTotalAmount] = useState(
    plan && plan.total_amount > 0 ? formatAmount(plan.total_amount) : "",
  );
  const [advancerId, setAdvancerId] = useState<string>(plan?.advancer_person_id ?? "");
  const [weroId, setWeroId] = useState(plan?.wero_id ?? "");
  const [whatsappTemplate, setWhatsappTemplate] = useState(plan?.whatsapp_template ?? defaultWhatsappTemplate(vocab));

  // Cabin-Drafts: neue Kojen bekommen client-seitig eine UUID, damit der
  // Dropdown sie eindeutig identifizieren kann (sonst kollidieren alle neuen
  // Kojen mit "value=''" und sind nicht zuordnenbar). Der Server nimmt die
  // ID per UPSERT, neue Rows werden mit dieser ID eingefügt.
  const [cabinDrafts, setCabinDrafts] = useState<CabinDraft[]>(
    cabins.length > 0
      ? cabins.map((c) => ({ id: c.id, label: c.label, price_per_person: formatAmount(c.price_per_person), capacity: String(c.capacity) }))
      : [{ id: crypto.randomUUID(), label: vocab.cabinDefaultLabel, price_per_person: "", capacity: "2" }],
  );

  // Cabin-/Manual-Assignment pro Crew-Member
  const [memberCabin, setMemberCabin] = useState<Record<string, string | "">>(() => {
    const m: Record<string, string | ""> = {};
    for (const o of obligations) m[o.person_id] = o.cabin_type_id ?? "";
    return m;
  });
  const [memberManual, setMemberManual] = useState<Record<string, string>>(() => {
    const m: Record<string, string> = {};
    for (const o of obligations) m[o.person_id] = formatAmount(o.total_amount);
    return m;
  });

  // Abgewählte statt Ausgewählte: neu angelegte Crew ist damit angehakt.
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set(excludedIds));

  // Tranchen
  const [trancheDrafts, setTrancheDrafts] = useState<TrancheDraft[]>(
    tranches.length > 0
      ? tranches.map((t) => ({
          id: t.id,
          due_date: t.due_date,
          percent: t.percent.toString().replace(".", ","),
        }))
      : [
          // Labels werden beim Speichern automatisch aus der Position abgeleitet
          // (siehe trancheLabel) — kein eigenes Draft-Feld nötig.
          { due_date: todayIso(), percent: "30" },
          { due_date: todayIso(), percent: "70" },
        ],
  );

  const percentSum = useMemo(
    () => trancheDrafts.reduce((s, t) => s + Number(t.percent.replace(",", ".") || 0), 0),
    [trancheDrafts],
  );

  // Die Gesamtsumme ist bei JEDER Methode Pflicht: bei „gleichmäßig"/
  // „zeitanteilig" wird das Soll daraus berechnet, bei „individuell"/„kojen"
  // ist sie das Charter-Soll (was die vorstreckende Person dem Anbieter schuldet).
  // Sie durfte dort früher leer bleiben und landete als 0 in der DB — womit
  // Tranchen-Vorbelegung (Betrag 0,00 €), Charter-Banner, Fortschritts-Prozent
  // und die Vorstrecker-Erinnerung mit 0 rechneten. Bewusst NICHT automatisch
  // aus Σ Soll abgeleitet: dann wäre nach dem ersten Speichern nicht mehr
  // unterscheidbar, ob die Zahl abgeleitet oder gewollt ist, und eine später
  // geänderte Koje/Einzelsumme würde still von der Plansumme weglaufen.
  const totalAmountNum = parseAmountDe(totalAmount) ?? 0;
  const percentValid = Math.abs(percentSum - 100) <= 0.01;

  // Tranchen werden automatisch durchnummeriert (schlankes Design, kein freies
  // Label-Tippen): alle bis auf die letzte heißen „N. Anzahlung", die letzte
  // „Endzahlung". Bei nur einer Tranche → „Endzahlung".
  const trancheLabel = (index: number, total: number) =>
    index === total - 1 ? "Endzahlung" : `${index + 1}. Anzahlung`;

  function savePlan(onSuccess?: () => void) {
    setError(null);
    const obligationsPayload = members.map((m) => {
      if (splitMethod === "kojen") {
        return { person_id: m.id, total_amount: 0, cabin_type_id: memberCabin[m.id] || null };
      }
      if (splitMethod === "individuell") {
        return { person_id: m.id, total_amount: parseAmountDe(memberManual[m.id] ?? "") ?? 0 };
      }
      return { person_id: m.id, total_amount: 0 };
    });

    const payload = {
      trip_id: tripId,
      split_method: splitMethod,
      total_amount: totalAmountNum,
      advancer_person_id: advancerId || null,
      wero_id: weroId || "",
      whatsapp_template: whatsappTemplate || "",
      cabin_types: splitMethod === "kojen"
        ? cabinDrafts.map((c, i) => ({
            id: c.id,
            label: c.label,
            price_per_person: parseAmountDe(c.price_per_person) ?? 0,
            capacity: Number(c.capacity) || 1,
            sort_order: i,
          }))
        : [],
      obligations: obligationsPayload,
      participant_ids:
        splitMethod === "gleichmaessig" || splitMethod === "zeitanteilig"
          ? members.filter((m) => !excluded.has(m.id)).map((m) => m.id)
          : undefined,
    };

    const fd = new FormData();
    fd.set("payload", JSON.stringify(payload));

    startTransition(async () => {
      const res = await savePrepaymentPlan({ status: "idle" }, fd);
      if (res.status === "error") {
        setError(res.message);
      } else {
        onSuccess?.();
      }
    });
  }

  // Doppelklick-Sperre (Review-Fund): `pending` aus useTransition wirkt erst
  // nach dem nächsten Render — ein zweiter Klick davor schickte saveTranches
  // doppelt ab. Die Ref sperrt synchron, bis der Request zurück ist.
  const finishingRef = useRef(false);

  function saveTranchesAndFinish() {
    if (finishingRef.current) return;
    setError(null);
    if (!percentValid) {
      setError(`Summe aller Tranchenprozente muss 100 % ergeben (aktuell: ${percentSum.toFixed(1)} %).`);
      return;
    }
    const payload = {
      trip_id: tripId,
      tranches: trancheDrafts.map((t, i) => ({
        id: t.id,
        due_date: t.due_date,
        // Label automatisch aus der Position ableiten (durchnummeriert).
        label: trancheLabel(i, trancheDrafts.length),
        percent: Number(t.percent.replace(",", ".")),
        wero_request_link: "",
        sort_order: i,
      })),
    };
    const fd = new FormData();
    fd.set("payload", JSON.stringify(payload));
    finishingRef.current = true;
    startTransition(async () => {
      try {
        const res = await saveTranches({ status: "idle" }, fd);
        if (res.status === "error") {
          setError(res.message);
          finishingRef.current = false;
        } else {
          // Bleibt gesperrt: die Seite wechselt gleich.
          router.push(`/trips/${tripId}/prepayments`);
          router.refresh();
        }
      } catch {
        setError("Verbindung unterbrochen. Bitte erneut versuchen.");
        finishingRef.current = false;
      }
    });
  }

  // Live-Preview der Kojen-Belegung
  const cabinCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const m of members) {
      const cid = memberCabin[m.id];
      if (cid) c[cid] = (c[cid] ?? 0) + 1;
    }
    return c;
  }, [memberCabin, members]);

  // Σ der zugeordneten Kojenpreise — wird gegen die Gesamtsumme geprüft, damit
  // der Skipper merkt, wenn die Kojen nicht die ganze Anzahlung abdecken (Rest
  // landet sonst stillschweigend in der Bordkasse).
  const cabinSum = useMemo(() => {
    const priceById = new Map(
      cabinDrafts.map((c) => [c.id, parseAmountDe(c.price_per_person) ?? 0]),
    );
    return members.reduce((s, m) => s + (priceById.get(memberCabin[m.id] ?? "") ?? 0), 0);
  }, [cabinDrafts, memberCabin, members]);

  // Σ der manuell getippten Sollbeträge („individuell") — dieselbe Rolle wie
  // cabinSum bei „kojen".
  const manualSum = useMemo(
    () =>
      members.reduce(
        (s, m) => s + (parseAmountDe(memberManual[m.id] ?? "") ?? 0),
        0,
      ),
    [memberManual, members],
  );

  // Vorschlag für die Gesamtsumme: bei „individuell"/„kojen" kennt der Wizard
  // Σ Soll und kann sie per Klick übernehmen, damit die Pflicht-Gesamtsumme
  // kein Abtippen bedeutet. 0 = kein Vorschlag (Methode leitet das Soll aus
  // der Gesamtsumme ab, ein Vorschlag wäre zirkulär).
  const suggestedTotal =
    splitMethod === "kojen" ? cabinSum : splitMethod === "individuell" ? manualSum : 0;
  const suggestionDiffers =
    suggestedTotal > 0.005 && Math.abs(suggestedTotal - totalAmountNum) > 0.005;

  return (
    <div className="space-y-4">
      <ol className="flex items-center gap-3 text-sm">
        <li className={step === 1 ? "font-semibold text-primary" : "text-ink-soft"}>1. Aufteilung</li>
        <li className="text-ink-soft">→</li>
        <li className={step === 2 ? "font-semibold text-primary" : "text-ink-soft"}>2. Tranchen</li>
      </ol>

      {step === 1 && (
        <section className="space-y-4 rounded-lg border border-rule bg-paper p-5">
          <label className="block text-sm">
            <span className="text-ink-soft">Gesamtsumme der Anzahlung (€)</span>
            <input
              inputMode="decimal"
              value={totalAmount}
              onChange={(e) => setTotalAmount(e.target.value)}
              placeholder="z.B. 3.700,00"
              className="mt-1 w-full rounded-md border border-rule px-3 py-2 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <span className="mt-1 block text-xs text-ink-soft">
              Was dem {vocab.provider} insgesamt geschuldet wird.
            </span>
          </label>

          {/* Bei „individuell"/„kojen" kennt der Wizard Σ Soll — ein Klick
              übernimmt sie, damit die Pflicht-Gesamtsumme kein Abtippen ist. */}
          {suggestionDiffers && (
            <button
              type="button"
              onClick={() => setTotalAmount(formatAmount(suggestedTotal))}
              className="min-h-touch rounded-md border border-primary/30 bg-navy-light/30 px-3 py-2 text-xs font-medium text-primary hover:bg-navy-light/60"
            >
              Σ Soll übernehmen ({formatEuro(suggestedTotal)})
            </button>
          )}

          <label className="block text-sm">
            <span className="text-ink-soft">
              Aufteilungsmethode
              <InfoTooltip
                label="Wie werden die Sollbeträge berechnet?"
                text={`Bei „Gleichmäßig“ und „Zeitanteilig“ werden die Sollbeträge automatisch aus der Gesamtsumme und der Anwesenheit der ${vocab.crew} berechnet. Bei „Individuell“ und „Nach Kojen“ gibst du sie pro Person bzw. pro Koje vor.`}
              />
            </span>
            <select
              value={splitMethod}
              onChange={(e) => setSplitMethod(e.target.value as PrepaymentSplitMethod)}
              className="mt-1 w-full rounded-md border border-rule px-3 py-2"
            >
              <option value="gleichmaessig">Gleichmäßig auf alle</option>
              <option value="zeitanteilig">Zeitanteilig (nach Bordtagen)</option>
              <option value="individuell">Individuell (pro Person)</option>
              <option value="kojen">Nach {vocab.cabinPlural}</option>
            </select>
          </label>

          {splitMethod === "kojen" && (
            <div className="space-y-3">
              <p className="text-sm font-medium text-primary">{vocab.cabinPlural}typen</p>
              {cabinDrafts.map((c, idx) => (
                <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12 sm:items-end">
                  <label className="col-span-5 text-sm">
                    <span className="text-xs text-ink-soft">{vocab.cabinPlural}typ</span>
                    <input
                      value={c.label}
                      onChange={(e) => setCabinDrafts(cabinDrafts.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))}
                      className="mt-1 w-full rounded-md border border-rule px-2 py-1.5"
                    />
                  </label>
                  <label className="col-span-4 text-sm">
                    <span className="text-xs text-ink-soft">€ pro Person</span>
                    <input
                      inputMode="decimal"
                      value={c.price_per_person}
                      onChange={(e) => setCabinDrafts(cabinDrafts.map((x, i) => (i === idx ? { ...x, price_per_person: e.target.value } : x)))}
                      className="mt-1 w-full rounded-md border border-rule px-2 py-1.5"
                    />
                  </label>
                  <label className="col-span-2 text-sm">
                    <span className="text-xs text-ink-soft">Plätze</span>
                    <input
                      type="number"
                      min={1}
                      value={c.capacity}
                      onChange={(e) => setCabinDrafts(cabinDrafts.map((x, i) => (i === idx ? { ...x, capacity: e.target.value } : x)))}
                      className="mt-1 w-full rounded-md border border-rule px-2 py-1.5"
                    />
                  </label>
                  <button
                    onClick={() => setCabinDrafts(cabinDrafts.filter((_, i) => i !== idx))}
                    className="col-span-1 inline-flex h-9 min-h-touch min-w-touch items-center justify-center justify-self-end rounded-md border border-rule text-ink-soft hover:text-danger sm:justify-self-auto"
                    title="Entfernen"
                    type="button"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => setCabinDrafts([...cabinDrafts, { id: crypto.randomUUID(), label: "", price_per_person: "", capacity: "2" }])}
                className="inline-flex items-center gap-1 rounded-md border border-rule px-3 py-1.5 text-sm hover:border-primary/40"
              >
                <Plus className="h-4 w-4" /> {vocab.cabin} hinzufügen
              </button>

              <p className="text-sm font-medium text-primary">Zuordnung {vocab.crew} → {vocab.cabin}</p>
              <CrewQuickAdd tripId={tripId} memberCount={members.length} vocab={vocab} />
              <ul className="space-y-2">
                {members.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-3 rounded-md border border-rule px-3 py-2 text-sm">
                    <span className="font-medium">{m.display_name}</span>
                    <select
                      value={memberCabin[m.id] ?? ""}
                      onChange={(e) => setMemberCabin({ ...memberCabin, [m.id]: e.target.value })}
                      className="rounded-md border border-rule px-2 py-1"
                    >
                      <option value="">— keine —</option>
                      {cabinDrafts.map((c, i) => (
                        <option key={c.id} value={c.id}>
                          {c.label || `${vocab.cabin} ${i + 1}`} {c.price_per_person ? `(${c.price_per_person} €)` : ""}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>

              {Object.entries(cabinCounts).length > 0 && (
                <ul className="text-xs text-ink-soft">
                  {cabinDrafts.map((c) => {
                    const used = cabinCounts[c.id] ?? 0;
                    const over = used > Number(c.capacity);
                    return (
                      <li key={c.id} className={over ? "text-danger" : undefined}>
                        {c.label || `(${vocab.cabin})`}: {used} / {c.capacity} belegt {over && " — Überbelegung!"}
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* Nicht-blockierender Hinweis: weichen Σ Kojen und Gesamtsumme
                  ab, landet die Differenz in der Bordkasse statt im Anzahlungs-
                  Pool. Nur zeigen, wenn eine Gesamtsumme gesetzt ist. */}
              {totalAmountNum > 0 && Math.abs(cabinSum - totalAmountNum) > 0.005 && (
                <p className="rounded-md border border-gold/30 bg-gold-soft px-3 py-2 text-xs text-ink" role="status">
                  Σ {vocab.cabinPlural} {formatEuro(cabinSum)} weicht von der Gesamtsumme {formatEuro(totalAmountNum)} ab
                  {cabinSum < totalAmountNum
                    ? ` — die Differenz läuft über die ${vocab.kitty}.`
                    : ` — die ${vocab.cabinPlural} übersteigen die Gesamtsumme, bitte Preise prüfen.`}
                </p>
              )}
            </div>
          )}

          {splitMethod === "individuell" && (
            <div className="space-y-2">
              <p className="text-sm font-medium text-primary">Soll pro Person</p>
              <CrewQuickAdd tripId={tripId} memberCount={members.length} vocab={vocab} />
              {members.map((m) => (
                <label key={m.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="font-medium">{m.display_name}</span>
                  <input
                    inputMode="decimal"
                    value={memberManual[m.id] ?? ""}
                    onChange={(e) => setMemberManual({ ...memberManual, [m.id]: e.target.value })}
                    placeholder="€"
                    className="w-32 rounded-md border border-rule px-2 py-1 text-right"
                  />
                </label>
              ))}
              <p className="text-xs text-ink-soft">
                Summe: <strong>{formatEuro(manualSum)}</strong>
              </p>

              {/* Gleicher nicht-blockierender Abgleich wie bei „kojen": weicht
                  Σ Soll von der Gesamtsumme ab, läuft die Differenz über die
                  Bordkasse. Hier fehlte der Hinweis bisher komplett. */}
              {totalAmountNum > 0 && Math.abs(manualSum - totalAmountNum) > 0.005 && (
                <p className="rounded-md border border-gold/30 bg-gold-soft px-3 py-2 text-xs text-ink" role="status">
                  Σ Soll {formatEuro(manualSum)} weicht von der Gesamtsumme {formatEuro(totalAmountNum)} ab
                  {manualSum < totalAmountNum
                    ? ` — die Differenz läuft über die ${vocab.kitty}.`
                    : " — die Einzelbeträge übersteigen die Gesamtsumme, bitte prüfen."}
                </p>
              )}
            </div>
          )}

          {(splitMethod === "gleichmaessig" || splitMethod === "zeitanteilig") && (
            <div className="space-y-3">
              <CrewQuickAdd tripId={tripId} memberCount={members.length} vocab={vocab} />
              <fieldset className="rounded-md border border-rule p-3 text-sm">
                <legend className="px-1 text-ink-soft">Wer zahlt mit?</legend>
                <ul>
                  {members.map((m) => (
                    <li key={m.id}>
                      <label className="flex min-h-[44px] items-center gap-3">
                        <input
                          type="checkbox"
                          checked={!excluded.has(m.id)}
                          onChange={(e) =>
                            setExcluded((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.delete(m.id);
                              else next.add(m.id);
                              return next;
                            })
                          }
                          className="h-5 w-5 accent-primary"
                        />
                        <span className="min-w-0 truncate">{m.display_name}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            </div>
          )}

          <label className="block text-sm">
            <span className="text-ink-soft">
              Wer streckt vor?
              <InfoTooltip
                label="Wer streckt vor?"
                text={`Wer die ${vocab.prepayment} an den Anbieter vorstreckt. Alle Anzahlungen der ${vocab.crew} werden an diese Person verbucht; ihren eigenen Anteil kann sie bilanzneutral als Selbstverrechnung abhaken. Default ist ${vocab.skipper === "Skipper" ? "der Törn-Skipper" : "die Reiseleitung"}.`}
              />
            </span>
            <select
              value={advancerId}
              onChange={(e) => setAdvancerId(e.target.value)}
              className="mt-1 w-full rounded-md border border-rule px-3 py-2"
            >
              <option value="">— {vocab.skipper === "Skipper" ? "Törn-Skipper" : "Reiseleitung"} (Default) —</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>{m.display_name}</option>
              ))}
            </select>
          </label>

          <label className="block text-sm">
            <span className="text-ink-soft">Wero der vorstreckenden Person: Handynummer oder E-Mail-Adresse (optional)</span>
            <input
              value={weroId}
              onChange={(e) => setWeroId(e.target.value)}
              placeholder="z. B. +49 151 … oder name@example.com"
              className="mt-1 w-full rounded-md border border-rule px-3 py-2"
            />
          </label>

          <details className="text-sm">
            <summary className="cursor-pointer text-ink-soft">WhatsApp-Vorlage</summary>
            <textarea
              value={whatsappTemplate}
              onChange={(e) => setWhatsappTemplate(e.target.value)}
              rows={10}
              className="mt-2 w-full rounded-md border border-rule p-3 font-mono text-xs"
            />
            <p className="mt-1 text-xs text-ink-soft">
              Platzhalter: {`{{name}}, {{tranche_label}}, {{trip_name}}, {{amount}}, {{due_date}}, {{wero_link_or_id}}`}
              <InfoTooltip
                label="Hinweis zum Wero-Platzhalter"
                text="Für {{wero_link_or_id}} setzt die App die Handynummer oder E-Mail-Adresse ein, die oben bei Wero eingetragen ist."
              />
            </p>
          </details>

          {error && <p role="alert" className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}

          {totalAmountNum <= 0 && (
            <p className="text-xs text-ink-soft">
              Trage zuerst eine Gesamtsumme &gt; 0 € ein — sie ist das Soll
              gegenüber dem {vocab.provider}
              {/* Der Zusatz hängt an der METHODE, nicht an `suggestedTotal`:
                  bei „kojen"/„individuell" ist Σ Soll am Anfang noch 0 (keine
                  Preise eingetragen), und der Satz „daraus werden die
                  Sollbeträge berechnet" wäre dort genau der Irrtum, den dieser
                  Änderungssatz aufräumt. */}
              {splitMethod === "kojen" || splitMethod === "individuell"
                ? `, die Sollbeträge der ${vocab.crew} kommen aus den Beträgen unten.`
                : `, aus dem auch die Sollbeträge der ${vocab.crew} berechnet werden.`}
            </p>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              disabled={pending || totalAmountNum <= 0}
              onClick={() => savePlan(() => setStep(2))}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-paper hover:bg-navy-dark disabled:opacity-50"
            >
              Speichern & weiter zu Tranchen
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="space-y-3 rounded-lg border border-rule bg-paper p-5">
          <p className="text-sm text-ink-soft">
            Definiere, wann welcher Anteil fällig ist. Summe muss 100 % ergeben.
          </p>
          {trancheDrafts.map((t, idx) => (
            <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12 sm:items-end">
              <div className="text-sm sm:col-span-4">
                <span className="text-xs text-ink-soft">Bezeichnung</span>
                <p className="mt-1 truncate py-1.5 font-medium text-primary">
                  {trancheLabel(idx, trancheDrafts.length)}
                </p>
              </div>
              <label className="text-sm sm:col-span-4">
                <span className="text-xs text-ink-soft">Fällig am</span>
                <input
                  type="date"
                  value={t.due_date}
                  onChange={(e) => setTrancheDrafts(trancheDrafts.map((x, i) => (i === idx ? { ...x, due_date: e.target.value } : x)))}
                  className="mt-1 w-full rounded-md border border-rule px-2 py-1.5"
                />
              </label>
              <label className="text-sm sm:col-span-3">
                <span className="text-xs text-ink-soft">Anteil %</span>
                <input
                  inputMode="decimal"
                  value={t.percent}
                  onChange={(e) => setTrancheDrafts(trancheDrafts.map((x, i) => (i === idx ? { ...x, percent: e.target.value } : x)))}
                  className="mt-1 w-full rounded-md border border-rule px-2 py-1.5"
                />
              </label>
              <button
                onClick={() => setTrancheDrafts(trancheDrafts.filter((_, i) => i !== idx))}
                className="col-span-1 inline-flex h-9 min-h-touch min-w-touch items-center justify-center justify-self-end rounded-md border border-rule text-ink-soft hover:text-danger sm:justify-self-auto"
                title="Entfernen"
                type="button"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setTrancheDrafts([...trancheDrafts, { due_date: todayIso(), percent: "0" }])}
            className="inline-flex items-center gap-1 rounded-md border border-rule px-3 py-1.5 text-sm hover:border-primary/40"
          >
            <Plus className="h-4 w-4" /> Tranche hinzufügen
          </button>

          <p className={`text-sm ${Math.abs(percentSum - 100) > 0.01 ? "text-danger" : "text-ink-soft"}`}>
            Summe: <strong>{percentSum.toFixed(1)} %</strong> (muss 100 % ergeben)
          </p>

          {/* Benachrichtigung (PR6): der Server verschickt die Mail beim ersten
              Fertigstellen genau einmal (Claim crew_notified_at, 0062). */}
          <p className="rounded-md bg-paper-soft px-3 py-2 text-xs text-ink-soft">
            {tranches.length === 0
              ? `Beim Fertigstellen bekommt jede Person mit Anteil automatisch eine Mail mit ihrem Betrag, den Raten und Fristen.`
              : `Änderungen verschicken keine Mail. Informiere die ${vocab.crew} danach auf der Anzahlungs-Seite über „${vocab.crew} informieren“.`}
          </p>

          {error && <p role="alert" className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="rounded-md border border-rule px-4 py-2 text-sm hover:bg-navy-light/30"
            >
              Zurück
            </button>
            <button
              type="button"
              disabled={pending || trancheDrafts.length === 0 || !percentValid}
              onClick={saveTranchesAndFinish}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-paper hover:bg-navy-dark disabled:opacity-50"
            >
              Fertig stellen
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────
// CrewQuickAdd — Inline-Anlage neuer Crew direkt im Wizard.
// Spart den Detour über Settings, wenn der Skipper den Anzahlungsplan
// noch vor dem eigentlichen Crew-Onboarding erstellt.
// ────────────────────────────────────────────────────────────────────────
function CrewQuickAdd({ tripId, memberCount, vocab }: { tripId: string; memberCount: number; vocab: TripVocab }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function add() {
    setError(null);
    setSuccess(null);
    setWarning(null);
    if (!name.trim() && !email.trim()) {
      setError("Mindestens Name oder E-Mail angeben.");
      return;
    }
    const fd = new FormData();
    fd.set("trip_id", tripId);
    fd.set("email", email.trim());
    fd.set("display_name", name.trim());
    startTransition(async () => {
      const res = await inviteMember({ status: "idle" }, fd);
      if (res.status === "error") {
        setError(res.message);
      } else {
        setSuccess(`„${name.trim() || email.trim()}" hinzugefügt.`);
        if (res.status === "ok" && res.warning) setWarning(res.warning);
        setName("");
        setEmail("");
        // Server-Component neu rendern lassen, damit der neue Member
        // in der Zuordnungs-Liste + Vorstrecker-Dropdown erscheint.
        router.refresh();
      }
    });
  }

  return (
    <details className="rounded-md border border-dashed border-primary/30 bg-navy-light/20 p-3 text-sm">

      <summary className="cursor-pointer text-primary">
        <UserPlus className="mr-1 inline h-4 w-4" />
        {vocab.addMember}
        <span className="ml-2 text-xs font-normal text-ink-soft">(aktuell {memberCount})</span>
      </summary>
      <div className="mt-3 space-y-2">
        <label className="block">
          <span className="text-xs text-ink-soft">Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="z.B. Lucas"
            className="mt-1 w-full rounded-md border border-rule bg-paper px-3 py-1.5"
          />
        </label>
        <label className="block">
          <span className="text-xs text-ink-soft">E-Mail (optional, ermöglicht Login)</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="lucas@example.com"
            className="mt-1 w-full rounded-md border border-rule bg-paper px-3 py-1.5"
          />
        </label>
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
        {success && <p role="status" className="text-xs text-success">{success}</p>}
        {warning && (
          <p role="status" className="rounded-md border border-gold/30 bg-gold-soft px-2 py-1 text-xs text-ink">
            ⚠ {warning}
          </p>
        )}
        <button
          type="button"
          onClick={add}
          disabled={pending}
          className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-paper hover:bg-navy-dark disabled:opacity-50"
        >
          {pending ? "Lege an …" : `${vocab.crew} hinzufügen`}
        </button>
        <p className="text-xs text-ink-soft">
          Ohne E-Mail wird die Person als Ghost angelegt (kein Login, aber Anzahlungssoll und WhatsApp-Texte gehen trotzdem).
        </p>
      </div>
    </details>
  );
}
