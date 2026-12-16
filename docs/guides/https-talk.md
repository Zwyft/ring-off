# HTTPS & two-way talk

Two-way talk lets you speak through a Ring doorbell's speaker from the Ring Off dashboard. Browsers only allow microphone access on secure pages: an `https://` address or `localhost`. Ring Off serves the dashboard on plain HTTP port 8080 by default, so you need the optional HTTPS service to use talk from another device.

## How two-way talk works {#how-two-way-talk-works}

When a doorbell rings, the dashboard shows a doorbell card with a snapshot, **View live**, **Talk** and a link to the latest recording. Select **Talk** and allow microphone access. The card shows **Talking**. Select **Stop** to end the call.

- Two-way talk needs `go2rtc` (the live streaming service) and a doorbell or camera with a speaker.
- Use **View live** to see the camera before you talk. The talk panel shows the live picture while you talk.
- If you open the dashboard over plain HTTP, the card stays visible, but **Talk** shows that HTTPS is needed.
- Starting talk does not change your Ring sign-in.

## Health card {#health-card}

The dashboard shows a **System health** card with two checks:

- **HTTPS certificate** — shows the expiry date and the days left. The badge turns amber when 30 days or fewer remain, and red when the certificate has expired. The webapp reads the certificate from Caddy at `caddy:8443` inside the Docker network.
- **Ring sign-in** — shows **Signed in** when a Ring token is saved for ring-mqtt. When it shows **Not signed in**, open **Settings** and select **Run setup again** to sign in.

When the HTTPS service is not running, the card shows **Off**. If you use another HTTPS proxy, mount the certificate into the webapp and set `HTTPS_CERT_FILE` — see [Environment variables](/configuration/environment#https-service).

Ring Off also sends a push notification through your existing notification URL when the certificate has 30 days or fewer left. It sends one alert for each certificate expiry, so a restart does not send it again. Set the URL under **Settings → Push Notifications**.

## Start the HTTPS service {#start-the-https-service}

The optional `caddy` service adds HTTPS on port **8443**. Your existing HTTP port 8080 keeps working. Start the service with the `https` profile:

```bash
docker compose --profile https up -d
```

You can use a local certificate or a certificate you already have.

### Local certificate (no domain) {#local-certificate}

Set `RING_OFF_HTTPS_HOST` to the address you type in the browser, then start the service:

```bash
RING_OFF_HTTPS_HOST=192.168.1.20 docker compose --profile https up -d
```

Use `localhost` if you open the dashboard on the Docker host itself. On the first start, Caddy creates a local certificate authority and a certificate for that address. Install the root certificate on each device that opens the dashboard:

```
data/caddy/caddy/pki/authorities/local/root.crt
```

Then open `https://192.168.1.20:8443`. If you change the address later, run the command again with the new value.

### Trusted certificate (for example Tailscale) {#trusted-certificate}

Use this when you already have a certificate for a host name. Save the certificate and key as `certs/cert.pem` and `certs/key.pem` (this folder is gitignored), and add this to `docker-compose.override.yml`:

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

Start the service and open `https://my-host.example.com:8443`:

```bash
docker compose --profile https up -d
```

With Tailscale, create the files for your machine's name:

```bash
tailscale cert --cert-file cert.pem --key-file key.pem my-host.tailnet.ts.net
```

A Tailscale certificate expires. Create a new one before it expires, then restart Caddy:

```bash
docker compose --profile https restart caddy
```

## Ports and WebRTC {#ports-and-webrtc}

- Caddy publishes port **8443** on the host by default. To use another host port, set `HTTPS_PORT` when you start the service: `HTTPS_PORT=9443 docker compose --profile https up -d`. Then open `https://<address>:9443`.
- WebRTC video, audio and talk go directly from the browser to go2rtc on port **8555** (TCP and UDP). The browser uses the host name in the page address. If that name does not point to the Docker host, set [`WEBRTC_CANDIDATE_HOST`](/configuration/environment#commonly-changed) on the webapp. See [Behind a reverse proxy](/guides/streaming#behind-a-reverse-proxy).
- For access from outside your network, switch on **Password Protection** in [Settings](/configuration/settings#access). See [Ports & security](/configuration/ports).

## Troubleshooting {#troubleshooting}

- **"Two-way talk needs HTTPS."** Open the dashboard with the `https://` address and port 8443, not the HTTP address on port 8080.
- **"Microphone blocked."** Allow microphone access for the site in your browser. Also check the microphone privacy setting of your operating system, then select **Try again**.
- **"No microphone found."** Connect a microphone or choose another input device, then select **Try again**.
- **"The talk connection failed."** Check that `go2rtc` runs and that port 8555 is reachable from the browser (TCP and UDP). Then select **Try again**.
- **The browser shows a certificate warning.** For a local certificate, install the root certificate on that device. For a trusted certificate, check that the host name matches the certificate.
- **The page does not load on port 8443.** Check with `docker compose --profile https ps` that `caddy` is up, and check that your firewall allows port 8443.

More help: [Troubleshooting](/troubleshooting#two-way-talk-does-not-work).
