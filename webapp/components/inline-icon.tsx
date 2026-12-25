import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Strich-Icon in Textgröße vor oder in einem Satz. Rein dekorativ, der Text trägt die Aussage. */
export function InlineIcon({ icon: Icon, className }: { icon: LucideIcon; className?: string }) {
  return <Icon className={cn("mr-1 inline h-[1.15em] w-[1.15em] align-[-0.2em]", className)} aria-hidden="true" />;
}
