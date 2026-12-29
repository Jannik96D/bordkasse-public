import { BackLink } from "@/components/back-link";

export const metadata = {
  title: "Datenschutz · Bordkasse",
};

export default function DatenschutzPage() {
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-10">
      <div className="mb-6">
        <BackLink />
      </div>

      <h1 className="text-2xl font-bold text-primary">Datenschutzerklärung</h1>
      <p className="mt-1 text-sm text-ink-soft">
        Hinweise zum Umgang mit personenbezogenen Daten gemäß DSGVO
      </p>

      <section className="prose mt-8 max-w-none space-y-6 text-sm leading-relaxed">
        <div>
          <h2 className="text-base font-semibold">1. Verantwortlich</h2>
          <p>
            Jannik Dieter, Kontakt unter{" "}
            <a href="mailto:bordkasse@dieter.ms" className="underline">
              bordkasse@dieter.ms
            </a>
            . Diese Anwendung wird als private, nicht-kommerzielle Crew-App
            betrieben.
          </p>
        </div>

        <div>
          <h2 className="text-base font-semibold">2. Welche Daten werden verarbeitet?</h2>
          <ul className="ml-5 list-disc">
            <li>
              <strong>E-Mail-Adresse</strong>: für die Anmeldung per Login-Link und für Crew-Einladungen.
              Nur sichtbar für dich selbst und den Skipper deiner Crews.
            </li>
            <li>
              <strong>Anzeigename</strong> (in der Regel Vorname): wie du auf
              Buchungen, in der Bilanz und in der Crewliste erscheinst.
            </li>
            <li>
              <strong>Nachname (optional)</strong>: wird nur intern (Self + Skipper)
              angezeigt, nicht in fremden Törns. Hilfreich, wenn mehrere Crewmitglieder
              den gleichen Vornamen haben.
            </li>
            <li>
              <strong>Optionales Profil-Flag</strong> „Trinkt während des Törns Alkohol mit“:
              beeinflusst, wer den Alkoholanteil bei Ausgaben mitträgt.
            </li>
            <li>
              <strong>Törndaten</strong>: Crew, Anwesenheitstage, Buchungen, Beträge,
              Aufteilungen, geteilt nur mit den Crewmitgliedern dieses Törns.
            </li>
            <li>
              <strong>Zahlungsdaten (freiwillig)</strong>: Bekommst du Geld von anderen, kannst
              du für diesen Törn Wero-Kontakt (Handynummer oder E-Mail-Adresse), IBAN mit
              Kontoinhaber oder PayPal.Me-Name eingeben, wenn du etwas vorstreckst oder nach der
              Abrechnung. Sehen können sie nur die Personen, für die du sie freigibst und die dir
              Geld schulden, auch wenn sie sich erst nach der Freigabe zum ersten Mal anmelden. Die Daten werden verschlüsselt gespeichert, stehen in keiner Mail und
              lassen sich jederzeit von dir löschen. In Sicherungskopien können sie danach noch
              eine Zeit lang verschlüsselt enthalten sein.
            </li>
            <li>
              <strong>E-Mail-Benachrichtigungen</strong>: Zur Erfüllung der Kernfunktion
              (faire Abrechnung) verschickt die App E-Mails an die betroffenen
              Crewmitglieder, etwa die Abrechnung am Törnende, Zahlungs- und
              Anzahlungserinnerungen, eine Übersicht nicht abgehakter Zahlungen an den Skipper vor der automatischen
              Löschung (siehe §&nbsp;5) sowie Bestätigungen, wenn jemand eine Zahlung
              als erledigt markiert. Diese Mails enthalten dabei auch Daten anderer
              Crewmitglieder dieses Törns: Anzeigenamen, Salden und die Beträge der
              jeweiligen Zahlungspartner (z.&nbsp;B. „Du zahlst Anna 20&nbsp;€“). Es
              werden ausschließlich Anzeigenamen verwendet, keine Nachnamen und keine
              E-Mail-Adressen Dritter (Datenminimierung).
            </li>
            <li>
              <strong>Push-Benachrichtigungen (optional)</strong>: Aktivierst du auf einem
              Gerät Push-Mitteilungen, speichern wir das vom Browser erzeugte Geräte-Abo
              (eine Endpoint-Adresse beim Push-Dienst sowie zwei Verschlüsselungs-Schlüssel
              deines Geräts). Damit schicken wir dieselben Hinweise wie per E-Mail zusätzlich
              als kurze Mitteilung. Der Inhalt jeder Mitteilung ist für dein Gerät
              verschlüsselt; der Push-Dienst sieht ihn nicht. Du kannst Push pro Gerät
              jederzeit im Profil wieder abschalten, das Abo wird dann sofort gelöscht.
            </li>
            <li>
              <strong>Sichtbarkeitsmarker für Alt-Statistik</strong>: Nach DSGVO-Löschung
              eines abgeschlossenen Törns (siehe §5) wird ausschließlich ein Verweis
              „Person X war Mitglied von Trip Y“ aufbewahrt, damit du deine anonymisierten
              Aggregate in der Gesamtstatistik (<em>/stats</em>) weiter sehen kannst. Keine
              weiteren personenbezogenen Inhalte.
            </li>
            <li>
              <strong>Serverlogs</strong>: IP-Adresse, Zeitstempel, User-Agent,
              kurzfristig gespeichert zur Fehlersuche und Missbrauchsabwehr.
            </li>
          </ul>
        </div>

        <div>
          <h2 className="text-base font-semibold">3. Rechtsgrundlage</h2>
          <p>
            Die Verarbeitung erfolgt auf Grundlage deiner Einwilligung (Art. 6 Abs. 1 lit. a
            DSGVO) durch deine Anmeldung sowie zur Vertragserfüllung der bereitgestellten
            Funktionen (Art. 6 Abs. 1 lit. b DSGVO).
          </p>
          <p>
            Legt ein Skipper für ein noch nicht registriertes Crewmitglied vorab einen
            Eintrag an (Name und ggf. E-Mail, um die Einladung zu verschicken), stützt
            sich diese Verarbeitung auf das berechtigte Interesse an einer praktikablen
            Törnorganisation (Art. 6 Abs. 1 lit. f DSGVO). Sobald sich die Person
            anmeldet, gilt deren Einwilligung; ihr steht jederzeit das Widerspruchsrecht
            nach Art. 21 DSGVO sowie die Selbstlöschung (siehe §&nbsp;6) zu.
          </p>
        </div>

        <div>
          <h2 className="text-base font-semibold">4. Auftragsverarbeiter</h2>
          <p>Folgende Dienstleister verarbeiten Daten in unserem Auftrag:</p>
          <ul className="ml-5 list-disc">
            <li>
              <strong>Datenbank, Login und Anwendung</strong>: betrieben auf einem gemieteten
              Server in Deutschland. Rechenzentrumsbetreiber ist die Hetzner Online GmbH,
              Industriestr. 25, 91710 Gunzenhausen. Die Administration übernimmt ein von uns
              beauftragter Dienstleister in Deutschland. Für Datenbank, Login und Anwendung
              findet keine Übermittlung in Drittländer statt.
              Datenschutzerklärung:{" "}
              <a
                href="https://www.hetzner.com/de/legal/privacy-policy/"
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                hetzner.com/de/legal/privacy-policy
              </a>
            </li>
            <li>
              <strong>Sicherungskopien</strong>: Einmal täglich wird die gesamte Datenbank
              gesichert, vor der Übertragung verschlüsselt (AES-256) und beim
              US-amerikanischen Anbieter Backblaze (Backblaze B2) in einem Rechenzentrum in
              der EU gespeichert. Backblaze kann den Inhalt nicht lesen.
            </li>
            <li>
              <strong>E-Mail-Versand</strong>: eigener Mailserver bei whost.dev (Deutschland)
              für Login-, Einladungs-, Abrechnungs- und Erinnerungs-Mails (zum Inhalt
              dieser Mails siehe §&nbsp;2, „E-Mail-Benachrichtigungen“).
            </li>
            <li>
              <strong>Push-Dienste der Browser-Hersteller</strong> (nur wenn du Push
              aktivierst): Mitteilungen werden über den Push-Dienst deines Browsers bzw.
              Betriebssystems zugestellt — je nach Gerät Apple (APNs), Google (FCM) oder
              Mozilla. Der Mitteilungs-Inhalt ist für dein Gerät verschlüsselt; technisch
              notwendige Verbindungsdaten (Geräte-Endpoint, Zeitpunkt) verarbeiten diese
              Dienste, teils auf Servern außerhalb der EU (Art. 46 DSGVO,
              Standardvertragsklauseln bzw. EU-US Data Privacy Framework). Aktivierst du
              Push nicht, findet diese Übermittlung nicht statt.
            </li>
          </ul>
        </div>

        <div>
          <h2 className="text-base font-semibold">5. Speicherdauer</h2>
          <p>
            <strong>Profilinformationen</strong> (Anzeigename, optionaler Nachname,
            E-Mail-Adresse, Alkohol-Flag) bleiben gespeichert, solange dein Konto existiert.
            Du kannst dein Konto jederzeit selbst löschen (siehe §8 „Konto selbst löschen“).
          </p>
          <p className="mt-2">
            <strong>Zahlungsdaten</strong> (Wero-Kontakt, IBAN, PayPal) werden wenige Tage nach der
            letzten Zahlung an dich gelöscht. Angaben von vor dem Törn bleiben bis nach der Abrechnung
            gespeichert, damit du sie nicht neu eingeben musst. Spätestens gelöscht werden sie 30 Tage
            nach Törnende, Angaben für die Abrechnung 90 Tage nach der Freigabe. Speichert jemand,
            der dir Geld schickt, den QR-Code als Bild, liegt es auf dessen Gerät.
          </p>
          <p className="mt-2">
            <strong>Törnbezogene Daten werden 30 Tage nach Törnende automatisch gelöscht,</strong>{" "}
            wenn die Abrechnung verschickt ist und alle Zahlungen in der App als erledigt markiert
            sind.
          </p>
          <p className="mt-2">
            <strong>Fehlt davon noch etwas, werden sie 3 Monate nach Törnende automatisch
            gelöscht,</strong>{" "}
            auch wenn noch Zahlungen offen sind. Wurde die Abrechnung erst nach dem Törn verschickt,
            zählen die 3 Monate ab dem Versand. Bis dahin bleiben die Daten erhalten, damit offene
            Zahlungen nachvollziehbar sind. Mindestens 14 Tage vor dieser Löschung schickt die App
            den Skippern bzw. der Reiseleitung eine E-Mail mit den Zahlungen, die noch nicht
            abgehakt oder bestätigt sind (Anzeigenamen und Beträge). Ist von ihnen niemand per
            E-Mail erreichbar, geht sie an die Admins der App. Erst wenn diese E-Mail verschickt ist, wird gelöscht. Klappt
            der Versand nicht, verschiebt sich die Löschung entsprechend.
          </p>
          <p className="mt-2">
            Gelöscht werden in beiden Fällen:
          </p>
          <ul className="ml-5 mt-2 list-disc">
            <li>Crewliste (wer war wann an Bord, Alkohol-Flag, Notizen)</li>
            <li>
              Personenbezug einzelner Buchungen (wer hat bezahlt, wer hat eine Gutschrift
              gegeben/erhalten, wer hat die Buchung erfasst, wie war sie auf einzelne
              Personen aufgeteilt)
            </li>
            <li>„Bezahlt“-Markierungen der Schulden</li>
            <li>Audit-Log-Einträge dieses Törns</li>
            <li>Ghost-Personen, die nirgends mehr Mitglied sind</li>
          </ul>
          <p className="mt-2">
            <strong>Was bei den Buchungen selbst erhalten bleibt:</strong> Betrag,
            Beschreibung/Titel, Alkohol- und Trinkgeld-Anteil, Datum, Kategorie und
            Aufteilungsart jeder Buchung bleiben bestehen — ganz ohne Personenbezug. So
            lassen sich frühere Törns weiterhin als Erfahrungswert für künftige Törns
            heranziehen (z. B. „was hat der Hafen letztes Jahr gekostet“), ohne dass
            erkennbar ist, wer bezahlt hat oder beteiligt war.
          </p>
          <p className="mt-2">
            Skipper und Admins können die Löschung über die Törneinstellungen auch
            <em> früher</em> anstoßen, sobald alle Zahlungen erledigt sind.
          </p>
          <p className="mt-2">
            <strong>Was bleibt:</strong> zwei separate Bestandteile, die zusammen
            die anonyme Statistik möglich machen, ohne dass Inhalte deiner Buchungen
            erhalten bleiben:
          </p>
          <ul className="ml-5 mt-2 list-disc">
            <li>
              <strong>Anonymes Aggregat</strong> (Datum, Kategoriename, Tagessumme,
              Alkoholanteil), wie bisher, ohne jeden Personenbezug. Erlaubt dir
              im Statistik-Tab auch Jahre später noch zu sehen, wie viel insgesamt
              z. B. für „Sprit“ oder „Restaurant“ ausgegeben wurde, ohne dass
              erkennbar ist, wer beteiligt war oder wer gezahlt hat.
            </li>
            <li>
              <strong>Sichtbarkeitsmarker</strong> (nur Person-ID + Törn-ID,
              kein Inhalt), wird nur für angemeldete Crewmitglieder mit Login
              angelegt (nicht für eingeladene Ghost-Personen). Zweck: damit dir
              in deiner persönlichen Gesamtstatistik unter <em>/stats</em> auch
              deine alten, anonymisierten Törnaggregate weiterhin angezeigt werden
              können. Ohne diesen Marker wärst du nach der Löschung für die App nicht
              mehr als ehemaliges Crewmitglied erkennbar und sähest deine eigenen
              früheren Törns in der Übersicht nicht mehr.
            </li>
          </ul>
          <p className="mt-2">
            Wenn du dein Konto vollständig löschst (Selbstservice im{" "}
            <a href="/profile" className="underline">Profil</a>, siehe „Deine Rechte“),
            werden auch deine Sichtbarkeitsmarker mit gelöscht. Die anonymen
            Aggregate bleiben dann ohne deinen Personenbezug erhalten. Andere
            ehemalige Crewmitglieder können sie weiterhin sehen, du selbst nicht mehr.
          </p>
          <p className="mt-2">
            Auf Wunsch löschen wir deine Daten auch vor Ablauf dieser Fristen unverzüglich
            (siehe „Deine Rechte“). Serverlogs werden nach maximal 30 Tagen gelöscht.
          </p>
        </div>

        <div>
          <h2 className="text-base font-semibold">6. Cookies</h2>
          <p>
            Wir setzen ausschließlich technisch notwendige Cookies (Login-Session und
            Login-Sicherheit). Es werden keine Tracking-, Analyse- oder Werbecookies
            verwendet.
          </p>
          <p className="mt-2">
            Beim Anfordern eines Login-Links setzen wir zusätzlich ein kurzlebiges,
            technisch notwendiges Sicherheits-Cookie (im Produktivbetrieb mit dem Namen
            „__Host-bk_login_intent“). Es dient dazu, den Login-Link deinem Browser
            zuzuordnen und so zu verhindern, dass dir ein fremder Login-Link
            untergeschoben wird und du ungewollt in einem fremden Konto angemeldet
            wirst. Das Cookie enthält keine personenbezogenen Klartextdaten, sondern nur
            einen Prüfwert (Zeitstempel und kryptografische Signatur), ist 60 Minuten
            gültig und wird nach dem erfolgreichen Login gelöscht. Rechtsgrundlage ist
            unser berechtigtes Interesse an der Sicherheit des Logins (Art. 6 Abs. 1
            lit. f DSGVO); das Speichern ist technisch unbedingt erforderlich im Sinne
            von § 25 Abs. 2 Nr. 2 TDDDG, eine Einwilligung ist daher nicht nötig. Ein
            Cookie-Banner brauchen wir deshalb nicht.
          </p>
        </div>

        <div>
          <h2 className="text-base font-semibold">
            7. Offlinenutzung & lokaler Cache
          </h2>
          <p>
            Die Bordkasse funktioniert als Progressive Web App (PWA) auch ohne
            Internetverbindung. Dein Browser speichert dafür zwei Arten von Daten
            lokal auf deinem Endgerät:
          </p>
          <ul className="ml-5 mt-2 list-disc">
            <li>
              <strong>Seitencache</strong>: Bereits besuchte Crewliste, Buchungen,
              Bilanz etc. werden gespeichert, damit du sie offline ansehen kannst.
            </li>
            <li>
              <strong>Offline-Outbox</strong>: Buchungen, die du offline erfasst, werden
              vorübergehend in einer IndexedDB-Warteschlange auf deinem Endgerät
              abgelegt und automatisch zum Server synchronisiert, sobald du wieder
              online bist. Danach werden sie aus dem lokalen Speicher entfernt.
            </li>
          </ul>
          <p className="mt-2">
            <strong>Konsequenz für die Datenlöschung:</strong> Werden Daten serverseitig
            gelöscht (Cron oder manueller Trigger), bleibt der zuletzt im Browser gesehene
            Stand auf dem Endgerät weiter sichtbar, bis du das nächste Mal{" "}
            <em>online</em> eine Seite öffnest, dann zieht die App automatisch den
            aktuellen Stand vom Server (NetworkFirst-Strategie).
          </p>
          <p className="mt-2">
            Wenn du den lokalen Cache sofort leeren möchtest:
          </p>
          <ul className="ml-5 mt-1 list-disc">
            <li>
              <strong>iOS Safari</strong>: Einstellungen → Safari → Erweitert → Website-
              Daten → bordkasse.dieter.ms entfernen
            </li>
            <li>
              <strong>Android Chrome</strong>: App-Info → Speicher → Daten löschen
            </li>
            <li>
              <strong>Desktop</strong>: DevTools (F12) → Application → Storage → „Clear
              site data“
            </li>
          </ul>
          <p className="mt-2 text-xs text-ink-soft">
            Hinweis: lokal gespeicherte Daten sind nur für dich auf deinem Endgerät
            sichtbar. Andere Crewmitglieder sehen ausschließlich, was der Server liefert.
          </p>
        </div>

        <div>
          <h2 className="text-base font-semibold">8. Deine Rechte</h2>
          <p>Du hast jederzeit das Recht auf:</p>
          <ul className="ml-5 list-disc">
            <li>Auskunft über deine gespeicherten Daten (Art. 15 DSGVO)</li>
            <li>Berichtigung unrichtiger Daten (Art. 16 DSGVO)</li>
            <li>Löschung deiner Daten (Art. 17 DSGVO)</li>
            <li>Einschränkung der Verarbeitung (Art. 18 DSGVO)</li>
            <li>Datenübertragbarkeit (Art. 20 DSGVO)</li>
            <li>Widerspruch gegen die Verarbeitung (Art. 21 DSGVO)</li>
            <li>
              Beschwerde bei der zuständigen Aufsichtsbehörde (z. B. dem
              Landesdatenschutzbeauftragten deines Bundeslandes)
            </li>
          </ul>
          <p className="mt-2">
            <strong>Konto selbst löschen:</strong> Du kannst dein Konto jederzeit
            direkt in der App löschen: im{" "}
            <a href="/profile" className="underline">Profil</a> findest du den
            Block „Konto löschen“. Die Löschung greift sofort: E-Mail, Nachname
            und Login werden entfernt; in Törns, in denen du Buchungen erfasst hast,
            bleibt dein Vorname als „Ehemaliges Crewmitglied“ stehen, damit die
            Bilanz nicht zerbricht. Während eines aktiven Törns (Törnende in der
            Zukunft) ist die Löschung blockiert, wenn du dort Buchungen hast,
            sonst gingen offene Schulden verloren.
          </p>
          <p className="mt-2">
            Für alles, was nicht über den Selbstservice abgedeckt ist
            (Auskunft, Datenexport, vollständige Törnlöschung als Skipper o. Ä.),
            wende dich formlos an{" "}
            <a href="mailto:bordkasse@dieter.ms" className="underline">
              bordkasse@dieter.ms
            </a>
            .
          </p>
        </div>

        <div>
          <h2 className="text-base font-semibold">9. Datensicherheit</h2>
          <p>
            Die Übertragung erfolgt verschlüsselt via HTTPS/TLS. Datenbankzugriffe sind
            durch Row-Level-Security so eingeschränkt, dass jedes Crewmitglied nur Daten
            seiner eigenen Trips sehen kann. Login-Mails werden nur an bereits eingeladene
            E-Mail-Adressen oder Admins ausgeliefert (Whitelist-Schutz).
          </p>
          <p className="mt-2">
            <strong>App-Admin-Zugriff:</strong> Der Betreiber dieser App (siehe §1) hat
            für Wartungs- und Supportzwecke technisch Zugriff auf alle gespeicherten
            Daten. Dieser Zugriff wird ausschließlich zur Fehlerbehebung, zur Erfüllung
            deiner Rechte nach §8 oder im Fall eines Sicherheitsvorfalls genutzt, niemals
            zur kommerziellen Auswertung.
          </p>
        </div>

        <p className="mt-8 text-xs text-ink-soft">
          Stand: {new Date().getFullYear()}
        </p>
      </section>
    </main>
  );
}
