# Digitale Visitenkarte

Node.js-Webseite für eine digitale Business-Card mit Admin-Bereich, vCard-Export, Bot-Schutz für E-Mail/Telefon und optionalem ALTCHA-Gate (v1-Challenge/Verify-Flow).

## Features

- **Visitenkarte**: Header-Bild, Profilbild, Firmen-Logo, Claim, Name, Firma, Position, E-Mail, Telefon, Website, postalische Firmenanschrift und Standort
- **Bot-Schutz**: E-Mail und Telefon werden erst nach Klick auf „E-Mail anzeigen“ / „Telefon anzeigen“ sichtbar (nicht an Crawler ausgeliefert)
- **vCard**: Button „Kontakt speichern (vCard)“ lädt eine .vcf-Datei inkl. komprimiertem Profilbild (max. 400x400), Geburtstag (optional), geschäftlicher und privater E-Mail-Adresse sowie postalischer Firmenanschrift
- **ALTCHA (optional)**: Wenn im Admin aktiviert, erscheint beim **ersten Aufruf** (inkl. `curl` oder erstem Besuch) zuerst nur eine Bestätigungsseite. Nach bestandenem ALTCHA wird ein Cookie gesetzt; danach wird die eigentliche Karten-Seite angezeigt. vCard-Download funktioniert dann ohne erneutes Captcha.
- **Favicon**: Zeigt das Profilbild
- **Social-Links**: LinkedIn, Mastodon, Signal, X, GitHub, Instagram, Facebook, Telegram, WhatsApp, Xing, Website – mit Icons
- **Teilen / QR-Code**: Seite `/share` mit QR-Code zur Visitenkarte (optional mit Profilbild in der Mitte)
- **Admin** (`/admin.html`): Alle Texte bearbeiten, Header-, Profil- und Firmen-Logo hochladen, Farben anpassen, ALTCHA aktivieren und Secret-Key eintragen
- **Neue Admin-Felder**: `Firma postalisch`, `Standort`, `Geburtstag` (`TT.MM` oder `TT.MM.JJJJ`), `Private E-Mail-Adresse`

## Start mit Docker (Port 7766)

1. Passwort setzen:
   ```bash
   cp .env.example .env
   # .env bearbeiten: ADMIN_PASSWORD=dein-sicheres-passwort
   ```

2. Starten:
   ```bash
   docker compose up -d
   ```

3. Im Browser: **http://localhost:7766**

4. Admin: **http://localhost:7766/admin.html** – Anmeldung mit dem Passwort aus `.env`

### Deployment auf einen Remote-Host (`deploy.sh`)

```bash
./deploy.sh <user@host> <abs. path>
# Beispiel:
./deploy.sh corona@vps.example.com /opt/acv
```

- Überträgt nur die zum Bauen und Starten benötigten Dateien (keine `.git`-Bestandteile, kein `node_modules/`, keine lokalen `data/`- oder `uploads/`-Daten).
- Bestehende `docker-compose.yml`, `.env`, `data/` und `uploads/` auf dem Zielhost werden **nicht** überschrieben oder verändert (`rsync --delete` mit expliziten `protect`-Filtern).
- Beim Erst-Deployment werden `docker-compose.yml` und `.env` (aus `.env.example`, Modus `600`) nur angelegt, falls sie noch fehlen. Nach dem Setzen von `ADMIN_PASSWORD` in `.env` baut und startet ein erneuter Aufruf den Container (`docker compose build --pull && docker compose up -d --force-recreate --remove-orphans`).

### Image bauen, versionieren und in eine Registry pushen

Das Image wird aus dem Projektroot mit dem vorhandenen `Dockerfile` gebaut. Daten und Uploads gehören **nicht** ins Image — sie werden wie in `docker-compose.yml` über Volumes angebunden.

**Namenskonvention und Versionierung**

- Repository-Pfad entspricht Registry + optional Namespace + Image-Name, z. B. `docker.io/dein-user/acv` oder `ghcr.io/dein-org/acv`.
- **Semantische Versionen** sind üblich: `MAJOR.MINOR.PATCH` (Beispiel: `1.4.2`). Releases erhalten eigene Tags (`1.4.2`, optional `v1.4.2`); häufig wird zusätzlich `latest` auf die stabile Aktuelle gesetzt.

