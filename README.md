# Tellr Desktop

Desktop-App für [Tellr](https://github.com/Man-in-Black/tellr) – eine schlanke Hülle (Electron) um die
Tellr-Weboberfläche für **Linux, Windows und macOS**.

- **Eigenes Fenster** mit Tellr-Symbol, Fenstergröße wird gemerkt
- **Symbol im Infobereich** (Tray): roter Punkt und Zähler bei Neuem (Mails, Chats, Termine), Menü mit „Neue E-Mail",
  Autostart, Server-Adresse; beim Schließen läuft Tellr im Hintergrund weiter
- **Links im Standardbrowser:** Links auf andere Seiten gehen über das Betriebssystem an den Standardbrowser.
  Chromium-Browser (Vivaldi, Chrome, Edge, Brave …) öffnen sie im **zuletzt aktiven Profil** – anders als
  eine installierte PWA, die Links immer in ihrem eigenen Profil öffnet. Firefox nimmt sein Standardprofil.
- **Sandbox für fremde Links:** Je nach Einstellung in Tellr (Einstellungen → Allgemein → „Links öffnen“,
  Standard und Sperre durch den Administrator unter Admin → Richtlinien) öffnen Links im Browser, in einer
  **Sandbox** oder die App fragt jedes Mal nach. Die Sandbox ist ein eigenes Fenster mit flüchtiger Sitzung
  nur im Arbeitsspeicher – ohne Cookies und Anmeldungen aus Tellr, ohne Downloads und ohne Berechtigungen
  (Kamera, Standort, Benachrichtigungen …); beim Schließen wird alles gelöscht. Die Leiste oben zeigt die
  echte Adresse und öffnet die Seite mit „Im Browser öffnen“ jederzeit im normalen Browser. Per Rechtsklick
  auf einen Link stehen immer beide Wege zur Wahl, der eingestellte Standard ist markiert – ab Tellr 1.18.0
  auch in Tellrs eigenen Menüs (Chat-Nachrichten, Notizen, Aufgaben …).
- **mailto:-Links** aus anderen Programmen öffnen eine neue Nachricht in Tellr
- **Benachrichtigungen des Systems** für neue Mails, Chats und Termine, solange die App läuft – ein Klick öffnet die passende Stelle in Tellr
- Rechtschreibprüfung (Deutsch/Englisch) und Kontextmenü mit Kopieren/Einfügen
- **Anrufe im Team-Chat** mit Mikrofon, Kamera und **Bildschirmfreigabe** (Auswahl von Bildschirm oder Fenster;
  macOS ab 15 und Linux mit Wayland zeigen die Auswahl des Systems)
- **Fernsteuerung im Anruf** (ab 1.4.0, Tellr ab 1.30.0): Teilst du einen ganzen Bildschirm, kann eine andere Person
  im Anruf die Steuerung anfragen. Erst nach deinem „Erlauben“ in Tellr übernimmt sie Maus und Tastatur; solange
  zeigt die App oben auf dem Bildschirm eine rote Leiste „… steuert diesen Bildschirm – Beenden“

Die App lädt die Oberfläche direkt von deinem Tellr-Server. **Neue Tellr-Funktionen brauchen kein
App-Update** – sie sind nach dem nächsten Neuladen da. Aktualisieren muss man die App nur für neue
Electron-Versionen (Sicherheitsupdates) oder Änderungen an der Hülle selbst.

## Installation

Pakete gibt es unter [Releases](https://github.com/Man-in-Black/tellr-desktop/releases/latest).
Beim ersten Start fragt die App nach der Adresse deines Tellr-Servers (z. B. `https://mail.example.de`).

| System | Datei | Hinweis |
| --- | --- | --- |
| Debian/Ubuntu | `Tellr-….deb` (x64 / arm64) | `sudo apt install ./Tellr-….deb` |
| Linux allgemein | `Tellr-….AppImage` (x64 / arm64) | ausführbar machen und starten |
| Windows | `Tellr-Setup-…-x64.exe` / `-arm64.exe` | nicht signiert: SmartScreen → *Weitere Informationen → Trotzdem ausführen* |
| macOS | `Tellr-…-arm64.dmg` (Apple Silicon) / `-x64.dmg` (Intel) | nicht notarisiert, siehe unten |

**macOS:** Die App ist nur ad-hoc signiert. Nach dem Kopieren nach *Programme* einmalig im Terminal
freigeben und dann normal starten:

```bash
xattr -dr com.apple.quarantine /Applications/Tellr.app
```

Für die **Bildschirmfreigabe** fragt macOS beim ersten Mal nach der Berechtigung *Bildschirm- und
Systemaudioaufnahme*. Nach dem Erlauben Tellr einmal beenden und neu starten.

**Fernsteuerung:** Unter macOS braucht Tellr die Berechtigung *Bedienungshilfen* (Systemeinstellungen →
Datenschutz & Sicherheit → Bedienungshilfen); die App fragt beim ersten Erlauben danach. Weil die App nur ad-hoc
signiert ist, kann macOS die Berechtigung nach einem Update vergessen – dann Tellr dort einmal entfernen und neu
hinzufügen. Unter Linux mit **Wayland** fragt das System beim Erlauben selbst nach, welcher Bildschirm gesteuert
werden darf (Portal *RemoteDesktop*, z. B. GNOME und KDE); unter **X11** braucht es `libxtst6`. Unter Windows
erreichen Eingaben keine Fenster, die mit Administratorrechten laufen, und keine Abfragen der Benutzerkontensteuerung.

**Symbol im Infobereich unter GNOME:** GNOME zeigt Tray-Symbole nur mit der Erweiterung
„AppIndicator and KStatusNotifierItem Support" (bei Ubuntu vorinstalliert). Ohne sie bringt ein erneuter
Start von Tellr das Fenster zurück; „Beim Schließen im Infobereich bleiben" lässt sich im Menü abschalten.

**Als E-Mail-Programm festlegen:** im Tray-Menü oder in Tellr unter *Einstellungen → Allgemein*. Unter
Windows öffnet das die Systemeinstellungen; dort Tellr für „E-Mail"/`MAILTO` wählen.

**Server-Adresse fest vorgeben** (z. B. für Verteilung im Unternehmen): `tellr --server=https://mail.example.de`

## Bekannte Einschränkungen

- **Web Push** gibt es in der App nicht (Electron kann sich bei den Push-Diensten der Browser nicht
  anmelden). Benachrichtigungen kommen, solange die App läuft – auch minimiert im Infobereich.
- **Google-Konten** verbinden: Google lehnt Anmeldungen in eingebetteten Browsern teils ab. Dann das
  Konto einmal im normalen Browser in Tellr verbinden; danach funktioniert es auch in der App.
- Pakete sind nicht mit einem Hersteller-Zertifikat signiert.

## Entwicklung

```bash
npm install
npm start -- --server=https://mail.example.de
```

Pakete bauen: `npm run dist:linux`, `npm run dist:win`, `npm run dist:mac` (macOS-Pakete nur auf einem Mac).
Die GitHub-Actions bauen alle drei Systeme bei jedem Push; ein Tag `vX.Y.Z` erzeugt zusätzlich das Release
„Tellr Desktop X.Y.Z" mit allen Paketen.

| Datei | Inhalt |
| --- | --- |
| `main.js` | Fenster, Tray, Link-Weiterleitung und Sandbox, mailto:, Autostart, Kontextmenü |
| `sandbox-bar.html` | Leiste der Sandbox-Fenster (Adresse, Zurück/Vor, „Im Browser öffnen“) |
| `remote-control.js` | Fernsteuerung: Start/Ende, Zuordnung zum geteilten Monitor, Prüfung der Eingaben |
| `remote-input.js` | Eingaben ins System über [koffi](https://koffi.dev) (Windows user32, macOS CoreGraphics, XTest, Wayland-Portal per D-Bus) |
| `control-bar.html` | Rote Leiste während der Fernsteuerung mit „Beenden“ |
| `preload.js` | Schnittstelle `window.tellrDesktop` für die Tellr-Oberfläche |
| `setup.html` | Eingabe der Server-Adresse (erster Start, nicht erreichbar, „Server-Adresse ändern") |
| `assets/installer.nsh` | Windows-Installer: Anmeldung als E-Mail-Programm |

Die Oberfläche erkennt die App an `window.tellrDesktop` (Gegenstück in Tellr: `web/src/lib/desktop.ts`)
und schaltet dann Service Worker/Web Push ab, leitet mailto:-Links und Benachrichtigungsklicks an die App
weiter. Neue Funktionen der Schnittstelle immer optional halten – ältere App-Versionen laden stets die
aktuelle Oberfläche.

## Mitwirkende

- **Sascha Jelinek** ([@Man-in-Black](https://github.com/Man-in-Black))

## Lizenz

Tellr Desktop ist freie Software unter der **GNU Affero General Public License v3.0 oder neuer** (AGPL-3.0-or-later) – siehe [LICENSE](LICENSE), wie Tellr selbst.
