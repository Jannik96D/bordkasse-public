import { ITEM_STATUS_META } from "@/lib/prepayments/item-ui";
import type { ItemCellStatus } from "@/lib/calc/prepayment-item-shares";
import { cn } from "@/lib/utils";

/** Zahlungsstatus als Kästchen mit Strich-Icon. Ohne `label` rein dekorativ (Text steht daneben). */
export function StatusMark({ status, label, className }: { status: ItemCellStatus; label?: string; className?: string }) {
  const { Icon, box } = ITEM_STATUS_META[status];
  return (
    <span
      className={cn("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border-2", box, className)}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <Icon className={cn("h-3.5 w-3.5", status === "underpaid" && "[&_path]:fill-current")} strokeWidth={2.5} aria-hidden="true" />
    </span>
  );
}
