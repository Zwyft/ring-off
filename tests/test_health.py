"""Dashboard health endpoint: HTTPS certificate expiry and Ring sign-in."""

import asyncio
import ssl
from datetime import datetime, timezone

VALID_CERT = """-----BEGIN CERTIFICATE-----
MIICvjCCAaagAwIBAgIUVNRpf8+KYOOM62Z4NhXbgGvSXa8wDQYJKoZIhvcNAQEL
BQAwGDEWMBQGA1UEAwwNcmluZy1vZmYtdGVzdDAgFw0yNTAxMDEwMDAwMDBaGA8y
MDk5MDEwMTAwMDAwMFowGDEWMBQGA1UEAwwNcmluZy1vZmYtdGVzdDCCASIwDQYJ
KoZIhvcNAQEBBQADggEPADCCAQoCggEBAMUvpUllUoEKjoV2FlV7kKl6+nMxITdQ
AmNfuaJkWsRxqRxRjU1Izc0MXcY18CjkV/deLhC+xXiW7Y5phr3ltRVWXEEOcy2M
1Y8nSI9TJBu6xhEiG6N96djBIPMND8S1p9XlPIvWPZVdKCW8Xy9m5WNmgedZ/F96
sTPOllRR6quelDi1kTXnrDBGxgK8Mxxg2rt9xyd5sGjWqzSvl7NvfRdVf8A7Ae4b
ljH/vekSU7yytJ96pkWf2/D32ho41DtFiRuwAtjBBCDqdHnap4e/2UgAPggX4l3N
wWyO40K+Rq1abpY25JW8Ojbjm0uCY96L7RUoFurXUqgxWA3WLqOyYMUCAwEAATAN
BgkqhkiG9w0BAQsFAAOCAQEADyJEjBSdI4GgWXAvTezrKbfWtrm1kXGUAS/WvRzJ
cjr23bzlmbmImrl5PHJuRRZE/i/qt3KcjheBT8lDr6GkqcCmaewl9PJ/2ASd+ln3
gjBij8CsJfM66rabdSkvAtSltfg9ABG54Y0YqwLhjxQwn9dQVNe4N4c+GONe6NGb
rkYsL6I5S1VFnNOQdhbFQul/m0/MaSjgi4BFh1AJQ+rkOf8gsZ6/aGew0ku2Elkp
RbcWDEldSAm/YjU67CwW1/NLsfb2l3EeCasKxOkgZhwJ+N/qN4pKfbjpyVH6Hyn9
1y3C8oxXPZENCvydbeiDjxnr3GfMIhn0sGPcOhx7Kz37Fw==
-----END CERTIFICATE-----
"""

EXPIRED_CERT = """-----BEGIN CERTIFICATE-----
MIICvDCCAaSgAwIBAgIUeh6cB57y0XBuB6c05xxA8LhTHyUwDQYJKoZIhvcNAQEL
BQAwGDEWMBQGA1UEAwwNcmluZy1vZmYtdGVzdDAeFw05OTAxMDEwMDAwMDBaFw0w
MDAxMDEwMDAwMDBaMBgxFjAUBgNVBAMMDXJpbmctb2ZmLXRlc3QwggEiMA0GCSqG
SIb3DQEBAQUAA4IBDwAwggEKAoIBAQC1pY72zSuh/NMkHR5nnaa3R2HTpEodHKlX
UJA9njcfKFU7YL7CJFSA+QI4VdTBr1RbeH4Agn9RgmXUF9AnWxsQroKuX5L8EZBK
fZlT/r8fPAsNF88v2lIvGmL/O+oPFwtX6xotgFdifVeKYlx7pUPVf7gmw6g01Kqb
G5geIHy5DNApn8Zm3weld6nVWbEa2qO0Nd6UDP7g7PL9Jq6iEH8Mk3idjN9cO5Qu
oSMCV5CU64t/Cpkd2106pKxKyvpMBPMP7wVro2GK8bLmHd+fatCnoft0BuvZH3bh
Iog4ObuhSo8P1yiHX1w1fSsDYHhzDiudtPuDxj0RWzGxQ6JdJqz/AgMBAAEwDQYJ
KoZIhvcNAQELBQADggEBAEVGLkikTQyF+c3Oe3sYXqrfe3/WGYlv48yrk0M1kBvj
eUcPLB/kv8pwSCFe4H+lVOjRQzoaH0xlC5nypjMBtBoux3hCE6r+riLbqac77aKx
+KNMFVIvnAG2YvUc6YOazH4wFsa+q6rgOcXjXmQh0ma7OcwUL+DG4mzuzjQoxC+M
4EjkbbzlutOM678PvtEQEx2V2iRIPBq3zWqusKryDJyAQQL7+FgGjpgMrloo5APh
hboHD5K/CF3XWEfzA5bwRfLvKXZWhNjDFbmU3Ygs1mpjbzl04psMjvdCHeRpFbkt
IN1BRY555EuQ5Tndj/QU9Lm8ili9id3sHSvXKyH/G2M=
-----END CERTIFICATE-----
"""


def client(app):
    from fastapi.testclient import TestClient
    return TestClient(app.app)      # no context manager: skips lifespan/MQTT


