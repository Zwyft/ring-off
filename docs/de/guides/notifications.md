# Push-Benachrichtigungen

Ring Off kann Hinweise über **ntfy** oder **Gotify** aufs Handy schicken. Füge die URL unter **Settings → Notification URL** ein und wähle, bei welchen Ereignissen du benachrichtigt werden willst.

Bewegungs- und Klingel-Hinweise enthalten das letzte Kamerabild, wenn eines verfügbar ist. Tippe auf die Nachricht, um das Bild zu öffnen. In ntfy öffnet die Schaltfläche **Open dashboard** Ring Off. Setze **Dashboard URL** in den Einstellungen auf die Adresse, die dein Handy erreicht, zum Beispiel `https://mein-host:8443`. Ist das Feld leer, nutzt Ring Off `RING_OFF_PUBLIC_URL` und danach HTTPS-Host und Port. ntfy bekommt das Bild direkt. Gotify lädt es über die Dashboard URL, setze das Feld also bei Gotify. Aktiviere in der ntfy-App **Download attachments**, damit das Bild in der Nachricht erscheint.

## ntfy {#ntfy}

[ntfy.sh](https://ntfy.sh) ist kostenlos und braucht für öffentliche Topics kein Konto.

1. Installiere die ntfy-App und abonniere ein Topic mit einem langen, schwer zu erratenden Namen.
2. Füge die Topic-URL in den Einstellungen ein:

```
https://ntfy.sh/dein-geheimes-topic
```

::: warning Topic-Namen sind Passwörter
Wer den Namen eines öffentlichen ntfy-Topics kennt, kann dessen Nachrichten mitlesen. Nimm einen zufälligen Namen oder betreibe einen eigenen ntfy-Server.
:::

### Eigener ntfy-Server

Ein eigener ntfy-Server muss Anhänge erlauben, damit Bilder in der Benachrichtigung erscheinen. Füge diese Einstellungen in `server.yml` ein und starte ntfy neu:

```yaml
base-url: "https://ntfy.example.com"
attachment-cache-dir: "/var/cache/ntfy/attachments"
attachment-file-size-limit: "5M"
attachment-total-size-limit: "1G"
attachment-expiry-duration: "12h"
```

`base-url` muss die Adresse sein, die dein Handy für ntfy nutzt. Der ntfy-Benutzer braucht Schreibrechte für den Anhang-Ordner. Lege den Ordner in Docker auf ein dauerhaftes Volume, damit Bilder einen Neustart des Containers überstehen. `attachment-expiry-duration` wird durch `cache-duration` begrenzt; ein kürzerer Nachrichten-Cache verkürzt also auch die Lebensdauer der Anhänge. Wenn ein Bild-Upload fehlschlägt, schreibt Ring Off eine Warnung ins Protokoll und sendet stattdessen eine Text-Benachrichtigung.

## Gotify {#gotify}

[Gotify](https://gotify.net) betreibst du selbst. Lege in Gotify eine Application an, kopiere deren Token und füge die Message-URL ein:

```
https://gotify.deinhost.de/message?token=DEIN_APP_TOKEN
```

## Welche Ereignisse benachrichtigen {#which-events-notify}

| Einstellung | Standard | Wann |
|---|---|---|
| Notify on Doorbell | an | jemand klingelt |
| Notify on Motion | an | Bewegung wird erkannt |
| Notify on Low Battery | an | ein Akku fällt unter **Low Battery Threshold** (standardmäßig 20 %) |
| Notify on Connection Lost | an | ein Gerät geht offline |

Ring Off sendet außerdem einen Hinweis über dieselbe URL, wenn das HTTPS-Zertifikat 30 Tage oder weniger gültig ist. Pro Ablaufdatum wird nur eine Nachricht gesendet, auch nach einem Neustart nicht erneut.

## Testen {#test-it}

Im Schritt **Alerts** des Einrichtungsassistenten gibt es den Knopf **Send a test notification**, der den genauen HTTP-Status meldet. Du erreichst ihn über **Settings → Run setup again**.

Die Nachricht wird vom **Server** verschickt, nicht von deinem Browser – der Benachrichtigungsdienst muss also von dem Rechner aus erreichbar sein, auf dem Ring Off läuft.

Es kommt nichts an? Siehe [Push-Benachrichtigungen kommen nicht an](/de/troubleshooting#push-notifications-are-not-delivered).
