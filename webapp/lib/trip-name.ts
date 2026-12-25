const normalize = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[‘’‚ʼ´`]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/[‐‑‒–—]/g, "-")
    .trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Bestätigung beim endgültigen Löschen: stimmt die Eingabe mit dem Törnnamen
 * überein? Groß-/Kleinschreibung und Leerzeichen zählen nicht,
 * ebenso typografische Anführungszeichen und Striche (Handytastatur).
 * `unknown`, weil der Wert auch direkt per HTTP an die Server-Action gehen kann.
 */
export function matchesTripName(input: unknown, name: string): boolean {
  return typeof input === "string" && normalize(input) !== "" && normalize(input) === normalize(name);
}