**Aus dem Repo bauen und taggen** (Projektroot, Platzhalter ersetzen):

```bash
export REGISTRY=docker.io          # oder ghcr.io
export NAMESPACE=dein-user         # Docker Hub: Benutzer/Organisation; GHCR: GitHub-User oder -Org
export IMAGE=acv
export VERSION=1.0.0              # echte Release-Version setzen

docker build -t "$REGISTRY/$NAMESPACE/$IMAGE:$VERSION" .
docker tag "$REGISTRY/$NAMESPACE/$IMAGE:$VERSION" "$REGISTRY/$NAMESPACE/$IMAGE:latest"
```

**Docker Hub (`docker.io`)**

1. Konto unter [Docker Hub](https://hub.docker.com/) anlegen, ein Repository (z. B. `dein-user/acv`) erstellen.
2. Anmelden: `docker login`
3. Pushen:
   ```bash
   docker push "$REGISTRY/$NAMESPACE/$IMAGE:$VERSION"
   docker push "$REGISTRY/$NAMESPACE/$IMAGE:latest"
   ```

**GitHub Container Registry (`ghcr.io`)**

1. Klassisches Personal Access Token (PAT) mit Berechtigung `write:packages` (und bei privaten Repos ggf. `read:packages`) oder GitHub Actions nutzen.
2. Anmelden:
   ```bash
   echo "$GITHUB_TOKEN" | docker login ghcr.io -u DEIN_GITHUB_USERNAME --password-stdin
   ```
3. Image-Tag z. B. `ghcr.io/dein-org/acv:1.0.0`; anschließend `docker push` wie oben.

**Version aus Git ableiten** (optional, statt `$VERSION` manuell):

```bash
VERSION=$(git describe --tags --always --dirty 2>/dev/null || echo "0.0.0-$(git rev-parse --short HEAD)")
```

**Deployed Image per Compose nutzen**

Statt `build: .` kann der Dienst festes `image:` verwenden:

```yaml
services:
  web:
    image: ghcr.io/dein-org/acv:1.0.0
    # ports, environment, volumes wie bisher …
```

So bleibt die Umgebung an einer **immutable** Image-Revision festgenagelt; ein Update ist ein erneuter Build mit neuem Versions-Tag und `docker compose pull && docker compose up -d`.

### ALTCHA (Eingangs-Gate)

Im Admin unter **„ALTCHA-Schutz“** kann ein Gate aktiviert werden:

- **Schalter**: „Seite durch ALTCHA schützen“ – aktiviert das Gate für die gesamte Seite.
- **ALTCHA Secret Key**: Freier geheimer Schlüssel (z. B. langes zufälliges Passwort), wird nur serverseitig verwendet.

**Ablauf bei aktiviertem Gate:**

1. Aufruf von `/` (z. B. `curl https://deine-domain/` oder erster Besuch im Browser) liefert **nur** die Gate-Seite: Titel, Hinweistext und ALTCHA-Widget – keine Karten-Daten.
2. Nach erfolgreicher ALTCHA-Bestätigung wird das Formular an `POST /api/altcha-gate` gesendet, Server prüft die Lösung, setzt Cookie `acv_gate` (30 Min. gültig) und leitet auf `/` weiter.
3. Beim erneuten Laden von `/` wird mit gültigem Cookie die **normale Visitenkarten-HTML** ausgeliefert.
4. vCard-Download (`GET /api/vcard`) ist mit gültigem Gate-Cookie möglich – kein zweites Captcha.

#### Kurze ALTCHA-Setup-Anleitung

1. Im Admin (`/admin.html`) den Bereich **ALTCHA-Schutz** öffnen.
2. Schalter **„Seite durch ALTCHA schützen“** aktivieren.
3. Ein starkes Geheimnis in **ALTCHA Secret Key** eintragen (mindestens 32 Zeichen, zufällig).
4. Speichern (passiert automatisch nach kurzer Verzögerung).
5. Seite neu laden und prüfen: Beim ersten Aufruf erscheint die ALTCHA-Gate-Seite, danach wird die Karte freigeschaltet.

Beispiel zum Erzeugen eines Secrets (Linux/macOS):

```bash
openssl rand -base64 48
```

#### Smoke-Test (ALTCHA-Gate)

1. ALTCHA im Admin aktivieren und Secret setzen.
2. Browser ohne Gate-Cookie:
   - `GET /` zeigt zuerst die Gate-Seite.
3. Challenge prüfen:
   - `GET /api/altcha-challenge` liefert ein JSON mit typischen v1-Feldern wie `challenge`, `salt`, `algorithm`, `maxnumber`, `signature`.
4. Widget im Browser bestätigen:
   - `POST /api/altcha-gate` setzt Cookie `acv_gate` und leitet auf `/` weiter.
5. Danach:
   - `GET /` liefert die Karten-Seite.
   - `GET /api/vcard` funktioniert mit gültigem Gate-Cookie ohne erneutes Captcha.

Optionales Debugging:

- Mit `ALTCHA_DEBUG=1` werden zusätzliche ALTCHA-Diagnose-Logs aktiviert.
- Ohne diese Variable läuft nur minimales, produktionsnahes Logging.

## Lokal ohne Docker

```bash
cp .env.example .env
# ADMIN_PASSWORD in .env setzen
npm install
PORT=7766 node server.js
```

## Umgebung

| Variable              | Beschreibung                                                                 |
|-----------------------|-------------------------------------------------------------------------------|
| `ADMIN_PASSWORD`      | Pflicht in Produktion / Docker Compose (alternativ `ADMIN_PASSWORD_HASH`). |
| `ADMIN_PASSWORD_HASH` | Optional (empfohlen): `scrypt$<saltHex>$<hashHex>` statt Klartext-Passwort. |
| `ADMIN_TOTP_SECRET`   | Optional: Base32-Secret für RFC 6238 TOTP 2FA beim Admin-Login. |
| `PORT`                | Server-Port (Standard: 7766)                                                  |
| `BIND_ADDRESS`        | Bind-Adresse für Docker Compose (Standard: `127.0.0.1` für Reverse-Proxy; für direkten LAN-Zugriff `0.0.0.0`). |
| `PUBLIC_URL`          | Öffentliche URL der Karte (z. B. `https://card.example.com`) bei Reverse-Proxy; wird für QR-Code, Canonical/OG-Tags und Origin-Prüfung genutzt. |
| `SESSION_SECRET`      | Optional. Geheimer Schlüssel für Admin-Session-Cookies (z. B. `openssl rand -hex 32`). |
| `COOKIE_SECURE`       | Optional (`true`/`false`). Erzwingt das `Secure`-Flag auf Cookies. Leer = automatisch. |
| `TRUST_PROXY`         | Optional. Anzahl vertrauenswürdiger Reverse-Proxy-Hops (Standard: `1` in Produktion, `0` in Entwicklung). |
| `ALTCHA_DEBUG`        | Optional (`1`/`0`). Aktiviert zusätzliche ALTCHA-Diagnose-Logs. |
| `NODE_ENV`            | `production` im Docker-Image. |

**Persistente Speicherung:** Alle Daten liegen dauerhaft auf der Festplatte:
- Karten-Daten (Texte, Farben, Einstellungen, ALTCHA-Status/Secret, postalische Firma, Standort, Geburtstag, private E-Mail-Adresse): `data/card.json`
- Hochgeladene Bilder: Ordner `uploads/`

Bei Docker werden **benannte Volumes** (`card-data`, `card-uploads`) verwendet – die Daten bleiben bei Container-Neustarts und auch nach `docker compose down` erhalten. Backup/Sicherung: `docker run --rm -v acv_card-data:/data -v $(pwd):/backup alpine tar czf /backup/card-data-backup.tar.gz -C /data .` (und analog für `acv_card-uploads`). Ohne Docker liegen die Dateien direkt im Projektordner (`./data`, `./uploads`).

**Relevante Routen:** `/` und `/index.html` = Visitenkarte (ohne Klartext-E-Mail/Telefon). `/share` = Offline-fähige QR-Code-Seite (PWA). `/c/:token` = Zeitlich begrenzte NFC-/Event-Links mit optionalem CAPTCHA-Bypass. `/admin.html` = Admin (inkl. Live-Vorschau, Statistik, PGP & Share-Link-Manager). `/api/card` = öffentliches Karten-JSON (nur Flags `hasEmail`/`hasPhone`). `POST /api/contact/reveal` = gezielter Abruf von E-Mail/Telefon/Fax (ALTCHA-v2-geschützt). `/api/vcard` = vCard 3.0/4.0 Download (ALTCHA-v2-geschützt). `/api/pgp` = PGP Public Key (`.asc`). `/api/og-image.png` = dynamisches Open-Graph-Bild (1200×630). `/manifest.webmanifest` = PWA-Manifest. `/api/altcha-challenge` = ALTCHA-v2-Challenge (`PBKDF2/SHA-256`). `/healthz` = Healthcheck.

## Node.js und Abhängigkeiten

Das Projekt ist auf **Node.js 24 LTS** ausgelegt (`engines.node` in `package.json`, `Dockerfile` mit gepinntem `node:24.24.0-alpine`). Alle Dependencies sind über `package-lock.json` fixiert (`npm ci --omit=dev`). Das ALTCHA-v3-Widget (`altcha@3.9.1`) und die Schriftart `DM Sans` werden **lokal selbst gehostet** (`public/vendor/`, `public/fonts/`) – es werden keine externen CDNs geladen.

Tests ausführen: `npm test` (nutzt `node --test`).

| Paket              | Projekt-Version | Node 24 |
|--------------------|-----------------|---------|
| **altcha-lib**     | ^2.10.0         | ✅      |
| **compression**    | ^1.8.2          | ✅      |
| **cookie-parser**  | ^1.4.7          | ✅      |
| **cookie-session** | ^2.1.1          | ✅      |
| **express**        | ^5.3.0          | ✅      |
| **multer**         | ^2.5.0          | ✅      |
| **qrcode**         | ^1.5.4          | ✅      |
| **sharp**          | ^0.35.6         | ✅      |

## Changelog

### 2026-02

- **Node.js 24**: Projekt auf Node.js 24 umgestellt (`Dockerfile` mit `node:24-alpine`, `.nvmrc`, `engines.node`).
- **Dependency-Update auf latest**: `compression`, `cookie-parser`, `cookie-session`, `express` (v5), `multer` (v2), `qrcode`, `sharp`, `altcha-lib` auf aktuelle Versionen aktualisiert.
- **ALTCHA als Eingangs-Gate**: Beim ersten Aufruf von `/` (auch via `curl`) wird zuerst die Gate-Seite angezeigt; nach erfolgreicher Verifizierung wird per Cookie freigeschaltet.
- **ALTCHA stabilisiert (v1-Flow)**: Challenge und Verifikation laufen im kompatiblen v1-Format; Browser-Fehler durch Format-Mismatch behoben.
- **vCard-Verbesserungen**: Foto wird für die vCard auf max. `400x400` skaliert und komprimiert; Geburtstag (`TT.MM` oder `TT.MM.JJJJ`) wird als `BDAY` ausgegeben; private E-Mail-Adresse wird als `EMAIL;TYPE=HOME` ergänzt.
- **Neue Admin-Felder**: `Firma postalisch`, `Standort`, `Geburtstag`, `Private E-Mail-Adresse`.
- **Adressdarstellung**: Karte zeigt postalische Firmenanschrift ohne Land; Standort wird unter der Adresse angezeigt; vCard verwendet die postalische Firmenadresse.
- **Mobile UX**: Download-Button größer und prägnanter; zusätzlicher Safe-Area-Abstand gegen Android-Navigationsleiste; mobiler pulsierender Accent für den Button.
- **Logging bereinigt**: Ausführliche ALTCHA-Debug-Logs sind jetzt optional und nur mit `ALTCHA_DEBUG=1` aktiv.

### 2026-05

- **Dokumentation**: Anleitung zum Bauen, Versionieren und Pushen des Docker-Images zu Docker Hub oder GitHub Container Registry (`README.md`).
