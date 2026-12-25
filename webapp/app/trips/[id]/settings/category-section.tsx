"use client";

import { useActionState, useState, useTransition } from "react";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";
import {
  addCategory,
  removeCategory,
  renameCategory,
  setCategoryIcon,
  type CatState,
} from "@/lib/actions/categories";
import type { CategoryRow } from "@/lib/queries/trips";
import { CategoryIcon } from "@/components/category-icon";
import { IconPicker } from "@/components/icon-picker";
import {
  iconForCategoryName,
  isCategoryIconName,
  type CategoryIconName,
} from "@/lib/categories/icons";
import { useConfirm } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast-provider";

const initial: CatState = { status: "idle" };

export function CategorySection({
  tripId,
  categories,
  canEdit,
}: {
  tripId: string;
  categories: CategoryRow[];
  canEdit: boolean;
}) {
  const [state, formAction, pending] = useActionState(addCategory, initial);
  const [, startTransition] = useTransition();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  const handlePick = (categoryId: string, icon: CategoryIconName) => {
    startTransition(() => {
      setCategoryIcon(categoryId, icon, tripId);
    });
  };

  const handleRemove = async (c: CategoryRow) => {
    const ok = await confirm({
      title: `Kategorie „${c.name}" löschen?`,
      body: "Buchungen dieser Kategorie bleiben erhalten, stehen danach aber ohne Kategorie da. Für einen anderen Namen tippe die Kategorie an und benenne sie um.",
      confirmLabel: "Löschen",
      danger: true,
    });
    if (!ok) return;
    startTransition(() => {
      removeCategory(c.id, tripId);
    });
  };

  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold text-primary">Kategorien</h2>

      <ul className="space-y-2">
        {categories.map((c) => {
          const expanded = expandedId === c.id;
          const currentIcon: CategoryIconName = isCategoryIconName(c.icon)
            ? c.icon
            : iconForCategoryName(c.name);
          return (
            <li key={c.id} className="rounded-md border border-rule bg-paper">
              <div className="flex items-center justify-between gap-1 px-3 py-1">
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : c.id)}
                    className="flex flex-1 items-center gap-2 text-left"
                    aria-expanded={expanded}
                    aria-label={`${c.name} bearbeiten (Name und Icon)`}
                  >
                    <span className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-rule">
                      <CategoryIcon icon={c.icon} name={c.name} className="h-4 w-4 text-primary" />
                    </span>
                    <span className="flex-1">{c.name}</span>
                    {expanded ? (
                      <ChevronUp className="h-4 w-4 text-ink-soft" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-ink-soft" />
                    )}
                  </button>
                ) : (
                  <div className="flex flex-1 items-center gap-2">
                    <CategoryIcon icon={c.icon} name={c.name} className="h-5 w-5 text-primary" />
                    <span>{c.name}</span>
                  </div>
                )}
                {canEdit && (
                  <button
                    onClick={() => handleRemove(c)}
                    className="-mr-3 inline-flex min-w-touch items-center justify-center text-ink-soft hover:text-danger"
                    aria-label={`Kategorie ${c.name} löschen`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
              {canEdit && expanded && (
                <div className="space-y-4 border-t border-rule p-3">
                  <RenameForm key={c.name} tripId={tripId} category={c} />
                  <IconPicker
                    value={currentIcon}
                    onChange={(icon) => handlePick(c.id, icon)}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {canEdit && (
        <form action={formAction} className="mt-4 space-y-3 rounded-md border border-rule bg-paper-soft p-3">
          <input type="hidden" name="trip_id" value={tripId} />

          <div>
            <label className="block text-sm font-medium">Icon</label>
            <div className="mt-2">
              <IconPicker name="icon" defaultValue="Tag" />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              name="name"
              required
              maxLength={40}
              placeholder="Neue Kategorie …"
              className="min-w-0 flex-1 rounded-md border border-rule bg-paper px-3 py-2 text-base outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
            <button
              type="submit"
              disabled={pending}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-2 text-sm font-medium text-paper hover:bg-navy-dark disabled:opacity-60"
            >
              <Plus className="h-4 w-4" />
              Hinzufügen
            </button>
          </div>

          {state.status === "error" && (
            <p className="text-sm text-danger" role="alert">{state.message}</p>
          )}
        </form>
      )}
      {confirmDialog}
    </section>
  );
}

function RenameForm({ tripId, category }: { tripId: string; category: CategoryRow }) {
  const [name, setName] = useState(category.name);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { show } = useToast();
  const inputId = `category-name-${category.id}`;
  const trimmed = name.trim();

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        startTransition(async () => {
          const res = await renameCategory(category.id, trimmed, tripId);
          if (res.ok) show("Kategorie umbenannt.", { variant: "success" });
          else setError(res.message);
        });
      }}
    >
      <label htmlFor={inputId} className="block text-sm font-medium">
        Name
      </label>
      <div className="mt-1 flex items-center gap-2">
        <input
          id={inputId}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={40}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${inputId}-error` : undefined}
          className="min-h-touch min-w-0 flex-1 rounded-md border border-rule bg-paper px-3 text-base outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
        />
        <button
          type="submit"
          disabled={pending || !trimmed || trimmed === category.name}
          className="min-h-touch rounded-md bg-primary px-4 text-sm font-medium text-paper hover:bg-navy-dark disabled:opacity-60"
        >
          {pending ? "Speichere …" : "Speichern"}
        </button>
      </div>
      {error && (
        <p id={`${inputId}-error`} className="mt-1 text-sm text-danger" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
