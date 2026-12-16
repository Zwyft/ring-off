# HTTPS & Gegensprechen

Mit dem Gegensprechen sprichst du über den Lautsprecher einer Ring-Türklingel aus dem Ring-Off-Dashboard. Browser erlauben das Mikrofon nur auf sicheren Seiten: einer `https://`-Adresse oder `localhost`. Ring Off liefert das Dashboard standardmäßig über HTTP auf Port 8080. Für das Gegensprechen von einem anderen Gerät brauchst du deshalb den optionalen HTTPS-Dienst.

## So funktioniert das Gegensprechen {#how-two-way-talk-works}

Wenn es klingelt, zeigt das Dashboard eine Klingelkarte mit Vorschaubild, **View live**, **Talk** und einem Link zur letzten Aufnahme. Wähle **Talk** und erlaube den Zugriff auf das Mikrofon. Die Karte zeigt **Talking**. Mit **Stop** beendest du das Gespräch.

- Gegensprechen braucht `go2rtc` (den Dienst für das Live-Bild) und eine Klingel oder Kamera mit Lautsprecher.
- Mit **View live** siehst du die Kamera vor dem Gespräch. Das Gesprächsfenster zeigt das Live-Bild während des Gesprächs.
- Öffnest du das Dashboard über einfaches HTTP, bleibt die Karte sichtbar, aber **Talk** meldet, dass HTTPS nötig ist.
- Das Starten eines Gesprächs ändert deine Ring-Anmeldung nicht.

## Gesundheitskarte {#health-card}

Das Dashboard zeigt eine Karte **System health** mit zwei Prüfungen:

- **HTTPS certificate** — zeigt das Ablaufdatum und die verbleibenden Tage. Die Markierung wird gelb, wenn 30 Tage oder weniger übrig sind, und rot, wenn das Zertifikat abgelaufen ist. Die Webapp liest das Zertifikat von Caddy unter `caddy:8443` im Docker-Netz.
- **Ring sign-in** — zeigt **Signed in**, wenn ein Ring-Token für ring-mqtt gespeichert ist. Steht dort **Not signed in**, öffne **Settings** und wähle **Run setup again**, um dich anzumelden.

