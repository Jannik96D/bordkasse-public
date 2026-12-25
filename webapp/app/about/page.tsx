import Link from "next/link";
import { Compass, Anchor, Sailboat, Wallet, History, ShoppingCart, Fuel, Bell, MessageCircle, Check, X, type LucideIcon, Clock } from "lucide-react";
import { AboutExplorer, type ExplorerPhase, type FeatureRole } from "./about-explorer";
import { BackLink } from "@/components/back-link";

// Inline-Icon im Fließtext — dieselben lucide-Strich-Icons wie in der App,
// damit Symbole in der Erklärung 1:1 dem entsprechen, was die Crew im UI sieht.
function TextIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className="inline h-4 w-4 align-text-bottom text-primary" aria-hidden="true" />;
}

export const metadata = {
  title: "Über die Bordkassen-App · Bordkasse",
  description:
    "Was die Bordkassen-App kann: von der Crewverwaltung über die fünf Aufteilungsarten bis zur automatischen Datenlöschung.",
};

type Feature = {
  id: string;
  title: string;
  lead: React.ReactNode;
  body: React.ReactNode;
  screenshot: string;
  alt: string;
};

const features: Feature[] = [
  {
    id: "welcome",
    title: "Willkommen an Bord",
    lead: "Ein klarer Startbildschirm: anmelden oder zuerst nachlesen, wozu die App da ist.",
    body: (
      <>
        <p>
          Wer noch kein Konto hat, sieht hier nur das Logo, einen
          Anmelden-Button und einen kurzen Hinweis zur Installation. Kein
          unnötiger Schnickschnack.
        </p>
        <p className="mt-2">
          Die App funktioniert sowohl auf <strong>Android</strong> als auch
          auf <strong>iOS</strong>. Auf beiden Systemen lässt sie sich direkt
          aus dem Browser heraus auf den Startbildschirm legen. Danach
          startet sie wie eine ganz normale App. Eine Installation aus dem
          App Store oder Play Store ist nicht nötig.
        </p>
      </>
    ),
    screenshot: "/about/01-welcome.webp",
    alt: "Startbildschirm der Bordkasse mit Logo und Anmelden-Button",
  },
  {
    id: "anmelden",
    title: "Anmelden per Login-Link",
    lead: "Kein Passwort, keine Hürde: Du gibst deine E-Mail-Adresse an, bekommst einen Login-Link in dein Postfach und bist drin.",
    body: (
      <>
        <p>
          Der Link ist 60 Minuten gültig und funktioniert nur einmal. Falls
          die Mail nicht ankommt, kannst du nach 30 Sekunden eine neue
          anfordern.
        </p>
      </>
    ),
    screenshot: "/about/02-login.webp",
    alt: "Login-Bildschirm mit E-Mail-Eingabe für den Login-Link",
  },
  {
    id: "toerns",
    title: "Törnübersicht",
    lead: "Alle deine Törns auf einen Blick, laufende wie archivierte.",
    body: (
      <>
        <p>
          Jede Kachel zeigt Reisedaten, Schiffsnamen und wie viele Personen
          mitsegeln. Wer einen <strong>Skipper</strong>- oder
          <strong> Admin</strong>-Zugang hat, sieht oben einen Button, um
          einen neuen Törn anzulegen. Crewmitglieder sehen nur die Törns,
          zu denen sie eingeladen wurden.
        </p>
      </>
    ),
    screenshot: "/about/03-trips.webp",
    alt: "Liste aller eigenen Törns",
  },
  {
    id: "trip-overview",
    title: "Startseite des Törns",
    lead: "Pro Törn ein eigener Bereich mit Crew-Überblick und Schnellzugriff auf Buchungen und Bilanz; alle weiteren Bereiche sind über die feste Navigationsleiste erreichbar.",
    body: (
      <>
        <p>
          Die Navigationsleiste am unteren Bildschirmrand bleibt immer
          sichtbar, damit auch im Hafentrubel alle Bereiche schnell
          erreichbar sind. Der große Plus-Button unten rechts öffnet die
          Eingabemaske für eine neue Buchung in einem Schritt.
        </p>
        <p className="mt-2">
          Sobald der Törn vorbei ist, erscheint oben ein Hinweisbanner:
          „Kaution prüfen + Abrechnung verschicken“. Skipper und Admins
          können mit einem Klick allen Beteiligten eine E-Mail mit der
          fertigen Abrechnung schicken. Bei nachträglichen Änderungen
          erinnert die App, eine Update-Mail rauszuschicken. Und für
          Yachtanzahlungen verschickt sie 3 Tage vor jeder Frist
          selbstständig Erinnerungen.
        </p>
        <p className="mt-2">
          Optional lassen sich – im Profil oder über einen Hinweis hier auf der
          Übersicht – <strong>Push-Benachrichtigungen</strong> fürs Handy
          aktivieren: zusätzlich zur E-Mail, nie als Ersatz. So kommt etwa die
          fertige Abrechnung oder eine fällige Anzahlung sofort als Mitteilung
          aufs Gerät (auf dem iPhone nur in der installierten App).
        </p>
      </>
    ),
    screenshot: "/about/04-trip-overview.webp",
    alt: "Übersicht eines anstehenden Törns mit Crewzähler, Schnellzugriff-Kacheln und Navigationsleiste",
  },
  {
    id: "toern-ueberblick",
    title: "Törnfortschritt in fünf Phasen",
    lead: "Eine Fortschrittskarte führt den Skipper durch den ganzen Törn, von der Vorbereitung bis zur fertigen Abrechnung.",
    body: (
      <>
        <p>
          Auf der Startseite des Törns zeigt die App eine Checkliste mit fünf Phasen
          (Vorbereitung, Anzahlung, während des Törns, Abrechnung, Abschluss).
          Die meisten Häkchen setzen sich <strong>automatisch</strong> aus dem
          echten Stand: Crew eingeladen, erste Ausgabe erfasst, Abrechnung
          verschickt … Nur „Kaution verrechnet“ hakt der Skipper selbst ab.
        </p>
        <p className="mt-2">
          Die aktuelle Phase ist aufgeklappt, kommende Schritte stehen gedämpft
          darunter; die Karte lässt sich jederzeit einklappen. Sie ist dem
          Skipper, den Co-Skippern und Admins vorbehalten. Die Crew sieht sie
          nicht.
        </p>
      </>
    ),
    screenshot: "/about/18-toern-fortschritt.webp",
    alt: "Törnübersicht mit der Fortschrittskarte „Dein Törn im Überblick“ und den fünf Phasen",
  },
  {
    id: "buchungen",
    title: "Buchungsliste",
    lead: "Alle Ausgaben und Gutschriften, nach Datum sortiert: Wer hat was bezahlt, mit welcher Aufteilung. So bleibt für alle nachvollziehbar, wohin das Geld geht.",
    body: (
      <>
        <p>
          Pro Eintrag siehst du Beschreibung, Betrag, wer bezahlt hat,
          welche Aufteilung gewählt wurde und welche Kategorie. Gutschriften
          sind farblich abgesetzt. Ein Tipper öffnet die Bearbeitung. Ändern
          darf, wer die Buchung angelegt hat, sowie Skipper und Admin.
        </p>
      </>
    ),
    screenshot: "/about/05-buchungen.webp",
    alt: "Buchungsliste eines laufenden Törns",
  },
  {
    id: "buchung-neu",
    title: "Ausgaben eintragen: fünf Aufteilungsarten",
    lead: "Jede Ausgabe lässt sich auf fünf Arten verteilen: Gleichmäßig, nur An-Bord-Anwesende, Zeitanteilig, Individuell oder Pro Person.",
    body: (
      <>
        <p>
          „<strong>Pro Person</strong>“ ist für Restaurants, in denen von
          einer Person für alle gezahlt wird, jedoch jede:r die eigene
          Bestellung zahlt. Du musst die Rechnungssumme nicht extra
          eingeben. Und vor allem: kein Kopfrechnen, keine Nebenrechnungen,
          kein Taschenrechner. Du tippst die Einzelposten
          pro Person einfach vom Beleg ab, z. B.{" "}
          <em>Getränke 3,50 €</em> und <em>Essen 13 €</em> für Anna, dann{" "}
          <em>Getränke 4 €</em> und <em>Essen 15,80 €</em> für Ben. Die
          App summiert das automatisch zum Gesamtbetrag jeder Person
          und zur Rechnungssumme. Das <strong>Trinkgeld</strong> kommt in
          ein eigenes Feld und wird anschließend auf alle Beteiligten
          umgelegt (wahlweise im Verhältnis zum jeweiligen Rechnungsbetrag
          oder gleichmäßig pro Kopf).
        </p>
        <p className="mt-2">
          Zusätzlich gibt es einen <strong>Alkoholanteil</strong> (unter
          „Erweitert“): Den Alkoholteil eines Belegs zahlen nur diejenigen,
          die als mittrinkend eingetragen sind. Der Rest läuft nach der
          gewählten Aufteilung. Das Komma im Betrag versteht die App
          selbstverständlich auf Deutsch. Und „Bezahlt von“ ist gleich mit
          dir vorbelegt, weil meist die erfassende Person zahlt (mit einem
          Tipp umstellbar).
        </p>
      </>
    ),
    screenshot: "/about/06-buchung-neu.webp",
    alt: "Neue Buchung anlegen mit Aufteilungsauswahl",
  },
  {
    id: "fremdwaehrung",
    title: "In Fremdwährung buchen",
    lead: "Hafengebühr in Dänemark, Sprit in Deutschland: Kommt auf dem Törn eine andere Währung als Euro dazu, schaltest du sie einmal in den Einstellungen frei und buchst danach pro Ausgabe direkt in dieser Währung.",
    body: (
      <>
        <p>
          Standardmäßig ist alles in Euro, vom Fremdwährungsmodul siehst du
          nichts. Erst wenn du in den Törneinstellungen eine Währung freischaltest,
          erscheint bei den Buchungen ein Währungswähler. So bleibt die App für
          normale Euro-Törns aufgeräumt.
        </p>
        <p className="mt-2">
          Ist eine Währung aktiv, gibst du den Betrag so ein, wie er auf dem Bon
          steht, und wählst sie aus. Die Bordkasse zieht den Tageskurs automatisch
          aus dem Netz und rechnet in Euro um. Der Kurs ist immer sichtbar und
          lässt sich anpassen.
        </p>
        <p className="mt-2">
          Ohne Empfang nimmt die App den zuletzt bekannten Kurs, damit du auch auf
          See weiterbuchen kannst. Bei „Pro Person“ trägt jede Person ihren Betrag
          vom Bon ein.
        </p>
        <p className="mt-2">
          Kommt später die Abbuchung auf deinem Konto an, kannst du den tatsächlich
          abgebuchten Eurobetrag nachtragen. Dann rechnet die Bordkasse mit dem echten
          Bankkurs inklusive Gebühren. Die Abrechnung bleibt am Ende in Euro,
          egal wie viele Währungen unterwegs zusammenkamen.
        </p>
      </>
    ),
    screenshot: "/about/19-fremdwaehrung.webp",
    alt: "Buchungsmaske mit Währungswähler, Wechselkurs und Umrechnung in Euro",
  },
  {
    id: "bilanz",
    title: "Bilanz",
    lead: "Wer hat insgesamt mehr gezahlt als verbraucht, wer weniger? Der Saldo wird laufend aus allen Buchungen berechnet.",
    body: (
      <>
        <p>
          Grün heißt: bekommt Geld zurück. Rot heißt: zahlt nach. Die Summe
          aller Salden ergibt immer null. Alle Crewmitglieder können die
          Bilanz einsehen: Transparenz für die ganze Crew.
        </p>
      </>
    ),
    screenshot: "/about/07-bilanz.webp",
    alt: "Bilanzübersicht mit Saldo pro Person",
  },
  {
    id: "schulden",
    title: "Schulden: möglichst wenige Überweisungen",
    lead: "Statt dass jeder an jeden zahlt, rechnet die App den Zahlungsplan auf die kleinstmögliche Anzahl Überweisungen herunter.",
    body: (
      <>
        <p>
          Wer noch Geld bekommt und wer noch nachzahlen muss, wird so
          zusammengefasst, dass die Crew mit wenigen Überweisungen
          fertig ist. Jede Zahlung kann mit einem Häkchen als „bezahlt“
          markiert werden. Alle in der Crew sehen den Stand sofort. Das
          Häkchen setzen dürfen nur die beiden direkt Beteiligten
          (wer zahlt und wer das Geld bekommt) sowie der Skipper oder Admin.
        </p>
        <p className="mt-2">
          Sobald ein Häkchen gesetzt wird, gehen automatisch
          Bestätigungs-Mails an die zahlende und die empfangende Person. Hakt
          jemand anderes für die beiden ab, steht der Name dabei.
        </p>
        <p className="mt-2">
          Ist eine Woche
          nach der Abrechnung noch etwas offen, erinnert die App einmal daran.
        </p>
      </>
    ),
    screenshot: "/about/08-schulden.webp",
    alt: "Schuldenübersicht mit Bezahlt-Häkchen",
  },
  {
    id: "zahlungsdaten",
    title: "Zahlungsdaten nur für die Richtigen",
    lead: "Wer Geld bekommt, gibt Wero, IBAN oder PayPal für genau die Personen frei, die etwas schulden.",
    body: (
      <>
        <p>
          Nach der Abrechnung siehst du unter „Schulden“, wer dir Geld schickt.
          Du trägst ein, wie du es bekommen möchtest, und hakst an, wer die
          Daten sehen darf. Auch Skipper und Admin sehen sie nicht, solange du
          sie ihnen nicht freigibst.
        </p>
        <p className="mt-2">
          Die anderen tippen auf „So zahlst du“ und kopieren Nummer, IBAN,
          Betrag und Verwendungszweck. Bei einer IBAN gibt es dazu einen
          QR-Code, den man als Bild speichern und in der Banking-App öffnen
          kann.
        </p>
        <p className="mt-2">
          Die App speichert die Daten verschlüsselt, schreibt sie in keine Mail
          und löscht sie wenige Tage, nachdem alle gezahlt haben, spätestens
          nach 90 Tagen.
        </p>
        <p className="mt-2">
          Streckst du vor dem Törn etwas vor, gibst du deine Daten genauso unter
          „Anzahlungen“ frei. Nach der Abrechnung sind sie schon ausgefüllt.
        </p>
      </>
    ),
    screenshot: "/about/21-zahlungsdaten.webp",
    alt: "Aufgeklappte Zahlungsdaten mit Wero-Nummer, IBAN, Betrag und QR-Code",
  },
  {
    id: "statistik",
    title: "Auswertung der Ausgaben",
    lead: "Wie viel haben wir für Sprit ausgegeben? Welche Kategorie war am teuersten? Alles pro Törn aufgeschlüsselt.",
    body: (
      <>
        <p>
          Alle Crewmitglieder können die Statistik einsehen. Sie bleibt
          auch nach der automatischen Datenlöschung in anonymisierter Form
          erhalten: also Beträge, Kategorien und Tage, aber ohne
          Personenbezug. So kannst du auch Jahre später noch nachsehen,
          wie ein vergangener Törn finanziell aussah.
        </p>
        <p>
          Mit den Kategorie-Chips wählst du beliebig viele Kategorien aus
          und siehst Gesamtsumme, Durchschnitt, Anteile und Pro-Person-Werte
          genau für diese Auswahl. Der Schalter „Alkoholanteil
          herausrechnen“ zieht den Alkoholanteil ab.
        </p>
      </>
    ),
    screenshot: "/about/09-statistik.webp",
    alt: "Statistikbereich mit Auswertung nach Kategorie",
  },
  {
    id: "crew",
    title: "Crew einladen und verwalten",
    lead: "Skipper und Admins laden die Crew per E-Mail ein oder tragen Personen ohne eigenen Login als Platzhalter ein.",
    body: (
      <>
        <p>
          Wenn jemand keinen eigenen Login möchte (Eltern, Kinder, Freunde
          ohne Lust auf Apps), legt der Skipper einfach einen Platzhalter
          an. Pro Person werden der Anwesenheitszeitraum (An Bord ab/bis),
          ein Häkchen für „trinkt Alkohol“ und optional eine Notiz
          hinterlegt. Co-Skipper können beim Verwalten helfen. Alle
          Crewmitglieder sehen die Liste, bearbeiten dürfen aber nur die
          eigenen Daten. Der Rest bleibt dem Skipper vorbehalten.
        </p>
      </>
    ),
    screenshot: "/about/10-crew.webp",
    alt: "Crewverwaltung mit Anwesenheitszeiten und Alkoholhäkchen",
  },
  {
    id: "kategorien",
    title: "Ausgaben übersichtlich einordnen",
    lead: (
      <>
        Lebensmittel <TextIcon icon={ShoppingCart} />, Sprit{" "}
        <TextIcon icon={Fuel} />, Yacht <TextIcon icon={Sailboat} />, Hafen{" "}
        <TextIcon icon={Anchor} />: pro Törn frei wählbar aus einem Satz
        vorgefertigter Symbole.
      </>
    ),
    body: (
      <>
        <p>
          Eine Grundauswahl ist voreingestellt. Skipper und Admins können
          Kategorien umbenennen, löschen oder neue hinzufügen. Jede
          Kategorie taucht später in der Statistik wieder auf.
        </p>
      </>
    ),
    screenshot: "/about/11-kategorien.webp",
    alt: "Kategorienverwaltung mit Symbolauswahl",
  },
  {
    id: "gutschrift",
    title: "Gutschriften",
    lead: "Wenn jemand außerhalb der Bordkasse gezahlt hat, etwa die Yachtvorauszahlung, wird das als Gutschrift verrechnet.",
    body: (
      <>
        <p>
          Eine Gutschrift kann direkt von Person zu Person laufen oder
          „An Alle“ gehen: Letzteres, wenn jemand vorab für die ganze Crew
          bezahlt hat. Damit nichts versehentlich doppelt verbucht wird,
          dürfen Gutschriften nur Skipper und Admins eintragen.
        </p>
      </>
    ),
    screenshot: "/about/12-gutschrift.webp",
    alt: "Gutschriftformular mit „Zahlt“ und „Empfängt“ Auswahl",
  },
  {
    id: "anzahlung-setup",
    title: "Yachtanzahlung: Plan einrichten",
    lead: "Wenn der Skipper Monate vor dem Törn die Charteranzahlung an den Anbieter leistet, hilft die App, das Geld bei der Crew einzusammeln.",
    body: (
      <>
        <p>
          Im Anzahlungs-Wizard wird zuerst festgelegt, wie sich die
          Gesamtsumme auf die Crew verteilt: <strong>gleichmäßig</strong>,{" "}
          <strong>zeitanteilig</strong>, <strong>individuell</strong>{" "}
          oder nach <strong>Kojen</strong> (jede Kabine bekommt einen
          eigenen Preis, Crewmitglieder werden den Kabinen zugewiesen).
          Wer das Geld vorstreckt, ist meistens der Skipper, kann aber
          auch jemand anderes sein. An diese vorstreckende Person zahlt
          die Crew dann.
        </p>
        <p className="mt-2">
          Im zweiten Schritt werden die <strong>Tranchen</strong> definiert,
          typischerweise eine erste Anzahlung von 30 % Monate vorab und
          70 % Endzahlung kurz vor dem Törn. Die App benennt sie automatisch
          durch (1. Anzahlung, 2. Anzahlung … Endzahlung); die Summe muss
          100 % ergeben.
          Auch eine WhatsApp-Vorlage lässt sich hier hinterlegen. Ihre
          Zahlungsdaten trägt die vorstreckende Person selbst unter
          „Anzahlungen“ ein.
        </p>
      </>
    ),
    screenshot: "/about/15-anzahlung-setup.webp",
    alt: "Anzahlungs-Wizard mit Tranchen-Editor (Datum, Label, Prozent)",
  },
  {
    id: "anzahlung-matrix",
    title: "Wer hat welche Anzahlung gezahlt?",
    lead: "Eine Zeile pro Person mit Status und Betrag, daneben der Knopf zum Erfassen. Bei mehreren Raten klappt die Zeile auf.",
    body: (
      <>
        <p>
          Jede Person hat eine Zeile mit ihrem Status (offen, teilweise,
          bezahlt, überfällig oder gemeldet, aber unbestätigt) und dem Betrag.
          „Einzahlung erfassen“ öffnet ein Fenster, in dem du die
          Einzahlung einträgst; sind mehrere Raten offen, fragt die App
          zuerst, für welche. Zu viel Gezahltes wird automatisch mit
          offenen Raten verrechnet, sonst mit der Bordkasse. Ein Tipp auf den Namen klappt die Zeile zu
          den Raten auf (1. Anzahlung, Endzahlung …), jede mit eigenem
          Status und eigenem Knopf. Über die <strong>Glocke</strong>{" "}
          <TextIcon icon={Bell} /> in der Zeile schickt der Skipper eine
          persönliche Erinnerungs-Mail mit Betrag, Frist und Verwendungszweck;
          über die <strong>Sprechblase</strong>{" "}
          <TextIcon icon={MessageCircle} /> bekommt er einen
          WhatsApp-Vorschlagstext zum Kopieren.
        </p>
        <p className="mt-2">
          Die Karte der Yachtanzahlung zeigt oben zwei Fortschrittsbalken:
          „Von der Crew bezahlt“ und „An Anbieter bezahlt“, darunter
          „x von y vollständig“. Unter der Personenliste stehen die
          Aktionen in fester Reihenfolge: Crew informieren, Bearbeiten. Die
          Liste ist auch auf dem Smartphone ohne horizontales Wischen
          lesbar. Was die Symbole bedeuten, erklärt ein einklappbarer
          Hinweis ganz unten auf der Seite.
        </p>
        <p className="mt-2">
          Im Block „Noch an Anbieter zu überweisen“ sieht die vorstreckende
          Person, was sie noch an den Anbieter überweisen muss, basierend auf
          dem, was die Crew schon bei ihr eingezahlt hat. 3 Tage vor jeder
          Frist verschickt die App diese Übersicht zusätzlich per Mail;
          3 Tage vor der Crewfrist gehen automatisch Erinnerungen an alle
          Crewmitglieder mit offenem Betrag.
        </p>
        <p className="mt-2">
          Steht der Anzahlungsplan oder ist eine weitere Zahlung neu angelegt,
          bekommt jede Person mit Anteil automatisch eine Mail: dein Anteil,
          bis wann, an wen und wie es geht. Ändert sich später etwas, informiert
          der Skipper die Crew mit einem Klick auf „Crew informieren“.
          Meldungen, Bestätigungen und Ablehnungen von Einzahlungen kommen
          per Mail und, falls aktiviert, als Push aufs Handy.
        </p>
      </>
    ),
    screenshot: "/about/16-anzahlung-matrix.webp",
    alt: "Karte der Yachtanzahlung mit Fortschrittsbalken, Hinweis „Noch an Anbieter zu überweisen“, Meldung zur Bestätigung und Personenliste mit Status und Knopf „Einzahlung erfassen“",
  },
  {
    id: "weitere-zahlungen",
    title: "Weitere Zahlungen: Flüge, Bahn und mehr",
    lead: "Zahlungen neben der Yachtanzahlung bekommen eine eigene Karte im selben Aufbau.",
    body: (
      <>
        <p>
          Zum Beispiel Flüge oder Bahn für die An-/Abreise: Eine Person
          streckt vor, zahlt vorab an den Anbieter und bekommt das Geld von
          der Crew zurück. Der Skipper legt die Karte mit Kategorie, Betrag,
          der vorstreckenden Person, Aufteilung (gleichmäßig, zeitanteilig
          oder individuell) und optional einer Fälligkeit an. Die Personenliste
          ist dieselbe wie bei der Anzahlung: je Person Status, Betrag und
          der Knopf „Einzahlung erfassen“.
        </p>
        <p className="mt-2">
          Die Crew sieht nur ihre eigene Karte und meldet ihren Anteil wie bei
          der Anzahlung selbst („Ich habe gezahlt“); die vorstreckende Person
          bestätigt oder lehnt ab. Pro Karte zeigen zwei Balken, wie viel die
          Crew schon eingezahlt hat und wie viel an den Anbieter überwiesen
          ist. Hat die Zahlung eine Fälligkeit, erinnert die App automatisch:
          die Crew 6 Tage vorher, die vorstreckende Person 3 Tage vorher. Über
          die <strong>Glocke</strong> <TextIcon icon={Bell} /> lässt sich
          jederzeit eine persönliche Erinnerung schicken.
        </p>
        <p className="mt-2">
          Löschen lässt sich eine weitere Zahlung im Dialog „Bearbeiten“, und
          nur, solange noch keine Zahlung daran hängt.
        </p>
        <p className="mt-2">
          „Wer ist dabei?“ legt fest, wer einen Anteil zahlt, etwa wenn jemand
          den Flug selbst bucht. Kommt später eine Person zur Crew, entscheidet
          der Skipper beim Hinzufügen, bei welchen Zahlungen sie dabei ist.
        </p>
      </>
    ),
    screenshot: "/about/20-weitere-zahlungen.webp",
    alt: "Karte „Flüge Hamburg–Bastia“ mit Fortschrittsbalken, wartender Meldung und Personenliste",
  },
  {
    id: "anzahlung-crew-self",
    title: "Crew meldet selbst",
    lead: "Crewmitglieder sehen ihre eigenen Anzahlungen und können mit einem Klick melden, dass sie überwiesen haben.",
    body: (
      <>
        <p>
          Statt dass der Skipper jeden Eingang manuell abhaken muss, kann
          die Crew selbst „Ich habe gezahlt“ drücken. Die vorstreckende
          Person bekommt eine Mail und sieht die Meldung in einem Banner
          „Meldung wartet auf Bestätigung“ sowie als gelbe Uhr <TextIcon icon={Clock} /> in
          der Personenzeile. Sie bestätigt mit <TextIcon icon={Check} />, sobald das
          Geld auf ihrem Konto ist, oder lehnt mit <TextIcon icon={X} /> ab.
          Erst nach Bestätigung zählt die
          Zahlung in der Bilanz.
        </p>
        <p className="mt-2">
          Die Crew sieht nur die eigene Zeile: alle Raten auf einen Blick,
          mit einem „Ich habe gezahlt“ bei jeder offenen Rate.
        </p>
        <p className="mt-2">
          Sobald die vorstreckende Person bestätigt oder ablehnt, bekommt das
          Crewmitglied eine kurze Info-Mail. Bei einer Ablehnung
          enthält die Mail einen Hinweis, mit dem Skipper Rücksprache zu
          halten.
        </p>
        <p className="mt-2">
          Anzahlungen tauchen für Crewmitglieder nur in der Navigation
          auf, solange sie selbst noch etwas offen haben. Ist alles
          bezahlt, verschwindet der Punkt wieder. So bleibt die App für
          alle anderen aufgeräumt.
        </p>
      </>
    ),
    screenshot: "/about/17-anzahlung-crew-self.webp",
    alt: "Eigene Zeile „Dein Anteil“ mit allen Raten und „Ich habe gezahlt“ pro offener Rate",
  },
  {
    id: "offline",
    title: "Funktioniert auch ohne Internet",
    lead: "Auf der Yacht ist Empfang Glückssache. Die App funktioniert trotzdem.",
    body: (
      <>
        <p>
          Buchungen, die du ohne Internet eingibst, werden auf dem Gerät
          zwischengespeichert und automatisch übertragen, sobald wieder
          Empfang da ist. Ein dezenter Hinweis oben am Bildschirm zeigt,
          dass du gerade offline arbeitest.
        </p>
      </>
    ),
    screenshot: "/about/13-offline.webp",
    alt: "Buchungsliste mit Offline-Hinweis oben",
  },
  {
    id: "dsgvo",
    title: "Automatische Datenlöschung",
    lead: "Personenbezogene Daten werden nach dem Törn automatisch entfernt.",
    body: (
      <>
        <p>
          Sind alle Zahlungen abgehakt, löscht die App 30 Tage nach Törnende
          Crewliste, Buchungen mit Personenbezug, Gutschriften und
          Änderungshistorie. Bleibt etwas offen, löscht sie spätestens rund
          3 Monate nach dem Törn oder der Abrechnung. Der Skipper bekommt
          vorher eine Mail mit den nicht abgehakten Zahlungen. Was bleibt,
          ist eine anonymisierte Statistik ohne Personenbezug. Die Details
          stehen in der{" "}
          <Link href="/datenschutz" className="underline">
            Datenschutzerklärung
          </Link>
          .
        </p>
      </>
    ),
    screenshot: "/about/14-dsgvo.webp",
    alt: "Datenschutzabschnitt zur automatischen Löschung nach Törnende",
  },
];

