"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, RotateCcw } from "lucide-react";
import { restoreTransaction } from "@/lib/actions/transactions";
import type { DeletedTransactionRow } from "@/lib/queries/transactions";
import { useToast } from "@/components/toast-provider";
import { formatDate, formatEuro } from "@/lib/utils";

/** Gelöschte Buchungen am Listenende, eingeklappt. */
export function DeletedTransactions({
  tripId,
  rows,
}: {
  tripId: string;
  rows: (DeletedTransactionRow & { can_restore: boolean })[];
}) {
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const { show } = useToast();
  const router = useRouter();

  if (rows.length === 0) return null;

  const restore = (id: string) => {
    setBusyId(id);
    startTransition(async () => {
      const res = await restoreTransaction(id, tripId).catch(() => null);
      if (res?.ok) show("Buchung wiederhergestellt.", { variant: "success" });
      else show(res?.message ?? "Keine Verbindung. Bitte erneut versuchen.", { variant: "error" });
      router.refresh();
    });
  };

  return (
    <details className="group mt-8 rounded-md border border-rule bg-paper-soft">
      <summary className="flex min-h-touch cursor-pointer items-center justify-between px-3 text-sm font-medium text-ink-soft">
        Gelöschte Buchungen ({rows.length})
        <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <ul className="space-y-2 border-t border-rule p-3">
        {rows.map((r) => {
          const title = r.description ?? (r.type === "credit" ? "Gutschrift" : "Ohne Beschreibung");
          return (
            <li key={r.id} className="flex items-center gap-3 rounded-md border border-rule bg-paper p-3">
              <div className="min-w-0 flex-1">
                <p className="break-words font-medium">{title}</p>
                <p className="mt-0.5 text-xs text-ink-soft">
                  {formatDate(r.date)} · {formatEuro(r.amount)}
                  {r.person_name && ` · ${r.person_name}`}
                </p>
              </div>
              {r.can_restore && (
                <button
                  type="button"
                  onClick={() => restore(r.id)}
                  disabled={pending}
                  aria-label={`${title}, ${formatEuro(r.amount)}: wiederherstellen`}
                  className="inline-flex min-h-touch shrink-0 items-center gap-1.5 rounded-md border border-rule px-3 text-sm font-medium text-primary hover:bg-paper-soft disabled:opacity-60"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden />
                  {pending && busyId === r.id ? "Stelle her …" : "Wiederherstellen"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
