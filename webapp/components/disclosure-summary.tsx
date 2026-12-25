import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/** Kopfzeile eines Aufklappers. Der Pfeil dreht sich per CSS (globals.css), ein `group` am <details> ist unnötig. */
export function DisclosureSummary({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <summary
      className={cn(
        "flex min-h-touch cursor-pointer items-center justify-between gap-2 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30",
        className,
      )}
    >
      <span className="min-w-0">{children}</span>
      <ChevronDown className="disclosure-chevron h-4 w-4 shrink-0 text-ink-soft transition-transform" aria-hidden="true" />
    </summary>
  );
}