// Anzeige-Reihenfolge nach typischem Törn-Ablauf, in 5 Phasen gruppiert.
// Jede Phase bekommt eine Sektion mit kurzem Lead und einer Karten-Liste.
type PhaseId =
  | "loslegen"
  | "vor-dem-toern"
  | "waehrend-des-toerns"
  | "abrechnung"
  | "nach-dem-toern";

interface Phase {
  id: PhaseId;
  Icon: LucideIcon;
  title: string;
  lead: string;
  featureIds: string[];
}

const PHASES: Phase[] = [
  {
    id: "loslegen",
    Icon: Compass,
    title: "Loslegen",
    lead: "Anmelden ohne Passwort, eigene Törns im Überblick.",
    featureIds: ["welcome", "anmelden", "toerns", "trip-overview", "toern-ueberblick"],
  },
  {
    id: "vor-dem-toern",
    Icon: Anchor,
    title: "Vor dem Törn",
    lead: "Crew einladen, Kategorien festlegen, optional Yachtanzahlung mit Tranchen und weitere Zahlungen wie Flüge oder Bahn.",
    featureIds: ["crew", "kategorien", "anzahlung-setup", "anzahlung-matrix", "weitere-zahlungen", "anzahlung-crew-self"],
  },
  {
    id: "waehrend-des-toerns",
    Icon: Sailboat,
    title: "Während des Törns",
    lead: "Ausgaben und Gutschriften erfassen, auch ohne Internet.",
    featureIds: ["buchungen", "buchung-neu", "fremdwaehrung", "gutschrift", "offline"],
  },
  {
    id: "abrechnung",
    Icon: Wallet,
    title: "Abrechnung",
    lead: "Wer bekommt Geld zurück, wer zahlt nach? Die App rechnet den Ausgleich auf möglichst wenige Überweisungen herunter, abgehakt wird gemeinsam.",
    featureIds: ["bilanz", "schulden", "zahlungsdaten"],
  },
  {
    id: "nach-dem-toern",
    Icon: History,
    title: "Nach dem Törn",
    lead: "Rückblick auf die Ausgaben. Personenbezogene Daten verschwinden nach dem Törn automatisch.",
    featureIds: ["statistik", "dsgvo"],
  },
];

