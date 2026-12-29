"use client";

import { useActionState, useState } from "react";
import { Check, Pencil } from "lucide-react";
import { updateTripName, type NameUpdateState } from "@/lib/actions/trips";
import { useTripVocab } from "@/components/trip-vocab-provider";
import { InlineIcon } from "@/components/inline-icon";

const initial: NameUpdateState = { status: "idle" };

export function NameSection({ tripId, name }: { tripId: string; name: string }) {
  const [state, formAction, pending] = useActionState(updateTripName, initial);
  const [value, setValue] = useState(name);
  const vocab = useTripVocab();
  const dirty = value.trim() !== name;

  return (
    <section>
      <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold text-primary">
        <Pencil className="h-4 w-4" aria-hidden />
        {vocab.trip}name
      </h2>

      <form action={formAction} className="space-y-3 rounded-md border border-rule bg-paper p-4">
        <input type="hidden" name="trip_id" value={tripId} />
        <div>
          <label htmlFor="trip_name" className="block text-xs font-medium">
            Name
          </label>
          <input
            id="trip_name"
            name="name"
            required
            minLength={2}
            maxLength={80}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="mt-1 w-full rounded-md border border-rule bg-paper px-3 text-base outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
        </div>

        {state.status === "error" && (
          <p className="text-sm text-danger" role="alert">{state.message}</p>
        )}
        {state.status === "ok" && !dirty && (
          <p className="text-sm text-success" role="status"><InlineIcon icon={Check} />Gespeichert.</p>
        )}

        <button
          type="submit"
          disabled={pending || !dirty}
          className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-paper hover:bg-navy-dark disabled:opacity-60"
        >
          {pending ? "Speichere …" : "Name speichern"}
        </button>
      </form>
    </section>
  );
}
