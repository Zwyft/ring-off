# Push notifications

Ring Off can push alerts to your phone through **ntfy** or **Gotify**. Paste the endpoint URL into **Settings → Notification URL** and choose which events should notify you.

Motion and doorbell alerts include the latest camera snapshot when one is available. Tap the notification to view the snapshot. In ntfy, use the **Open dashboard** button to open Ring Off. Set **Dashboard URL** in Settings to the address your phone can reach, for example `https://my-host:8443`. If it is blank, Ring Off uses `RING_OFF_PUBLIC_URL`, then the HTTPS host and port. ntfy receives the image directly. Gotify loads it from the Dashboard URL, so set that field when you use Gotify. In the ntfy app, enable **Download attachments** so the snapshot shows inside the notification.

## ntfy

[ntfy.sh](https://ntfy.sh) is free and needs no account for public topics.

1. Install the ntfy app on your phone and subscribe to a topic with a long, hard-to-guess name.
2. Paste the topic URL into Settings:

```
https://ntfy.sh/your-secret-topic
```

::: warning Topic names are passwords
Anyone who knows a public ntfy topic name can read its messages. Use a random name, or run your own ntfy server.
:::

### Self-hosted ntfy

A self-hosted ntfy server must allow attachments so snapshots show in the notification. Add these settings to `server.yml` and restart ntfy:

```yaml
base-url: "https://ntfy.example.com"
attachment-cache-dir: "/var/cache/ntfy/attachments"
attachment-file-size-limit: "5M"
attachment-total-size-limit: "1G"
attachment-expiry-duration: "12h"
```

`base-url` must be the address your phone uses to reach ntfy. Make sure the attachment folder is writable by the ntfy user, and keep it on a persistent volume in Docker so images survive container restarts. `attachment-expiry-duration` is capped by `cache-duration`, so a shorter message cache also shortens the attachment lifetime. If an image upload fails, Ring Off logs a warning and sends a text-only alert instead.

## Gotify

[Gotify](https://gotify.net) is self-hosted. Create an application in Gotify, copy its token and paste the message URL:

```
https://gotify.yourhost.com/message?token=YOUR_APP_TOKEN
```

## Which events notify

| Setting | Default | Sent when |
|---|---|---|
| Notify on Doorbell | on | the doorbell is pressed |
| Notify on Motion | on | motion is detected |
| Notify on Low Battery | on | a battery drops below the **Low Battery Threshold** (20 % by default) |
| Notify on Connection Lost | on | a device goes offline |

Ring Off also sends one alert through the same URL when the HTTPS certificate has 30 days or fewer left. It sends one alert for each certificate expiry, so a restart does not send it again.

## Test it

The setup wizard's **Alerts** step has a **Send a test notification** button that reports the exact HTTP status. Open it via **Settings → Run setup again**.

The request is sent from the **server**, not your browser — the notification service must be reachable from the machine running Ring Off.

Nothing arriving? See [Push notifications are not delivered](/troubleshooting#push-notifications-are-not-delivered).