def write_cert(app, pem: str):
    path = app.SETTINGS_FILE.parent / "cert.pem"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(pem)
    app.HTTPS_CERT_FILE = str(path)
    return path


def test_health_requires_a_session_when_password_is_set(app):
    asyncio.run(app.set_password(app.SetPasswordRequest(password="hunter2")))
    assert client(app).get("/api/health").status_code == 401


def test_health_reports_signed_out_and_https_off(app):
    body = client(app).get("/api/health").json()
    assert body["ring"]["signed_in"] is False
    assert body["https"]["status"] == "off"
    assert body["https"]["expires_at"] is None


def test_health_reports_ring_signed_in_with_a_token(app):
    app.save_ring_token("TOKEN123")
    body = client(app).get("/api/health").json()
    assert body["ring"]["signed_in"] is True


def test_health_reads_certificate_expiry(app):
    write_cert(app, VALID_CERT)
    https = client(app).get("/api/health").json()["https"]
    assert https["status"] == "ok"
    assert https["expires_at"] == "2099-01-01T00:00:00Z"
    assert https["days_left"] > 30


def test_certificate_chain_uses_the_first_certificate(app):
    """Tailscale's cert.pem holds the leaf certificate first, then its chain."""
    write_cert(app, VALID_CERT + EXPIRED_CERT)
    https = client(app).get("/api/health").json()["https"]
    assert https["status"] == "ok"
    assert https["expires_at"] == "2099-01-01T00:00:00Z"


def test_certificate_expiring_within_30_days_is_warned(app, monkeypatch):
    write_cert(app, VALID_CERT)
    monkeypatch.setattr(app, "_utcnow",
                        lambda: datetime(2098, 12, 25, tzinfo=timezone.utc))
    https = client(app).get("/api/health").json()["https"]
    assert https["status"] == "expiring"
    assert https["days_left"] == 7


def test_expired_certificate_is_reported(app):
    write_cert(app, EXPIRED_CERT)
    https = client(app).get("/api/health").json()["https"]
    assert https["status"] == "expired"
    assert https["expires_at"] == "2000-01-01T00:00:00Z"
    assert https["days_left"] < 0


def test_missing_certificate_file_is_an_error(app):
    app.HTTPS_CERT_FILE = str(app.SETTINGS_FILE.parent / "missing.pem")
    https = client(app).get("/api/health").json()["https"]
    assert https["status"] == "error"
    assert https["error"] == "Certificate file not found."


def test_unreadable_certificate_is_an_error(app):
    write_cert(app, "not a certificate")
    https = client(app).get("/api/health").json()["https"]
    assert https["status"] == "error"
    assert "expiry" in https["error"]


def test_probe_uses_the_browser_host_and_port(app, monkeypatch):
    app.HTTPS_HEALTH_HOST = "caddy"
    app.HTTPS_HEALTH_PORT = 8443
    seen = {}

    def fake_probe(host, port, server_name):
        seen.update(host=host, port=port, server_name=server_name)
        return ssl.PEM_cert_to_DER_cert(VALID_CERT)

    monkeypatch.setattr(app, "_probe_https_certificate", fake_probe)
    response = client(app).get("/api/health", headers={"host": "door.example.com:8443"})

    assert response.status_code == 200
    assert seen == {"host": "caddy", "port": 8443, "server_name": "door.example.com"}
    assert response.json()["https"]["status"] == "ok"


def test_failed_probe_reports_https_off(app, monkeypatch):
    app.HTTPS_HEALTH_HOST = "caddy"

    def refuse(*args):
        raise OSError("no caddy")

    monkeypatch.setattr(app, "_probe_https_certificate", refuse)
    https = client(app).get("/api/health").json()["https"]
    assert https["status"] == "off"


def test_explicit_https_host_overrides_the_request_host(app, monkeypatch):
    app.RING_OFF_HTTPS_HOST = "my-host.example.com"
    app.HTTPS_HEALTH_HOST = "caddy"
    seen = {}

    def fake_probe(host, port, server_name):
        seen["server_name"] = server_name
        return ssl.PEM_cert_to_DER_cert(VALID_CERT)

    monkeypatch.setattr(app, "_probe_https_certificate", fake_probe)
    client(app).get("/api/health", headers={"host": "other.example.com"})
    assert seen["server_name"] == "my-host.example.com"


def test_tls_handshake_failure_is_not_reported_as_off(app, monkeypatch):
    app.HTTPS_HEALTH_HOST = "caddy"

    def bad_handshake(*args):
        raise ssl.SSLError("TLSV1_ALERT_INTERNAL_ERROR")

    monkeypatch.setattr(app, "_probe_https_certificate", bad_handshake)
    https = client(app).get("/api/health").json()["https"]
    assert https["status"] == "error"
    assert https["error"] == "Could not check the HTTPS certificate."


def test_probe_failure_and_unexpected_error_are_reported_differently(app, monkeypatch):
    app.HTTPS_HEALTH_HOST = "caddy"

    def broken(*args):
        raise ValueError("bad server name")

    monkeypatch.setattr(app, "_probe_https_certificate", broken)
    https = client(app).get("/api/health").json()["https"]
    assert https["status"] == "error"
