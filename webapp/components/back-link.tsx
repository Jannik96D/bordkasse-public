import Link from "next/link";
import { ChevronLeft } from "lucide-react";

/** „Übersicht" oben links auf Seiten ohne Törn-Kopfzeile. */
export function BackLink() {
  return (
    <Link
      href="/"
      className="-ml-1 inline-flex min-h-touch items-center gap-1 rounded-md pr-2 text-sm text-ink-soft hover:text-primary"
    >
      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      Übersicht
    </Link>
  );
}