function featureById(id: string): Feature {
  const found = features.find((f) => f.id === id);
  if (!found) throw new Error(`Feature mit id="${id}" fehlt in features[].`);
  return found;
}

// Rollen-Zuordnung pro Feature (steuert Badge + Filter im Explorer).
// Nicht gelistete Features sind "alle" — von Skipper UND Crew genutzt.
const SKIPPER_ONLY = new Set<string>([
  "toern-ueberblick",
  "crew",
  "kategorien",
  "gutschrift",
  "anzahlung-setup",
  "anzahlung-matrix",
]);
const CREW_ONLY = new Set<string>(["anzahlung-crew-self"]);

function roleFor(id: string): FeatureRole {
  if (SKIPPER_ONLY.has(id)) return "skipper";
  if (CREW_ONLY.has(id)) return "crew";
  return "alle";
}

export default function AboutPage() {
  const phasesData: ExplorerPhase[] = PHASES.map((phase) => ({
    id: phase.id,
    title: phase.title,
    lead: phase.lead,
    icon: <phase.Icon className="h-5 w-5" aria-hidden="true" />,
    features: phase.featureIds.map((id) => ({
      ...featureById(id),
      role: roleFor(id),
    })),
  }));

  // Neutraler Rahmungs-Einzeiler über den Tabs — erklärt die 5-Phasen-Logik
  // der Seite, ohne ein rollenspezifisches Feature in den Vordergrund zu
  // stellen. Die Törn-Fortschritt-Karte selbst sitzt als ⚓-Feature in der
  // Phase „Loslegen".
  const explorerIntro = (
    <p className="mb-6 text-sm text-ink-soft">
      Die App begleitet jeden Törn in fünf Phasen. Tipp dich durch die Tabs,
      um zu sehen, was in jeder passiert.
    </p>
  );

  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-10">
      {/* Alle Inhalte teilen eine gemeinsame linke Kante; die Textspalte
          bricht nur früher um (max-w-3xl, ~65 Zeichen), der Explorer nutzt
          die volle Breite. Bewusst KEIN mx-auto — das erzeugte sonst einen
          Versatz der Textspalte gegenüber der Tab-Leiste darunter. */}
      <div className="max-w-3xl">
        <div className="mb-6">
          <BackLink />
        </div>

        <h1 className="text-3xl font-bold text-primary">
          Wer schuldet am Ende wem wie viel?
          <br />
          Diese App rechnet&rsquo;s aus.
        </h1>
        <p className="mt-3 text-base leading-relaxed text-ink-soft">
          Faire Aufteilung gemeinsamer Kosten auf Segeltörns, auch wenn die
          Crew wechselt, manche keinen Alkohol trinken und einzelne erst
          später dazustoßen oder früher von Bord gehen.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-ink-soft">
          Die App ist gedacht für Skipper und ihre Crews, die nicht jede
          Ausgabe von Hand in eine Tabelle tippen wollen. Sie läuft auf dem
          Smartphone, das Anmelden geht ohne Passwort (Login-Link per E-Mail),
          und sie rechnet faire Salden auch dann, wenn Crewmitglieder zu
          unterschiedlichen Zeiten an und von Bord gehen.
        </p>
      </div>

      <AboutExplorer phases={phasesData} intro={explorerIntro} />

      {/* Linksbündig auf derselben Kante wie Hero + Explorer. */}
      <div className="max-w-3xl">
      <section className="mt-16 rounded-lg border border-rule bg-paper-soft p-6">
        <h2 className="text-lg font-semibold text-primary">
          Was die App <em>nicht</em> ist
        </h2>
        <ul className="mt-3 ml-5 list-disc space-y-1 text-sm text-ink-soft">
          <li>
            Kein kommerzielles Produkt, sondern ein privates Werkzeug für
            eigene Törns.
          </li>
          <li>Keine Tracking-, Analyse- oder Werbecookies.</li>
          <li>
            Keine Datenweitergabe an Dritte außerhalb der nötigen
            technischen Infrastruktur (siehe Datenschutz).
          </li>
        </ul>
      </section>
      </div>

      {/* Abschluss bewusst seitenmittig (konventioneller Closing-CTA). */}
      <section className="mt-12 text-center">
        <p className="text-sm text-ink-soft">Mit an Bord?</p>
        <Link
          href="/login"
          className="mt-3 inline-flex items-center justify-center rounded-lg bg-primary px-6 py-3 text-sm font-semibold text-paper shadow-sm transition hover:bg-navy-dark focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 focus-visible:ring-offset-paper"
        >
          Anmelden
        </Link>
      </section>

      <p className="mt-12 text-center text-xs text-ink-soft">
        <Link href="/datenschutz" className="hover:text-primary">
          Datenschutz
        </Link>
        <span className="mx-2">·</span>
        <Link href="/kontakt" className="hover:text-primary">
          Kontakt
        </Link>
      </p>
    </main>
  );
}