Läuft der HTTPS-Dienst nicht, zeigt die Karte **Off**. Wenn du einen anderen HTTPS-Proxy nutzt, binde das Zertifikat in die Webapp ein und setze `HTTPS_CERT_FILE` – siehe [Umgebungsvariablen](/de/configuration/environment#https-service).

Ring Off sendet außerdem eine Push-Benachrichtigung über deine vorhandene Benachrichtigungs-URL, wenn das Zertifikat 30 Tage oder weniger gültig ist. Pro Ablaufdatum wird nur eine Nachricht gesendet, auch nach einem Neustart nicht erneut. Setze die URL unter **Settings → Push Notifications**.

## HTTPS-Dienst starten {#start-the-https-service}

Der optionale Dienst `caddy` ergänzt HTTPS auf Port **8443**. Dein bestehender HTTP-Port 8080 funktioniert weiter. Starte den Dienst mit dem Profil `https`:

```bash
docker compose --profile https up -d
```

Du kannst ein lokales Zertifikat von Caddy oder ein vorhandenes Zertifikat nutzen.

### Lokales Zertifikat (ohne Domain) {#local-certificate}

Setze `RING_OFF_HTTPS_HOST` auf die Adresse, die du im Browser eingibst, und starte den Dienst:

```bash
RING_OFF_HTTPS_HOST=192.168.1.20 docker compose --profile https up -d
```

Nimm `localhost`, wenn du das Dashboard auf dem Docker-Host selbst öffnest. Beim ersten Start legt Caddy eine lokale Zertifizierungsstelle und ein Zertifikat für diese Adresse an. Installiere das Root-Zertifikat auf jedem Gerät, das das Dashboard öffnet:

```
data/caddy/caddy/pki/authorities/local/root.crt
```

Öffne dann `https://192.168.1.20:8443`. Wenn du die Adresse später änderst, führe den Befehl mit dem neuen Wert erneut aus.

### Vertrauenswürdiges Zertifikat (z. B. Tailscale) {#trusted-certificate}

Nutze das, wenn du bereits ein Zertifikat für einen Hostnamen hast. Speichere Zertifikat und Schlüssel als `certs/cert.pem` und `certs/key.pem` (dieser Ordner wird von git ignoriert) und ergänze in `docker-compose.override.yml`:

```yaml
services:
  caddy:
    command: ["caddy", "run", "--config", "/etc/caddy/Caddyfile.cert", "--adapter", "caddyfile"]
    volumes:
      - ./certs/cert.pem:/certs/cert.pem:ro
      - ./certs/key.pem:/certs/key.pem:ro
    environment:
      - RING_OFF_HTTPS_HOST=my-host.example.com
  webapp:
    environment:
      - RING_OFF_HTTPS_HOST=my-host.example.com
```

Starte den Dienst und öffne `https://my-host.example.com:8443`:

```bash
docker compose --profile https up -d
```

Mit Tailscale erstellst du die Dateien für den Namen deines Rechners:

```bash
tailscale cert --cert-file cert.pem --key-file key.pem my-host.tailnet.ts.net
```

Ein Tailscale-Zertifikat läuft ab. Erstelle rechtzeitig ein neues und starte Caddy neu:

```bash
docker compose --profile https restart caddy
```

## Ports und WebRTC {#ports-and-webrtc}

- Caddy veröffentlicht standardmäßig Port **8443** auf dem Host. Für einen anderen Host-Port setze `HTTPS_PORT` beim Start: `HTTPS_PORT=9443 docker compose --profile https up -d`. Öffne dann `https://<adresse>:9443`.
- WebRTC-Bild, -Ton und Gegensprechen gehen direkt vom Browser zu go2rtc auf Port **8555** (TCP und UDP). Der Browser nutzt den Hostnamen aus der Seitenadresse. Zeigt dieser Name nicht auf den Docker-Host, setze [`WEBRTC_CANDIDATE_HOST`](/de/configuration/environment#commonly-changed) bei der Webapp. Siehe [Hinter einem Reverse Proxy](/de/guides/streaming#behind-a-reverse-proxy).
- Für Zugriff von außerhalb deines Netzes schalte **Password Protection** in den [Einstellungen](/de/configuration/settings#access) ein. Siehe [Ports & Sicherheit](/de/configuration/ports).

## Fehlerbehebung {#troubleshooting}

- **„Two-way talk needs HTTPS.“** Öffne das Dashboard über die `https://`-Adresse mit Port 8443, nicht über die HTTP-Adresse mit Port 8080.
- **„Microphone blocked.“** Erlaube dem Browser den Zugriff auf das Mikrofon. Prüfe auch die Mikrofon-Einstellung deines Betriebssystems und wähle dann **Try again**.
- **„No microphone found.“** Schließe ein Mikrofon an oder wähle ein anderes Eingabegerät und wähle dann **Try again**.
- **„The talk connection failed.“** Prüfe, ob `go2rtc` läuft und ob Port 8555 vom Browser erreichbar ist (TCP und UDP). Wähle dann **Try again**.
- **Der Browser zeigt eine Zertifikatswarnung.** Installiere bei einem lokalen Zertifikat das Root-Zertifikat auf diesem Gerät. Prüfe bei einem vertrauenswürdigen Zertifikat, ob der Hostname zum Zertifikat passt.
- **Die Seite lädt nicht auf Port 8443.** Prüfe mit `docker compose --profile https ps`, ob `caddy` läuft, und ob deine Firewall Port 8443 erlaubt.

Mehr Hilfe: [Fehlerbehebung](/de/troubleshooting#two-way-talk-does-not-work).
