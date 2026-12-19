"""
Ring Off — Web App Backend
FastAPI server providing:
- Ring OAuth authentication (with 2FA)
- Real-time event WebSocket
- go2rtc HTTP + WebSocket proxy (camera streams)
- Home Assistant REST API proxy
- Settings persistence
- Snapshot preview (MQTT binary JPEG)
- Person detection (motion/attributes)
- Recordings browser API
- Auto-discovery of Ring cameras → go2rtc config
- Push notifications (ntfy.sh / Gotify / Pushover)
- App-level authentication (password + session cookie)
"""

import asyncio
import base64
import hashlib
import hmac
import json
import math
import os
import socket
import ssl
import time
import unicodedata
import re
import secrets
import threading
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote, urlsplit

import baseus_cloud
import baseus_control
import bcrypt
from cryptography import x509
import yaml
import docker
import httpx
import websockets as ws_lib
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
import paho.mqtt.client as mqtt
from ring_doorbell import Auth, Requires2FAError
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware

from aidot_lights import (
    LightManager, LightError, normalize_schedule, supported_countries, valid_ip,
)
from web_push import (
    PUSH_MAX_SUBSCRIPTIONS, PUSH_TTL_SECONDS, RING_OFF_VAPID_SUBJECT,
    SubscriptionLimitError, WebPushException, WebPushService, camera_live_url,
    camera_stream_for_device, normalize_subscription, webpush,
)

# ── Config ────────────────────────────────────────────────────────────────────

RING_MQTT_CONFIG  = Path(os.getenv("RING_MQTT_CONFIG",  "/ring-mqtt-data/config.json"))
# ring-mqtt keeps the Ring refresh token in its state file, not in config.json.
RING_MQTT_STATE   = Path(os.getenv("RING_MQTT_STATE",
                                   str(RING_MQTT_CONFIG.parent / "ring-state.json")))
SETTINGS_FILE     = Path(os.getenv("SETTINGS_FILE",     "/app/data/settings.json"))
GO2RTC_URL        = os.getenv("GO2RTC_URL",             "http://go2rtc:1984")
GO2RTC_WS         = os.getenv("GO2RTC_WS_URL",          "ws://go2rtc:1984")
GO2RTC_CONFIG     = Path(os.getenv("GO2RTC_CONFIG",     "/config/go2rtc.yaml"))
GO2RTC_CONTAINER  = os.getenv("GO2RTC_CONTAINER",       "ring-go2rtc")
MQTT_HOST         = os.getenv("MQTT_HOST",              "mosquitto")
MQTT_PORT         = int(os.getenv("MQTT_PORT",          "1883"))
RING_CONTAINER    = os.getenv("RING_CONTAINER",         "ring-mqtt")
RTSP_HOST         = os.getenv("RTSP_HOST",              "ring-mqtt")
RTSP_PORT         = os.getenv("RTSP_PORT",              "8554")
# ring-mqtt's own web UI. Unlike RTSP it is up before a Ring token exists, which
# is exactly the state the setup wizard runs in.
RING_MQTT_UI_PORT = os.getenv("RING_MQTT_UI_PORT",      "55123")
# How go2rtc reaches ring-mqtt's RTSP server. go2rtc always runs in Docker, so
# this stays a service name even when the backend itself runs on the host for
# development and needs RTSP_HOST=localhost for its own ffmpeg pulls.
GO2RTC_RTSP_HOST  = os.getenv("GO2RTC_RTSP_HOST",       "ring-mqtt")
# ring-mqtt's internal RTSP server runs without authentication unless
# livestream_user/livestream_pass are set in its own config.json. These env vars
# are only a fallback for hand-configured setups — see _rtsp_credentials().
RTSP_USER         = os.getenv("RTSP_USER",              "")
RTSP_PASS         = os.getenv("RTSP_PASS",              "")
VIDEO_PATH        = Path(os.getenv("VIDEO_PATH",        "/videos"))
# go2rtc's WebRTC media port as published on the Docker host (docker-compose.yml).
WEBRTC_PORT       = int(os.getenv("WEBRTC_PORT",        "8555"))
# Address browsers use to reach that port. Blank = the host the browser used to
# reach this app, which is the same machine in the standard compose setup. Set
# it when the app sits behind a reverse proxy on another host.
WEBRTC_CANDIDATE_HOST = os.getenv("WEBRTC_CANDIDATE_HOST", "").strip()
# Health card: read the HTTPS certificate expiry from a mounted PEM file or by
# probing Caddy on the Docker network. Compose sets HTTPS_HEALTH_HOST=caddy.
HTTPS_CERT_FILE = os.getenv("HTTPS_CERT_FILE", "").strip()
HTTPS_HEALTH_HOST = os.getenv("HTTPS_HEALTH_HOST", "").strip()
HTTPS_HEALTH_PORT = int(os.getenv("HTTPS_HEALTH_PORT", "8443"))
RING_OFF_HTTPS_HOST = os.getenv("RING_OFF_HTTPS_HOST", "").strip()
RING_OFF_HTTPS_PORT = int(os.getenv("RING_OFF_HTTPS_PORT", "8443"))
RING_OFF_PUBLIC_URL = os.getenv("RING_OFF_PUBLIC_URL", "").strip().rstrip("/")
HTTPS_EXPIRY_WARN_DAYS = 30
CERTIFICATE_ALERT_INTERVAL = 6 * 60 * 60
# Keep a camera awake for this many seconds after a motion or doorbell alert,
# so a tap on the live view does not wait for the wake-up. 0 disables it.
PREWAKE_DEFAULT_SECONDS = 30
PREWAKE_MAX_SECONDS = 300
# One hold can never run longer than this, even with repeated alerts.
PREWAKE_HARD_MAX_SECONDS = 120

def _app_version() -> str:
    """One version for the UI, the image and the Ring User-Agent.

    Written into the image from the frontend's package.json at build time; the
    env var is an escape hatch and "dev" covers running straight from a checkout.
    """
    if env := os.getenv("APP_VERSION"):
        return env.strip()
    here = Path(__file__).parent
    try:                                    # written into the image at build time
        return (here / "version.txt").read_text().strip() or "dev"
    except OSError:
        pass
    try:                                    # running from a checkout
        return json.loads((here / "frontend" / "package.json").read_text())["version"]
    except Exception:
        return "dev"


APP_VERSION       = _app_version()
USER_AGENT        = f"ring-off/{APP_VERSION}"

# ── In-memory state ───────────────────────────────────────────────────────────

events: list[dict]         = []
pending_auth: dict         = {}   # session_id → {auth, email, password}
ws_clients: set[WebSocket] = set()
device_states: dict        = {}   # device_id → device info
snapshots: dict[str, bytes]= {}   # device_id → latest JPEG bytes
_snapshot_times: dict[str, float] = {}   # device_id → arrival time
SNAPSHOT_FRESH_SECONDS = 2.0
SNAPSHOT_IMAGE_TTL = 15 * 60
SNAPSHOT_CLICK_TTL = 24 * 60 * 60
motion_attrs: dict         = {}   # device_id → latest motion/attributes payload
app_sessions: dict[str, float] = {}  # session token → expiry (unix seconds)
_login_attempts: dict[str, list[float]] = {}  # client ip → recent failure times
_loop: asyncio.AbstractEventLoop | None = None
_low_battery_notified: set[str] = set()  # device_ids already alerted for low battery
_device_availability: dict[str, str] = {}  # device_id → "online"/"offline"
_mqtt_connected: bool = False

# ── Persistence helpers ───────────────────────────────────────────────────────

SETTINGS_DEFAULTS: dict = {
    "ha_url":                    "",
    "ha_token":                  "",
    "record_motion":             True,
    "record_ding":               True,
    "record_duration":           60,
    "retention_days":            30,
    "notify_url":                "",
    "public_url":                "",
    "notify_on_motion":          True,
    "notify_on_ding":            True,
    "notify_on_low_battery":     True,
    "low_battery_threshold":     20,
    "prewake_seconds":           PREWAKE_DEFAULT_SECONDS,
    "notify_on_connection_lost": True,
    "app_password_hash":         "",
    "baseus_account":            "",
    "baseus_region":             "US",
    "baseus_terms_accepted":     "",
    "baseus_camera_names":       {},   # go2rtc stream name → friendly name
    "setup_complete":            False,
    "ha_entity_filter":          "",   # comma-separated match terms, blank = ring,doorbell
    "camera_names":              {},   # device_id → friendly name
    "disabled_cameras":          [],   # device_ids the user chose not to show
    # Linkind / AiDot lights
    "aidot_username":            "",
    "aidot_password":            "",
    "aidot_country":             "US",
    "light_schedules":           {},   # device_id → [schedule, ...]
    "light_triggers":            {},   # device_id → {"motion": bool, "ding": bool}
    "light_ips":                 {},   # device_id → manual local IP override
}


_settings_cache: dict | None = None
_settings_mtime: float | None = None
_settings_lock = threading.Lock()


def load_settings() -> dict:
    """Settings, cached until the file changes on disk.

    This is read on every HTTP request by the auth middleware and on every MQTT
    message, so the naive re-read was a synchronous file read and JSON parse per
    MJPEG frame request. The mtime check keeps an external edit of settings.json
    working.
    """
    global _settings_cache, _settings_mtime
    try:
        mtime = SETTINGS_FILE.stat().st_mtime
    except OSError:
        return dict(SETTINGS_DEFAULTS)

    with _settings_lock:
        if _settings_cache is None or mtime != _settings_mtime:
            try:
                stored = json.loads(SETTINGS_FILE.read_text())
            except Exception:
                return dict(SETTINGS_DEFAULTS)
            _settings_cache = {**SETTINGS_DEFAULTS, **stored}
            _settings_mtime = mtime
        # Copy: callers mutate what they get back before saving it again.
        return dict(_settings_cache)


def _atomic_write(path: Path, text: str) -> None:
    """Write via a temp file and rename, so readers never see a partial file.

    The recorder reads settings.json from another container on every event; a
    plain write_text() truncates first, and a read in that window silently fell
    back to defaults (recording re-enabled, retention reset).
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(text)
    os.replace(tmp, path)


def _sessions_path() -> Path:
    """Session store next to settings.json, or SESSIONS_FILE when set."""
    return Path(os.getenv("SESSIONS_FILE", str(SETTINGS_FILE.parent / "sessions.json")))


def save_settings(data: dict) -> None:
    global _settings_cache, _settings_mtime
    _atomic_write(SETTINGS_FILE, json.dumps(data, indent=2))
    # The file can hold the Baseus account password; keep it owner-only.
    try:
        os.chmod(SETTINGS_FILE, 0o600)
    except OSError:
        pass
    with _settings_lock:
        _settings_cache = dict(data)
        try:
            _settings_mtime = SETTINGS_FILE.stat().st_mtime
        except OSError:
            _settings_mtime = None


EVENTS_FILE    = Path(os.getenv("EVENTS_FILE", str(SETTINGS_FILE.parent / "events.json")))
SNAPSHOT_DIR   = Path(os.getenv("SNAPSHOT_DIR", str(SETTINGS_FILE.parent / "snapshots")))
CERTIFICATE_ALERT_FILE = Path(os.getenv(
    "CERTIFICATE_ALERT_FILE", str(SETTINGS_FILE.parent / "certificate-alert.json")))
NOTIFICATION_SECRET_FILE = Path(os.getenv(
    "NOTIFICATION_SECRET_FILE", str(SETTINGS_FILE.parent / "notification-secret")))
_certificate_alert_sent_for: str | None = None
_notification_secret_cache: bytes | None = None
MAX_EVENTS     = 200
_snapshot_lock = threading.Lock()


def load_events() -> None:
    """Restore the event feed from disk.

    Events lived only in memory, so every container update emptied the feed and
    made it look like nothing had ever happened.
    """
    try:
        stored = json.loads(EVENTS_FILE.read_text())
    except Exception:
        return
    if isinstance(stored, list):
        events.clear()
        events.extend(stored[:MAX_EVENTS])
        print(f"Restored {len(events)} events")


def save_events() -> None:
    try:
        _atomic_write(EVENTS_FILE, json.dumps(events[:MAX_EVENTS]))
    except Exception as e:
        print(f"Could not persist events: {e}")


def load_snapshots() -> None:
    """Restore the last JPEG per camera, so thumbnails survive a restart."""
    try:
        for image in SNAPSHOT_DIR.glob("*.jpg"):
            try:
                snapshots[image.stem] = image.read_bytes()
                _snapshot_times[image.stem] = image.stat().st_mtime
            except OSError:
                continue
    except Exception:
        pass
    if snapshots:
        print(f"Restored {len(snapshots)} snapshots")


def store_snapshot(device_id: str, payload: bytes) -> None:
    """Keep the latest JPEG and its arrival time for fresh alert images."""
    snapshots[device_id] = payload
    _snapshot_times[device_id] = time.time()


def save_snapshot(device_id: str, payload: bytes) -> None:
    with _snapshot_lock:
        try:
            SNAPSHOT_DIR.mkdir(parents=True, exist_ok=True)
            (SNAPSHOT_DIR / f"{device_id}.jpg").write_bytes(payload)
        except Exception as e:
            print(f"Could not persist snapshot for {device_id}: {e}")


def forget_device(device_id: str) -> None:
    """Drop every trace of a device the user has switched off."""
    cancel_prewake(device_id)
    device_states.pop(device_id, None)
    motion_attrs.pop(device_id, None)
    snapshots.pop(device_id, None)
    _snapshot_times.pop(device_id, None)
    _device_availability.pop(device_id, None)
    _low_battery_notified.discard(device_id)
    with _snapshot_lock:
        (SNAPSHOT_DIR / f"{device_id}.jpg").unlink(missing_ok=True)


def load_ring_config() -> dict:
    if RING_MQTT_CONFIG.exists():
        return json.loads(RING_MQTT_CONFIG.read_text())
    return {}


def load_ring_state() -> dict:
    if RING_MQTT_STATE.exists():
        try:
            return json.loads(RING_MQTT_STATE.read_text())
        except Exception:
            pass
    return {}


def ring_token_present() -> bool:
    """True once ring-mqtt has a refresh token it will actually use."""
    return bool(load_ring_state().get("ring_token")
                # Fallback for older ring-mqtt versions that read config.json.
                or load_ring_config().get("ring_token"))


def save_ring_token(refresh_token: str) -> None:
    """Persist the Ring refresh token where ring-mqtt actually reads it.

    ring-mqtt loads the token from ring-state.json (lib/state.js → lib/ring.js),
    not from config.json. Writing it to config.json leaves ring-mqtt
    unauthenticated while the dashboard believes setup succeeded — the login
    appears to work and no cameras ever appear.
    """
    state = load_ring_state()
    state["ring_token"] = refresh_token
    # ring-mqtt regenerates these if absent, but writing a complete file keeps
    # its own schema intact.
    state.setdefault("systemId", hashlib.sha256(secrets.token_bytes(32)).hexdigest())
    state.setdefault("devices", {})
    # In Docker this is a bind mount and always exists; outside it may not.
    RING_MQTT_STATE.parent.mkdir(parents=True, exist_ok=True)
    RING_MQTT_STATE.write_text(json.dumps(state))


def restart_ring_mqtt() -> None:
    """Nudge ring-mqtt to pick up a freshly written token.

    Optional: without the Docker socket this fails harmlessly, and
    config/ring-mqtt-init.sh restarts it from inside its container once the token
    appears, so this only makes that a few seconds faster.
    """
    try:
        client = docker.from_env()
        container = client.containers.get(RING_CONTAINER)
        container.restart()
        print("ring-mqtt restarted")
    except Exception as e:
        print(f"Could not restart ring-mqtt ({e}) — it will retry with the new "
              f"token within a few seconds (ring-mqtt-init.sh).")


def restart_go2rtc() -> None:
    try:
        client = docker.from_env()
        container = client.containers.get(GO2RTC_CONTAINER)
        container.restart()
        print("go2rtc restarted")
    except Exception as e:
        print(f"Could not restart go2rtc: {e}")

# ── Background task scheduling ────────────────────────────────────────────────

def _log_task_error(future) -> None:
    if future.cancelled():
        return
    try:
        future.result()
    except Exception as e:
        print(f"Background task failed: {e!r}")


def schedule(coro) -> None:
    """Run a coroutine on the main event loop from the MQTT thread.

    Failures are logged instead of vanishing into an unawaited future — an
    exception in here used to silently disable live event delivery entirely.
    """
    if _loop is None:
        coro.close()
        return
    asyncio.run_coroutine_threadsafe(coro, _loop).add_done_callback(_log_task_error)

# ── WebSocket broadcast ───────────────────────────────────────────────────────

async def broadcast(message: dict) -> None:
    dead: set[WebSocket] = set()
    for ws in ws_clients:
        try:
            await ws.send_json(message)
        except Exception:
            dead.add(ws)
    # difference_update, not `-=`: an augmented assignment would rebind
    # ws_clients as a function local and raise UnboundLocalError on the loop above.
    ws_clients.difference_update(dead)

# Linkind / AiDot lights. Created here so routes can reach it; started and
# stopped by the lifespan.
lights = LightManager(load_settings, broadcast)

# Browser web push. The service owns VAPID keys, subscriptions and delivery.
# The aliases below preserve existing call sites and test patch points.
push = WebPushService(
    lambda: SETTINGS_FILE,
    lambda path, text: _atomic_write(path, text),
    lambda: webpush,
    get_vapid_subject=lambda: RING_OFF_VAPID_SUBJECT,
    get_ttl_seconds=lambda: PUSH_TTL_SECONDS,
    get_max_subscriptions=lambda: PUSH_MAX_SUBSCRIPTIONS,
)
_push_lock = push.lock
_vapid_private_key_path = push.vapid_private_key_path
_vapid_public_key = push.public_key
load_push_subscriptions = push.load_subscriptions
_write_push_subscriptions = push.write_subscriptions
clear_push_subscriptions = push.clear_subscriptions
send_web_push = push.send_web_push

# ── Push notifications ────────────────────────────────────────────────────────

def _valid_public_url(value: str) -> str:
    value = (value or "").strip().rstrip("/")
    if (not value or "?" in value or "#" in value or "," in value or ";" in value
            or any(ch.isspace() for ch in value)):
        return ""
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        return ""
    if (parsed.scheme not in ("http", "https") or not parsed.hostname
            or parsed.netloc.endswith(":")
            or (port is not None and not 1 <= port <= 65535)
            or parsed.username or parsed.password
            or parsed.query or parsed.fragment):
        return ""
    return value


def _public_base_url() -> str:
    """Public dashboard address for notification images and tap links."""
    configured = _valid_public_url(load_settings().get("public_url") or "")
    if configured:
        return configured
    if RING_OFF_PUBLIC_URL:
        env_url = _valid_public_url(RING_OFF_PUBLIC_URL)
        if env_url:
            return env_url
    if RING_OFF_HTTPS_HOST:
        return f"https://{RING_OFF_HTTPS_HOST}:{RING_OFF_HTTPS_PORT}"
    return ""


def _notification_secret() -> bytes:
    """Stable key for short-lived snapshot links."""
    global _notification_secret_cache
    if _notification_secret_cache:
        return _notification_secret_cache
    try:
        stored = NOTIFICATION_SECRET_FILE.read_text().strip()
        if stored:
            _notification_secret_cache = bytes.fromhex(stored)
            return _notification_secret_cache
    except (OSError, ValueError):
        pass
    secret = secrets.token_bytes(32)
    try:
        _atomic_write(NOTIFICATION_SECRET_FILE, secret.hex())
        try:
            os.chmod(NOTIFICATION_SECRET_FILE, 0o600)
        except OSError:
            pass
    except OSError as err:
        print(f"Could not save notification secret: {err}")
    _notification_secret_cache = secret
    return secret


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _snapshot_token(device_id: str, ttl: int = SNAPSHOT_IMAGE_TTL) -> str:
    payload = json.dumps(
        {"device_id": device_id, "exp": int(time.time()) + ttl},
        separators=(",", ":"),
    ).encode()
    body = _b64url_encode(payload)
    signature = hmac.new(_notification_secret(), body.encode(), hashlib.sha256).digest()
    return f"{body}.{_b64url_encode(signature)}"


def _verify_snapshot_token(token: str) -> str | None:
    try:
        body, signature = token.split(".", 1)
        expected = hmac.new(
            _notification_secret(), body.encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(_b64url_encode(expected), signature):
            return None
        payload = json.loads(_b64url_decode(body))
        if int(payload.get("exp", 0)) < time.time():
            return None
        device_id = str(payload.get("device_id") or "")
        return device_id or None
    except Exception:
        return None


def _notification_snapshot_url(device_id: str, base: str | None = None,
                               ttl: int = SNAPSHOT_IMAGE_TTL) -> str | None:
    base = _public_base_url() if base is None else base
    if not base or device_id not in snapshots:
        return None
    token = _snapshot_token(device_id, ttl)
    return (f"{base}/api/notification/snapshot/{quote(device_id, safe='')}"
            f"?token={quote(token, safe='')}")


def _notification_click_url() -> str | None:
    base = _public_base_url()
    return f"{base}/" if base else None


def _is_gotify(url: str) -> bool:
    return "/message" in url


def _header_text(value: str) -> str:
    """HTTP headers are ASCII; ntfy decodes RFC 2047 for non-English text."""
    try:
        value.encode("ascii")
        return value
    except UnicodeEncodeError:
        encoded = base64.b64encode(value.encode()).decode()
        return f"=?UTF-8?B?{encoded}?="


def _ntfy_headers(title: str, body: str | None = None,
                  click_url: str | None = None,
                  action_url: str | None = None) -> dict[str, str]:
    headers = {"Title": _header_text(title)}
    if body is not None:
        headers["Message"] = _header_text(body)
    if click_url:
        headers["Click"] = click_url
    if action_url:
        headers["Actions"] = f"view, Open dashboard, {action_url}, clear=true"
    return headers


def _redact_notification_url(text: str, url: str) -> str:
    for value in (url, url.rstrip("/")):
        if value:
            text = text.replace(value, "<notification URL>")
    return re.sub(
        r"([?&](?:token|auth|apikey|key)=)[^&\s\"']+",
        r"\1<redacted>", text, flags=re.I,
    )


async def post_notification(url: str, title: str, body: str,
                            image_url: str | None = None,
                            image_bytes: bytes | None = None,
                            click_url: str | None = None,
                            action_url: str | None = None) -> tuple[bool, str]:
    """Deliver one notification, reporting what actually happened.

    Gotify is detected by its /message path; anything else is treated as ntfy.
    ntfy gets the JPEG bytes directly, so a private dashboard URL is not needed.
    Gotify uses the signed image URL. Returns (ok, detail) so callers can surface
    a real HTTP status instead of failing silently into the log.
    """
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            if _is_gotify(url):
                payload: dict = {"title": title, "message": body, "priority": 5}
                notification: dict = {}
                if click_url:
                    notification["click"] = {"url": click_url}
                if image_url:
                    notification["bigImageUrl"] = image_url
                if notification:
                    payload["extras"] = {"client::notification": notification}
                resp = await client.post(url, json=payload)
            elif image_bytes:
                headers = _ntfy_headers(title, body, click_url, action_url)
                headers["Filename"] = "snapshot.jpg"
                headers["Content-Type"] = "image/jpeg"
                resp = await client.put(url, headers=headers, content=image_bytes)
                if resp.status_code >= 300:
                    # A server may reject the upload size or type. Log why, then
                    # send the text alert anyway, so the event is not lost.
                    reason = _redact_notification_url(
                        resp.text.strip().replace("\n", " "), url)[:200]
                    suffix = f" ({reason})" if reason else ""
                    print(f"ntfy image upload failed: HTTP {resp.status_code}{suffix}; "
                          "sending text only")
                    fallback = _ntfy_headers(title, click_url=click_url,
                                             action_url=action_url)
                    resp = await client.post(url, headers=fallback, content=body.encode())
            else:
                headers = _ntfy_headers(title, click_url=click_url,
                                        action_url=action_url)
                resp = await client.post(url, headers=headers, content=body.encode())
    except Exception as e:
        if "//" in url:
            host = urlsplit(url).netloc.rsplit("@", 1)[-1]
        else:
            host = url.split("/", 1)[0].split("?", 1)[0]
        message = _redact_notification_url(str(e), url)
        return False, f"Could not reach {host}: {message}"

    if resp.status_code < 300:
        return True, f"HTTP {resp.status_code}"
    detail = _redact_notification_url(resp.text, url)[:200]
    return False, f"HTTP {resp.status_code} — {detail}"


def _event_timestamp(event: dict) -> float:
    raw = event.get("timestamp")
    if raw:
        try:
            parsed = datetime.fromisoformat(raw)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            return parsed.timestamp()
        except (TypeError, ValueError):
            pass
    return time.time()


async def send_notification(event: dict) -> None:
    """Send push notifications for motion/ding events via ntfy/Gotify and browser push."""
    settings = load_settings()
    notify_url = settings.get("notify_url", "").strip()
    has_web_push = bool(load_push_subscriptions())
    if not notify_url and not has_web_push:
        return
    kind = event.get("kind", "")
    if kind == "motion" and not settings.get("notify_on_motion", True):
        return
    if kind == "ding" and not settings.get("notify_on_ding", True):
        return

    device_id = event.get("device_id", "unknown")
    person = event.get("person_detected", False)
    camera_name = (settings.get("camera_names") or {}).get(device_id) or device_id

    if kind == "motion":
        title = "Person Detected" if person else "Motion Detected"
        body = f"{'Person' if person else 'Motion'} detected at {camera_name}"
    else:
        title = "Doorbell"
        body = f"Doorbell rang at {camera_name}"

    # Start browser push before waiting for a snapshot: tapping it opens the
    # camera's live view, and it does not need the snapshot image itself.
    push_task = None
    if has_web_push:
        camera_ref = (camera_stream_for_device(device_id, go2rtc_streams())
                      or device_id)
        push_task = asyncio.create_task(send_web_push(
            title, body, url=camera_live_url(camera_ref), kind=kind))

    if notify_url:
        # The snapshot usually arrives just before the event. Wait briefly for one
        # that is new enough, so an old saved image is not sent for a new event.
        # ntfy gets the bytes directly; Gotify needs the public image URL.
        event_time = _event_timestamp(event)
        base_url = _public_base_url()
        gotify = _is_gotify(notify_url)

        def fresh_snapshot() -> bool:
            return (device_id in snapshots
                    and _snapshot_times.get(device_id, 0) >= event_time - SNAPSHOT_FRESH_SECONDS)

        if not gotify or base_url:
            for _ in range(10):
                if fresh_snapshot():
                    break
                await asyncio.sleep(0.2)
        snapshot = snapshots.get(device_id) if fresh_snapshot() else None
        image_url = (_notification_snapshot_url(device_id, base_url)
                     if gotify and snapshot else None)
        click_url = (_notification_snapshot_url(device_id, base_url, SNAPSHOT_CLICK_TTL)
                     if snapshot and base_url else None)
        dashboard_url = f"{base_url}/" if base_url else None
        ok, detail = await post_notification(
            notify_url, title, body,
            image_url=image_url,
            image_bytes=snapshot if not gotify else None,
            click_url=click_url or dashboard_url,
            action_url=dashboard_url if click_url else None,
        )
        if not ok:
            print(f"Notification failed: {detail}")

    if push_task is not None:
        await push_task


async def send_device_alert(title: str, body: str) -> None:
    """Send a push notification for device-health events (low battery, connection lost)."""
    settings = load_settings()
    notify_url = settings.get("notify_url", "").strip()
    has_web_push = bool(load_push_subscriptions())
    if not notify_url and not has_web_push:
        return

    async def send_external() -> None:
        ok, detail = await post_notification(
            notify_url, title, body, click_url=_notification_click_url())
        if not ok:
            print(f"Device alert failed: {detail}")

    tasks = []
    if notify_url:
        tasks.append(send_external())
    if has_web_push:
        tasks.append(send_web_push(title, body, url="/", kind="device"))
    await asyncio.gather(*tasks)

# ── RTSP credentials / URLs ───────────────────────────────────────────────────

def _rtsp_credentials() -> tuple[str, str]:
    """Credentials for ring-mqtt's internal RTSP server.

    ring-mqtt owns these: it stores them as livestream_user/livestream_pass in
    its own config.json, and runs the RTSP server without authentication when
    they are unset. RTSP_USER/RTSP_PASS remain only as a fallback for setups
    that configure ring-mqtt by hand. They are NOT the Ring account login.
    """
    cfg = load_ring_config()
    user   = cfg.get("livestream_user") or RTSP_USER
    passwd = cfg.get("livestream_pass") or RTSP_PASS
    return user, passwd


def rtsp_url(device_id: str, host: str | None = None) -> str:
    """Build the RTSP URL for a device, percent-encoding the credentials.

    `host` defaults to RTSP_HOST (how this process reaches ring-mqtt). Pass
    GO2RTC_RTSP_HOST for URLs written into go2rtc.yaml, which are resolved
    inside the go2rtc container rather than here.

    Encoding matters: an unescaped '@' (as in an email address) or ':' in the
    userinfo produces a URL that ffmpeg and go2rtc cannot parse at all.
    """
    user, passwd = _rtsp_credentials()
    userinfo = f"{quote(user, safe='')}:{quote(passwd, safe='')}@" if user or passwd else ""
    return f"rtsp://{userinfo}{host or RTSP_HOST}:{RTSP_PORT}/{device_id}_live"

# ── go2rtc config ─────────────────────────────────────────────────────────────

# No `rtsp:` override here on purpose. Setting it to :8555 (as earlier versions
# did) collides with go2rtc's default WebRTC port, so the WebRTC TCP listener
# never binds and browsers are left with only an unreachable container-IP UDP
# candidate — a permanently black player. go2rtc's own defaults are correct.
GO2RTC_DEFAULT_CONFIG = """api:
  listen: ':1984'

webrtc:
  listen: ':8555'

# Cameras are added here automatically as they are discovered via MQTT.
streams:
"""

# Matches a stream entry so the source URL can be rewritten in place, keeping
# the rest of the file (comments, formatting) untouched. Scoped to the hosts we
# generate ourselves, so hand-added streams pointing elsewhere are left alone —
# and so an entry written with the wrong one of the two gets corrected.
def _stream_line_pattern() -> re.Pattern:
    """Built on demand so it always reflects the current host settings."""
    hosts = "|".join(re.escape(h) for h in sorted({GO2RTC_RTSP_HOST, RTSP_HOST}))
    return re.compile(
        r"^(\s+[^\s#:]+:\s*)"                                # 1: "  name: "
        r"(rtsp://(?:[^/@\s]*@)?(?:" + hosts + r")"
        + re.escape(f":{RTSP_PORT}") + r"/"
        r"([^/\s]+)_live)\s*$"                               # 2: url, 3: device_id
    )


def ensure_go2rtc_config() -> None:
    """Create go2rtc.yaml if it is missing so go2rtc has something to read."""
    try:
        if not GO2RTC_CONFIG.exists():
            GO2RTC_CONFIG.parent.mkdir(parents=True, exist_ok=True)
            GO2RTC_CONFIG.write_text(GO2RTC_DEFAULT_CONFIG)
            print(f"Created {GO2RTC_CONFIG}")
    except Exception as e:
        print(f"Could not create {GO2RTC_CONFIG}: {e}")


def go2rtc_streams() -> dict[str, str]:
    """stream name → device_id, parsed from go2rtc.yaml."""
    found: dict[str, str] = {}
    try:
        cfg = yaml.safe_load(GO2RTC_CONFIG.read_text()) or {}
        for name, url in (cfg.get("streams") or {}).items():
            if isinstance(url, str):
                m = re.search(r"/([^/]+)_live", url)
                if m:
                    found[name] = m.group(1)
    except Exception:
        pass
    return found


def _stream_slug(name: str, device_id: str, taken: set[str]) -> str:
    """A go2rtc stream name derived from a friendly name.

    Only ASCII letters, digits and underscores survive, so 'Vordertür' becomes
    'vordertur'. The friendly name itself is kept separately in settings, which
    is what the dashboard displays.
    """
    ascii_name = (unicodedata.normalize("NFKD", name)
                  .encode("ascii", "ignore").decode())
    slug = re.sub(r"[^a-z0-9]+", "_", ascii_name.lower()).strip("_")
    if not slug:
        slug = f"camera_{device_id[-6:]}"
    base, suffix = slug, 2
    while slug in taken:
        slug = f"{base}_{suffix}"
        suffix += 1
    taken.add(slug)
    return slug


def _go2rtc_delete_stream(name: str) -> bool:
    try:
        with httpx.Client(timeout=5) as client:
            resp = client.delete(f"{GO2RTC_URL}/api/streams", params={"src": name})
            return resp.status_code < 300
    except Exception as e:
        print(f"go2rtc API unreachable while removing '{name}': {e}")
    return False


def _go2rtc_put_stream(name: str, src: str) -> bool:
    """Register or update a stream in the running go2rtc via its REST API.

    Avoids a container restart, which would drop every active viewer.
    """
    try:
        with httpx.Client(timeout=5) as client:
            for method in ("PUT", "POST"):
                resp = client.request(
                    method, f"{GO2RTC_URL}/api/streams",
                    params={"name": name, "src": src},
                )
                if resp.status_code < 300:
                    return True
    except Exception as e:
        print(f"go2rtc API unreachable for stream '{name}': {e}")
    return False


def sync_go2rtc_credentials() -> None:
    """Rewrite stream URLs in go2rtc.yaml that are out of date.

    ring-mqtt only writes its livestream credentials once it has connected;
    older configs contain ${RTSP_USER}/${RTSP_PASS} placeholders that go2rtc no
    longer receives; and an entry may name the wrong host if it was written by a
    backend running outside Docker. All three are repaired here.
    """
    if not GO2RTC_CONFIG.exists():
        return
    try:
        lines = GO2RTC_CONFIG.read_text().splitlines(keepends=True)
        changed: dict[str, str] = {}
        pattern = _stream_line_pattern()
        for i, line in enumerate(lines):
            m = pattern.match(line.rstrip("\n"))
            if not m:
                continue
            prefix, current, device_id = m.groups()
            wanted = rtsp_url(device_id, GO2RTC_RTSP_HOST)
            if current != wanted:
                lines[i] = f"{prefix}{wanted}\n"
                changed[prefix.strip().rstrip(":")] = wanted
        if not changed:
            return
        GO2RTC_CONFIG.write_text("".join(lines))
        print(f"Updated RTSP credentials for {len(changed)} stream(s)")
        for name, url in changed.items():
            _go2rtc_put_stream(name, url)
    except Exception as e:
        print(f"Credential sync error: {e}")

def apply_camera_selection(selections: list) -> dict:
    """Write the user's camera choices to go2rtc.yaml and the running go2rtc.

    Only entries for the given devices are touched — comments and hand-written
    streams pointing at other hardware are preserved.
    """
    ensure_go2rtc_config()
    settings = load_settings()
    names: dict[str, str] = dict(settings.get("camera_names") or {})
    disabled: set[str] = set(settings.get("disabled_cameras") or [])

    lines = GO2RTC_CONFIG.read_text().splitlines(keepends=True)
    pattern = _stream_line_pattern()
    existing: dict[str, int] = {}
    for i, line in enumerate(lines):
        m = pattern.match(line.rstrip("\n"))
        if m:
            existing[m.group(3)] = i

    chosen_ids = {s.device_id for s in selections}
    taken = {n for n, d in go2rtc_streams().items() if d not in chosen_ids}

    drop: set[int] = set()
    appended: list[str] = []
    registered: list[tuple[str, str]] = []
    removed: list[str] = []

    for sel in selections:
        index = existing.get(sel.device_id)

        if not sel.enabled:
            disabled.add(sel.device_id)
            names.pop(sel.device_id, None)
            forget_device(sel.device_id)
            if index is not None:
                drop.add(index)
                match = pattern.match(lines[index].rstrip("\n"))
                if match:
                    removed.append(match.group(1).strip().rstrip(":"))
            continue

        disabled.discard(sel.device_id)
        friendly = sel.name.strip() or f"Camera {sel.device_id[-6:].upper()}"
        names[sel.device_id] = friendly

        slug = _stream_slug(friendly, sel.device_id, taken)
        src = rtsp_url(sel.device_id, GO2RTC_RTSP_HOST)
        entry = f"  {slug}: {src}\n"
        registered.append((slug, src))

        if index is not None:
            previous = pattern.match(lines[index].rstrip("\n"))
            if previous:
                old_name = previous.group(1).strip().rstrip(":")
                if old_name != slug:
                    removed.append(old_name)
            lines[index] = entry
        else:
            appended.append(entry)

    # Rebuild in one pass so removals cannot shift the indices of replacements.
    out = [line for i, line in enumerate(lines) if i not in drop]
    if appended:
        anchor = next((i for i, l in enumerate(out) if l.strip() == "streams:"), None)
        if anchor is None:
            out.append("streams:\n")
            anchor = len(out) - 1
        out[anchor + 1:anchor + 1] = appended

    GO2RTC_CONFIG.write_text("".join(out))

    settings["camera_names"] = names
    settings["disabled_cameras"] = sorted(disabled)
    save_settings(settings)

    _discovered_devices.update(s.device_id for s in selections if s.enabled)
    for name in removed:
        _go2rtc_delete_stream(name)
    for slug, src in registered:
        _go2rtc_put_stream(slug, src)

    return {"enabled": len(registered), "disabled": len(disabled)}

# ── Auto-discovery ────────────────────────────────────────────────────────────

_discovered_devices: set[str] = set()
_discovery_lock = threading.Lock()


def _check_auto_discovery(device_id: str) -> None:
    """Add a stream entry for device_id to go2rtc.yaml if it has none yet."""
    if device_id in _discovered_devices:
        return
    # A camera the user switched off must not reappear on the next MQTT message.
    if device_id in set(load_settings().get("disabled_cameras") or []):
        return

    with _discovery_lock:
        if device_id in _discovered_devices:
            return

        ensure_go2rtc_config()
        try:
            content = GO2RTC_CONFIG.read_text()

            # Already configured?
            if device_id in content:
                _discovered_devices.add(device_id)
                return

            # Build a safe stream name from last 6 chars of device_id
            stream_name = f"camera_{device_id[-6:]}"
            src = rtsp_url(device_id, GO2RTC_RTSP_HOST)

            # Insert after the 'streams:' key
            lines = content.splitlines(keepends=True)
            idx = next((i for i, l in enumerate(lines) if l.strip() == "streams:"), None)
            if idx is None:
                return
            lines.insert(idx + 1, f"  {stream_name}: {src}\n")
            GO2RTC_CONFIG.write_text("".join(lines))
            _discovered_devices.add(device_id)
            print(f"Auto-discovered device {device_id} → stream '{stream_name}'")

            # Register live so the new camera is streamable immediately. Only
            # fall back to a restart (which interrupts active viewers) if the
            # API call fails.
            if not _go2rtc_put_stream(stream_name, src):
                threading.Thread(target=restart_go2rtc, daemon=True).start()

        except Exception as e:
            print(f"Auto-discovery error for {device_id}: {e}")

# ── MQTT ──────────────────────────────────────────────────────────────────────

def setup_mqtt() -> mqtt.Client:
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)

    def on_connect(client, userdata, flags, reason_code, properties):
        global _mqtt_connected
        _mqtt_connected = True
        print(f"MQTT connected (rc={reason_code})")
        client.subscribe("ring/#")

    def on_disconnect(client, userdata, flags, reason_code, properties):
        global _mqtt_connected
        _mqtt_connected = False

    def on_message(client, userdata, msg):
        global _loop
        topic  = msg.topic
        parts  = topic.split("/")

        # ── Snapshot: binary JPEG (do NOT decode to string) ───────────────────
        # ring/<loc>/camera/<device_id>/snapshot/image
        if (len(parts) == 6 and parts[2] == "camera"
                and parts[4] == "snapshot" and parts[5] == "image"):
            device_id = parts[3]
            store_snapshot(device_id, msg.payload)
            save_snapshot(device_id, msg.payload)
            return

        # ── Text-based topics ─────────────────────────────────────────────────
        try:
            payload = msg.payload.decode("utf-8", errors="replace")

            # motion/attributes: {"personDetected": true/false, ...}
            # ring/<loc>/camera/<device_id>/motion/attributes
            if (len(parts) == 6 and parts[2] == "camera"
                    and parts[4] == "motion" and parts[5] == "attributes"):
                try:
                    motion_attrs[parts[3]] = json.loads(payload)
                except Exception:
                    pass
                return

            # motion / ding events  (ring/<loc>/camera/<id>/motion|ding/state ON)
            if (len(parts) == 6 and parts[2] == "camera"
                    and parts[5] == "state" and payload == "ON"):
                kind = parts[4]
                if kind in ("motion", "ding"):
                    device_id = parts[3]
                    person = (
                        motion_attrs.get(device_id, {}).get("personDetected", False)
                        if kind == "motion" else False
                    )
                    event: dict = {
                        "id":             str(uuid.uuid4()),
                        "device_id":      device_id,
                        "location_id":    parts[1],
                        "kind":           kind,
                        "timestamp":      datetime.now(timezone.utc).isoformat(),
                        "person_detected": person,
                    }
                    events.insert(0, event)
                    del events[MAX_EVENTS:]
                    save_events()
                    # Auto-discover new cameras before pre-wake looks for the stream.
                    _check_auto_discovery(device_id)
                    schedule(broadcast({"type": "event", "data": event}))
                    schedule(send_notification(event))
                    schedule(lights.on_ring_event(kind))
                    schedule(prewake_camera(device_id))

            # info/state: battery, WiFi, firmware
            # ring/<loc>/<camera|chime>/<device_id>/info/state
            if (len(parts) == 6 and parts[4] == "info" and parts[5] == "state"):
                device_type = parts[2]
                device_id   = parts[3]
                location_id = parts[1]

                # Cameras publish info/state on every ring-mqtt startup — use it
                # for auto-discovery so cameras appear without waiting for a motion event.
                if device_type == "camera":
                    _check_auto_discovery(device_id)

                try:
                    data = json.loads(payload)
                    state = device_states.setdefault(device_id, {
                        "id": device_id, "type": device_type, "location_id": location_id,
                    })
                    state.update({
                        "battery_level": data.get("batteryLevel"),
                        "firmware":      data.get("firmwareStatus"),
                        "last_update":   data.get("lastUpdate"),
                        "wifi_network":  data.get("wirelessNetwork"),
                        "wifi_signal":   data.get("wirelessSignal"),
                    })
                    schedule(broadcast({"type": "device_state",
                                        "device_id": device_id, "data": state}))

                    # Low battery alert
                    battery = data.get("batteryLevel")
                    if battery is not None:
                        cfg = load_settings()
                        threshold = cfg.get("low_battery_threshold", 20)
                        if cfg.get("notify_on_low_battery", True) and battery <= threshold:
                            if device_id not in _low_battery_notified:
                                _low_battery_notified.add(device_id)
                                schedule(send_device_alert(
                                    "Low Battery",
                                    f"Battery at {battery}% on {device_id}",
                                ))
                        elif battery > threshold:
                            _low_battery_notified.discard(device_id)
                except Exception:
                    pass

            # availability: connection lost/restored
            # ring/<loc>/<camera|chime>/<device_id>/status  — five segments, and
            # the segment is "status". ring-mqtt builds it as
            # `${deviceTopic}/status` (devices/base-ring-device.js); matching
            # "availability" over six segments never fired at all.
            if (len(parts) == 5 and parts[4] == "status"):
                device_id   = parts[3]
                status      = payload.strip().lower()
                prev        = _device_availability.get(device_id)
                _device_availability[device_id] = status
                if status == "offline" and prev != "offline":
                    cfg = load_settings()
                    if cfg.get("notify_on_connection_lost", True):
                        schedule(send_device_alert(
                            "Device Offline",
                            f"Connection lost to device {device_id}",
                        ))

            # Auto-discover cameras from info topics too
            if (len(parts) == 6 and parts[4] == "info" and parts[2] == "camera"):
                _check_auto_discovery(parts[3])

        except Exception as e:
            print(f"MQTT message error: {e}")

    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.on_message = on_message
    # connect_async + loop_start: the network thread keeps retrying until the
    # broker answers. A blocking connect() that failed once (broker still
    # starting, DNS not ready) skipped loop_start(), so the webapp never
    # received a single MQTT message until it was restarted.
    client.reconnect_delay_set(min_delay=1, max_delay=30)
    try:
        client.connect_async(MQTT_HOST, MQTT_PORT, 60)
    except Exception as e:
        print(f"MQTT connect failed: {e}")
    client.loop_start()
    return client

# ── Auth middleware ───────────────────────────────────────────────────────────

_UNPROTECTED_PATHS = {"/api/app/status", "/api/app/login", "/api/status",
                      "/api/setup/state"}
_UNPROTECTED_PREFIXES = ("/api/notification/snapshot/",)
_PROTECTED_PREFIXES = ("/api/", "/ws/", "/stream/", "/recordings/", "/proxy/")


def request_is_authorized(cookies) -> bool:
    """Shared by the HTTP middleware and the WebSocket endpoints.

    BaseHTTPMiddleware only ever sees `http` scopes — WebSocket handshakes go
    straight past it — so the WebSocket routes have to check for themselves.
    """
    if not load_settings().get("app_password_hash"):
        return True
    return session_is_valid(cookies.get("ring_session", ""))


class AuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        if (path in _UNPROTECTED_PATHS or path.startswith(_UNPROTECTED_PREFIXES)
                or request_is_authorized(request.cookies)):
            return await call_next(request)

        # Block protected API / streaming paths
        if any(path.startswith(p) for p in _PROTECTED_PREFIXES):
            return JSONResponse({"detail": "Not authenticated"}, status_code=401)

        # Static files pass through (React app renders the login screen)
        return await call_next(request)

# ── App lifespan ──────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    global _loop
    _loop = asyncio.get_running_loop()
    ensure_go2rtc_config()
    sync_go2rtc_credentials()
    asyncio.create_task(asyncio.to_thread(sync_baseus_streams))
    baseus_control.BASEUS_ENV_FILE = BASEUS_ENV_FILE
    baseus_control.manager.env_file = BASEUS_ENV_FILE
    baseus_control.manager.start()
    adopt_existing_install()
    load_events()
    load_snapshots()
    load_sessions()
    app.state.mqtt = setup_mqtt()
    await lights.start()
    certificate_task = asyncio.create_task(certificate_alert_loop())
    yield
    certificate_task.cancel()
    await asyncio.gather(certificate_task, return_exceptions=True)
    prewake_tasks = [entry.task for entry in _prewake_holds.values() if entry.task]
    for entry in list(_prewake_holds.values()):
        cancel_prewake(entry.device_id)
    if prewake_tasks:
        await asyncio.gather(*prewake_tasks, return_exceptions=True)
    await lights.stop()
    await asyncio.to_thread(baseus_control.manager.stop)
    app.state.mqtt.loop_stop()


class FrontendGZipMiddleware:
    """Gzip only the built frontend (HTML, JS, CSS).

    The JS bundle is about 888 KB, so compressing it cuts the first load on a
    phone to about a quarter. Streaming responses such as MJPEG snapshots must
    stay raw: gzip on a multipart image stream wastes CPU on already-compressed
    JPEG frames and can break the picture in the browser.
    """

    def __init__(self, app):
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=500)

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "")
        if (scope["type"] == "http"
                and (path == "/" or path.startswith("/assets/"))):
            await self.gzip(scope, receive, send)
        else:
            await self.app(scope, receive, send)


app = FastAPI(lifespan=lifespan)
app.add_middleware(AuthMiddleware)
app.add_middleware(FrontendGZipMiddleware)

# ── Pydantic models ───────────────────────────────────────────────────────────

class RingLoginRequest(BaseModel):
    email: str
    password: str

class RingVerifyRequest(BaseModel):
    session_id: str
    code: str

class SettingsRequest(BaseModel):
    ha_url: str = ""
    ha_token: str | None = None
    record_motion: bool = True
    record_ding: bool = True
    record_duration: int = 60
    retention_days: int = 30
    notify_url: str = ""
    public_url: str | None = None
    notify_on_motion: bool = True
    notify_on_ding: bool = True
    notify_on_low_battery: bool = True
    low_battery_threshold: int = 20
    notify_on_connection_lost: bool = True
    prewake_seconds: int | None = None
    ha_entity_filter: str = ""
    aidot_username: str | None = None
    aidot_password: str | None = None
    aidot_country: str | None = None

class LightCommandRequest(BaseModel):
    power: bool | None = None
    brightness: int | None = None       # 1-100 %
    cct: int | None = None              # Kelvin
    rgbw: list[int] | None = None       # [r, g, b, w], 0-255 each
    effect: str | None = None

class LightAction(BaseModel):
    on: bool = True
    brightness: int | None = None
    cct: int | None = None
    rgbw: list[int] | None = None
    effect: str | None = None

class LightSchedule(BaseModel):
    id: str | None = None
    enabled: bool = True
    time: str
    days: list[int] = [0, 1, 2, 3, 4, 5, 6]
    action: LightAction

class LightConfigRequest(BaseModel):
    ip: str | None = None
    schedules: list[LightSchedule] | None = None
    motion: bool | None = None
    ding: bool | None = None

class TestNotificationRequest(BaseModel):
    notify_url: str = ""


class PushSubscriptionKeys(BaseModel):
    p256dh: str
    auth: str


class PushSubscriptionRequest(BaseModel):
    endpoint: str
    expirationTime: float | None = None
    keys: PushSubscriptionKeys


class PushUnsubscribeRequest(BaseModel):
    endpoint: str

class CameraSelection(BaseModel):
    device_id: str
    name: str = ""
    enabled: bool = True

class CameraSelectionRequest(BaseModel):
    cameras: list[CameraSelection]

class AppLoginRequest(BaseModel):
    password: str

class SetPasswordRequest(BaseModel):
    password: str
    current_password: str = ""


class BaseusLoginRequest(BaseModel):
    account: str
    password: str
    region: str = "US"
    accept_terms: bool = False

# ── Session and login-attempt bookkeeping ─────────────────────────────────────

SESSION_TTL      = 86400 * 30   # matches the cookie lifetime
LOGIN_WINDOW     = 300          # seconds a failed attempt is remembered
LOGIN_MAX_TRIES  = 10           # failures per window before locking out
PENDING_AUTH_TTL = 300          # a 2FA session holds the password in memory


def _session_key(token: str) -> str:
    """Store only a hash, so the file cannot be used as a login token."""
    return hashlib.sha256(token.encode()).hexdigest()


def _prune_sessions() -> bool:
    now = time.time()
    expired = [key for key, expiry in app_sessions.items() if expiry <= now]
    for key in expired:
        del app_sessions[key]
    return bool(expired)


def load_sessions() -> None:
    """Restore sessions after a restart, so open tabs stay signed in."""
    try:
        stored = json.loads(_sessions_path().read_text())
    except Exception:
        return
    if not isinstance(stored, dict):
        return
    now = time.time()
    app_sessions.clear()
    for key, expiry in stored.items():
        if isinstance(key, str) and isinstance(expiry, (int, float)) and expiry > now:
            app_sessions[key] = float(expiry)
    if app_sessions:
        print(f"Restored {len(app_sessions)} sessions")


def save_sessions() -> None:
    try:
        path = _sessions_path()
        _atomic_write(path, json.dumps(app_sessions))
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    except Exception as e:
        print(f"Could not persist sessions: {e}")


def session_is_valid(token: str) -> bool:
    if not token:
        return False
    if _prune_sessions():
        save_sessions()
    return _session_key(token) in app_sessions


def _login_blocked(client: str) -> bool:
    """True once a client has burned through its failures for this window."""
    now = time.time()
    recent = [t for t in _login_attempts.get(client, []) if now - t < LOGIN_WINDOW]
    if recent:
        _login_attempts[client] = recent
    else:
        _login_attempts.pop(client, None)
    return len(recent) >= LOGIN_MAX_TRIES


def _record_login_failure(client: str) -> None:
    _login_attempts.setdefault(client, []).append(time.time())


def prune_pending_auth() -> None:
    """Drop abandoned 2FA sessions — they hold the Ring password in memory."""
    now = time.time()
    for sid, session in list(pending_auth.items()):
        if now - session.get("created", 0) > PENDING_AUTH_TTL:
            del pending_auth[sid]

# ── App authentication ────────────────────────────────────────────────────────

@app.get("/api/app/status")
async def app_auth_status(request: Request):
    settings = load_settings()
    has_password = bool(settings.get("app_password_hash"))
    if not has_password:
        return {"auth_required": False, "authenticated": True}
    token = request.cookies.get("ring_session", "")
    return {
        "auth_required": True,
        "authenticated": session_is_valid(token),
    }


@app.post("/api/app/login")
async def app_login(req: AppLoginRequest, request: Request, response: Response):
    settings = load_settings()
    password_hash = settings.get("app_password_hash", "")
    if not password_hash:
        return {"success": True}

    client = request.client.host if request.client else "unknown"
    if _login_blocked(client):
        raise HTTPException(
            429, "Too many failed attempts — wait a few minutes and try again")

    if not bcrypt.checkpw(req.password.encode(), password_hash.encode()):
        _record_login_failure(client)
        raise HTTPException(401, "Wrong password")

    _login_attempts.pop(client, None)
    token = secrets.token_urlsafe(32)
    app_sessions[_session_key(token)] = time.time() + SESSION_TTL
    _prune_sessions()
    save_sessions()
    response.set_cookie(
        "ring_session", token,
        httponly=True, samesite="lax",
        max_age=SESSION_TTL,
    )
    return {"success": True}


@app.post("/api/app/logout")
async def app_logout(request: Request, response: Response):
    app_sessions.pop(_session_key(request.cookies.get("ring_session", "")), None)
    save_sessions()
    response.delete_cookie("ring_session")
    return {"success": True}


@app.post("/api/app/set-password")
async def set_password(req: SetPasswordRequest):
    settings = load_settings()
    existing = settings.get("app_password_hash", "")

    # Changing or clearing an existing password requires proving you know it —
    # a session alone is not enough, since a borrowed browser would do.
    if existing and not bcrypt.checkpw(req.current_password.encode(), existing.encode()):
        raise HTTPException(403, "Current password is incorrect")

    if req.password:
        settings["app_password_hash"] = bcrypt.hashpw(
            req.password.encode(), bcrypt.gensalt()).decode()
    else:
        settings["app_password_hash"] = ""
    save_settings(settings)

    # Any other browser holding a session is now stale.
    app_sessions.clear()
    save_sessions()
    # A phone that lost access must not keep receiving alert content.
    if req.password or existing:
        clear_push_subscriptions()
    return {"success": True}

# ── Baseus cameras ─────────────────────────────────────────────────────────────

# The camera bridge keeps its account in its own environment file, so the
# sign-in here writes it there as well as into settings.json.
BASEUS_ENV_FILE = Path(os.getenv("BASEUS_ENV_FILE", "/baseus/.env"))
# The Baseus bridge serves RTSP on the Docker host. go2rtc runs in a container,
# so it reaches the host through host.docker.internal (see docker-compose.baseus.yml).
BASEUS_RTSP_HOST = os.getenv("BASEUS_RTSP_HOST", "host.docker.internal").strip() or "host.docker.internal"
BASEUS_RTSP_PORT = os.getenv("BASEUS_RTSP_PORT", "8554")
# FFmpeg lets go of an RTSP input after 5 s by default. The bridge can need
# longer to wake a sleeping camera, finish the P2P login, or reboot a stuck
# camera before it sends the first frame. The bridge waits up to
# BASEUS_START_TIMEOUT (300 s), so leave a margin for the handshake too.
BASEUS_FFMPEG_TIMEOUT_DEFAULT = 330
BASEUS_FFMPEG_TIMEOUT = os.getenv("BASEUS_FFMPEG_TIMEOUT", str(BASEUS_FFMPEG_TIMEOUT_DEFAULT))


class BaseusEnvError(RuntimeError):
    """The bridge's environment file cannot be written."""


def write_baseus_env(account: str, password: str, region: str) -> None:
    """Put the Baseus account where the camera bridge reads it.

    The file is bind-mounted, so it is rewritten in place: a rename over a
    bind mount fails with EBUSY. A missing or unwritable file raises
    BaseusEnvError — silently skipping it left the wizard reporting success
    for an account the bridge could never use.
    """
    if not BASEUS_ENV_FILE.exists():
        raise BaseusEnvError(f"{BASEUS_ENV_FILE} is not mounted")
    values = {"BASEUS_ACCOUNT": account, "BASEUS_PASSWORD": password,
              "BASEUS_REGION": region}
    stamp = f"# account saved {datetime.now(timezone.utc).isoformat(timespec='seconds')}"
    written = set()
    out: list[str] = []
    for line in BASEUS_ENV_FILE.read_text().splitlines():
        key = line.split("=", 1)[0].strip()
        if key in values:
            out.append(f"{key}={values[key]}")
            written.add(key)
        elif not line.startswith("# account saved "):
            out.append(line)
    out.extend(f"{key}={value}" for key, value in values.items() if key not in written)
    # The stamp also makes the file change when the account is saved again with
    # the same values, so the bridge always reloads it.
    out.append(stamp)
    BASEUS_ENV_FILE.write_text("\n".join(out) + "\n")
    os.chmod(BASEUS_ENV_FILE, 0o600)


def _read_baseus_env() -> dict[str, str]:
    """Read the bridge's account file without logging its values."""
    try:
        lines = BASEUS_ENV_FILE.read_text().splitlines()
    except OSError:
        return {}
    values: dict[str, str] = {}
    for line in lines:
        if not line or line.lstrip().startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def _baseus_stream_name(slug: str) -> str:
    return "baseus_" + re.sub(r"[^a-z0-9]+", "_", slug.lower()).strip("_")


def _baseus_go2rtc_source(slug: str) -> str:
    """The go2rtc source for one Baseus bridge stream.

    Use exec directly: go2rtc redirects an ffmpeg source to exec and drops its
    query parameters, including starttimeout, so that source always gives up
    after 30 s. The low-latency input flags skip FFmpeg's long probe, which
    otherwise consumes a short H.265 camera burst before decoding a frame.
    """
    try:
        timeout = int(str(BASEUS_FFMPEG_TIMEOUT).strip())
    except (TypeError, ValueError):
        timeout = BASEUS_FFMPEG_TIMEOUT_DEFAULT
    if timeout <= 0:
        timeout = BASEUS_FFMPEG_TIMEOUT_DEFAULT
    return (
        "exec:ffmpeg -hide_banner -v info -allowed_media_types video "
        "-fflags nobuffer+genpts -flags low_delay -fpsprobesize 0 "
        "-analyzeduration 200000 -probesize 131072 "
        f"-timeout {timeout * 1_000_000} -user_agent go2rtc/ffmpeg "
        "-rtsp_flags prefer_tcp "
        f"-i rtsp://{BASEUS_RTSP_HOST}:{BASEUS_RTSP_PORT}/{slug} "
        "-c:v libx264 -g 50 -profile:v high -level:v 4.1 "
        "-preset:v superfast -tune:v zerolatency -pix_fmt:v yuv420p -an "
        "-user_agent ffmpeg/go2rtc -rtsp_transport tcp -f rtsp "
        f"{{output}}#starttimeout={timeout}"
    )


def _upsert_go2rtc_stream(name: str, src: str) -> bool:
    """Add or update one stream line; return True when the file changed."""
    ensure_go2rtc_config()
    lines = GO2RTC_CONFIG.read_text().splitlines(keepends=True)
    entry = f"  {name}: {json.dumps(src)}\n"
    line_re = re.compile(rf"^\s+{re.escape(name)}:\s*.*$")
    changed = False
    for i, line in enumerate(lines):
        if line_re.match(line.rstrip("\n")):
            if line != entry:
                lines[i] = entry
                changed = True
            break
    else:
        anchor = next((i for i, line in enumerate(lines)
                       if line.strip() == "streams:"), None)
        if anchor is None:
            lines.append("streams:\n")
            anchor = len(lines) - 1
        lines.insert(anchor + 1, entry)
        changed = True
    if changed:
        GO2RTC_CONFIG.write_text("".join(lines))
    return changed


def _go2rtc_restart() -> bool:
    """Restart go2rtc in place so it loads the updated go2rtc.yaml.

    Its config is read-only and its stream API rejects exec sources, so this
    endpoint is the supported way to apply a Baseus stream change.
    """
    try:
        with httpx.Client(timeout=5) as client:
            resp = client.post(f"{GO2RTC_URL}/api/restart")
            return resp.status_code < 300
    except Exception as e:
        print(f"go2rtc restart failed: {e}")
    return False


def sync_baseus_streams(cameras: list[dict] | None = None) -> list[dict]:
    """Discover Baseus cameras and add their bridge RTSP streams to go2rtc.

    The Baseus bridge owns the P2P connection and serves each camera on
    rtsp://<host>:8554/<slug>. Ring Off only needs the stream names, so this
    runs after the wizard sign-in and on startup when an account is saved.
    """
    settings = load_settings()
    if not settings.get("baseus_account"):
        return []
    env = _read_baseus_env()
    account = env.get("BASEUS_ACCOUNT") or settings.get("baseus_account", "")
    password = env.get("BASEUS_PASSWORD", "")
    region = env.get("BASEUS_REGION") or settings.get("baseus_region", "US")
    if not account or not password:
        return []
    if cameras is None:
        try:
            _, cameras = baseus_cloud.discover_cameras(account, password, region)
        except baseus_cloud.BaseusError as err:
            print(f"Baseus camera discovery failed: {err}")
            return []

    names = dict(settings.get("baseus_camera_names") or {})
    right_streams = dict(settings.get("baseus_right_streams") or {})
    updated = False
    for camera in cameras:
        slug = str(camera.get("slug") or "").strip()
        if not slug:
            continue
        label = str(camera.get("name") or slug)
        left = _baseus_stream_name(slug)
        right_slug = f"{slug}-right"
        right = _baseus_stream_name(right_slug)
        updated |= _upsert_go2rtc_stream(left, _baseus_go2rtc_source(slug))
        # The X1 Pro Dual has a second lens on <slug>-right. It gets its own
        # go2rtc stream for the Baseus control tab; the main grid skips it.
        updated |= _upsert_go2rtc_stream(right, _baseus_go2rtc_source(right_slug))
        names[left] = label
        names[right] = f"{label} (right lens)"
        right_streams[right] = left
    changed = False
    if names != (settings.get("baseus_camera_names") or {}):
        settings["baseus_camera_names"] = names
        changed = True
    if right_streams != (settings.get("baseus_right_streams") or {}):
        settings["baseus_right_streams"] = right_streams
        changed = True
    if changed:
        save_settings(settings)
    if updated:
        _go2rtc_restart()
    return cameras


@app.get("/api/baseus/state")
async def baseus_state():
    settings = load_settings()
    return {
        "configured":     bool(settings.get("baseus_account")),
        "account":        settings.get("baseus_account", ""),
        "region":         settings.get("baseus_region", "US"),
        "terms_accepted": settings.get("baseus_terms_accepted", ""),
    }


@app.post("/api/baseus/login")
async def baseus_login(req: BaseusLoginRequest):
    """Check the Baseus account, then store it for the bridge."""
    if not req.accept_terms:
        raise HTTPException(400, "Accept the terms to connect Baseus")

    try:
        region, cameras = await asyncio.to_thread(
            baseus_cloud.discover_cameras,
            req.account, req.password, req.region)
    except baseus_cloud.BaseusError as err:
        raise HTTPException(400, str(err)) from err
    camera_names = [camera["name"] for camera in cameras]

    # Write the bridge file first: if it fails the sign-in must fail with it,
    # because an account the bridge cannot read is a half-finished setup.
    try:
        write_baseus_env(req.account.strip(), req.password, region)
    except (BaseusEnvError, OSError) as err:
        raise HTTPException(500, (
            "Signed in to Baseus, but the camera bridge file could not be "
            f"written: {err}. Nothing was saved. Fix the mount in "
            "docker-compose.override.yml and try again."
        )) from err

    # The password is not kept here: the bridge's env file holds it, and one
    # copy of a password is one place to protect.
    settings = load_settings()
    settings.pop("baseus_password", None)
    settings["baseus_account"] = req.account.strip()
    settings["baseus_region"] = region
    settings["baseus_terms_accepted"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    save_settings(settings)

    # Add the bridge's RTSP streams to go2rtc now, so the cameras appear on the
    # dashboard as soon as the bridge has woken them.
    await asyncio.to_thread(sync_baseus_streams, cameras)

    # The bridge watches this file and restarts itself when it changes, so the
    # new account applies within a few seconds without a manual restart.
    return {"success": True, "region": region, "cameras": camera_names,
            "bridge": "restarts with the new account within a few seconds"}


# ── Baseus control tab ────────────────────────────────────────────────────────

class BaseusSettingRequest(BaseModel):
    key: str
    value: Any


class BaseusPtzRequest(BaseModel):
    action: str
    channel: int = 0
    direction: int | None = None
    x: int | None = None
    y: int | None = None


@app.get("/api/baseus/control/cameras")
async def baseus_control_cameras():
    return await asyncio.to_thread(baseus_control.manager.cameras_payload)


@app.post("/api/baseus/control/refresh")
async def baseus_control_refresh():
    baseus_control.manager.refresh()
    return await asyncio.to_thread(baseus_control.manager.cameras_payload)


@app.post("/api/baseus/control/{slug}/set")
async def baseus_control_set(slug: str, req: BaseusSettingRequest):
    try:
        return await asyncio.to_thread(baseus_control.manager.set_value,
                                       slug, req.key, req.value)
    except baseus_control.CameraNotFound as err:
        raise HTTPException(404, str(err)) from err
    except baseus_control.ControlUnavailable as err:
        raise HTTPException(503, str(err)) from err
    except baseus_control.ControlNotApplied as err:
        raise HTTPException(400, str(err)) from err
    except baseus_control.ControlError as err:
        raise HTTPException(503, str(err)) from err


@app.post("/api/baseus/control/{slug}/ptz")
async def baseus_control_ptz(slug: str, req: BaseusPtzRequest):
    try:
        baseus_control.manager.require_camera(slug)
    except baseus_control.CameraNotFound as err:
        raise HTTPException(404, str(err)) from err
    if req.channel not in (0, 1):
        raise HTTPException(400, "Lens must be 0 (left) or 1 (right).")
    if req.action == "direction":
        if req.direction not in (1, 3, 5, 7):
            raise HTTPException(400, "Direction must be 1, 3, 5 or 7.")
        body = baseus_control.ptz_body("direction", req.channel, direction=req.direction)
    elif req.action == "aim":
        if req.x is None or req.y is None or req.x < 0 or req.y < 0:
            raise HTTPException(400, "Aim needs non-negative x and y coordinates.")
        body = baseus_control.ptz_body("aim", req.channel, x=req.x, y=req.y)
    elif req.action in ("stop", "calibrate"):
        body = baseus_control.ptz_body(req.action, req.channel)
    else:
        raise HTTPException(400, "Unknown PTZ action.")
    try:
        await baseus_control.bridge_post(f"/control/{slug}/ptz", json_body=body)
    except baseus_control.BridgeError as err:
        raise HTTPException(err.status, str(err)) from err
    return {"success": True}


@app.websocket("/ws/baseus-talk/{slug}")
async def baseus_talk(websocket: WebSocket, slug: str):
    if not request_is_authorized(websocket.cookies):
        await websocket.close(code=1008, reason="Not authenticated")
        return
    await websocket.accept()

    async def send_error(message: str) -> None:
        try:
            await websocket.send_json({"type": "error", "message": message})
        except Exception:
            pass

    try:
        baseus_control.manager.require_camera(slug)
    except baseus_control.ControlError:
        await send_error("Camera not found.")
        await websocket.close(code=1008)
        return
    url, token = baseus_control.bridge_config()
    if not token:
        await send_error("Camera controls are not configured on the server yet.")
        await websocket.close(code=1011)
        return
    talking = False
    try:
        try:
            first = await asyncio.wait_for(websocket.receive(), timeout=10.0)
        except asyncio.TimeoutError:
            await send_error("Push-to-talk did not start.")
            await websocket.close(code=1008)
            return
        if first.get("type") == "websocket.disconnect":
            return
        try:
            start = json.loads(first.get("text") or "{}")
        except ValueError:
            start = {}
        if not isinstance(start, dict) or start.get("type") != "start":
            await send_error("Push-to-talk did not start.")
            await websocket.close(code=1008)
            return
        timeout = httpx.Timeout(10.0, connect=3.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            await baseus_control.bridge_post_client(
                client, url, token, f"/control/{slug}/talk/start")
            talking = True
            await websocket.send_json({"type": "ready"})
            while True:
                message = await websocket.receive()
                if message.get("type") == "websocket.disconnect":
                    break
                text = message.get("text")
                if text is not None:
                    try:
                        command = json.loads(text)
                    except ValueError:
                        continue
                    if isinstance(command, dict) and command.get("type") == "stop":
                        break
                    if isinstance(command, dict) and command.get("type") == "ping":
                        await websocket.send_json({"type": "pong"})
                    continue
                data = message.get("bytes")
                if not data:
                    continue
                alaw = baseus_control.pcm16le_to_alaw(data)
                if not alaw:
                    continue
                await baseus_control.bridge_post_client(
                    client, url, token, f"/control/{slug}/talk/audio", content=alaw)
    except WebSocketDisconnect:
        pass
    except baseus_control.BridgeError as err:
        await send_error(str(err))
    except Exception:
        await send_error("Push-to-talk stopped unexpectedly.")
    finally:
        if talking:
            try:
                await baseus_control.bridge_post(
                    f"/control/{slug}/talk/stop", content=b"", timeout=3.0)
            except Exception:
                pass
        try:
            await websocket.close()
        except Exception:
            pass


# ── Status ────────────────────────────────────────────────────────────────────

@app.get("/api/status")
async def get_status():
    cfg = load_settings()
    return {
        "ring_configured": ring_token_present(),
        "ha_configured": bool(cfg.get("ha_url") and cfg.get("ha_token")),
    }


def _certificate_expiry(data: bytes) -> datetime:
    """Read notAfter from a PEM certificate chain or a DER certificate."""
    cert = (x509.load_pem_x509_certificates(data)[0]
            if b"-----BEGIN CERTIFICATE-----" in data
            else x509.load_der_x509_certificate(data))
    return cert.not_valid_after_utc


def _probe_https_certificate(host: str, port: int, server_name: str) -> bytes:
    """Get the certificate Caddy serves, without trusting it for this check."""
    candidate = server_name.strip().strip("[]")
    sni: str | None = candidate or None
    if sni:
        try:
            socket.inet_pton(socket.AF_INET6 if ":" in sni else socket.AF_INET, sni)
            sni = None                            # IP addresses do not use SNI
        except OSError:
            pass
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    with socket.create_connection((host, port), timeout=2) as sock:
        with context.wrap_socket(sock, server_hostname=sni) as tls:
            der = tls.getpeercert(binary_form=True)
    if not der:
        raise ssl.SSLError("peer returned no certificate")
    return der


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _https_health(server_name: str) -> dict:
    """Certificate status for the dashboard health card."""
    off = {"status": "off", "expires_at": None, "days_left": None, "error": None}

    def failed(error: str) -> dict:
        return {**off, "status": "error", "error": error}

    if HTTPS_CERT_FILE:
        try:
            raw = Path(HTTPS_CERT_FILE).read_bytes()
        except FileNotFoundError:
            return failed("Certificate file not found.")
        except OSError as err:
            print(f"HTTPS health: could not read {HTTPS_CERT_FILE}: {err}")
            return failed("Could not read the certificate file.")
    elif HTTPS_HEALTH_HOST:
        try:
            raw = _probe_https_certificate(HTTPS_HEALTH_HOST, HTTPS_HEALTH_PORT,
                                           server_name)
        except ssl.SSLError as err:
            # Caddy answered, but the TLS handshake failed (for example a
            # host name that does not match the certificate).
            print(f"HTTPS health: TLS handshake failed: {err}")
            return failed("Could not check the HTTPS certificate.")
        except OSError:
            # Usually Caddy is not running, which means HTTPS is off.
            return off
        except Exception as err:
            print(f"HTTPS health probe failed: {err}")
            return failed("Could not check the HTTPS certificate.")
    else:
        return off

    try:
        expires = _certificate_expiry(raw)
    except Exception as err:
        print(f"HTTPS health: could not parse certificate: {err}")
        return failed("Could not read the certificate expiry date.")

    seconds = (expires - _utcnow()).total_seconds()
    if seconds <= 0:
        status = "expired"
        days_left = int(seconds // 86400)
    else:
        days_left = math.ceil(seconds / 86400)
        status = "expiring" if days_left <= HTTPS_EXPIRY_WARN_DAYS else "ok"
    return {"status": status,
            "expires_at": expires.isoformat().replace("+00:00", "Z"),
            "days_left": days_left, "error": None}


def _format_certificate_date(value: str) -> str:
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).strftime("%d %b %Y")
    except ValueError:
        return value


async def check_certificate_alert() -> None:
    """Send one push alert when the HTTPS certificate is close to expiry."""
    global _certificate_alert_sent_for
    settings = load_settings()
    notify_url = (settings.get("notify_url") or "").strip()
    has_web_push = bool(load_push_subscriptions())
    if not notify_url and not has_web_push:
        return

    # Caddy defaults to localhost when RING_OFF_HTTPS_HOST is not set.
    server_name = RING_OFF_HTTPS_HOST or "localhost"
    https = await asyncio.to_thread(_https_health, server_name)
    if https["status"] not in ("expiring", "expired"):
        return
    expires_at = https.get("expires_at")
    if not expires_at:
        return

    try:
        sent_for = json.loads(CERTIFICATE_ALERT_FILE.read_text()).get("expires_at")
    except Exception:
        sent_for = None
    if sent_for == expires_at or _certificate_alert_sent_for == expires_at:
        return

    when = _format_certificate_date(expires_at)
    host = f" for {server_name}" if server_name != "localhost" else ""
    if https["status"] == "expired":
        title = "HTTPS certificate expired"
        body = f"The HTTPS certificate{host} expired on {when}. Renew it, then restart Caddy."
    else:
        days = https.get("days_left") or 0
        title = "HTTPS certificate expires soon"
        body = (f"The HTTPS certificate{host} expires on {when} "
                f"({days} days left). Renew it, then restart Caddy.")

    delivered = False
    if notify_url:
        ok, detail = await post_notification(
            notify_url, title, body, click_url=_notification_click_url())
        if not ok:
            print(f"Certificate alert failed: {detail}")
        delivered |= ok
    if has_web_push:
        sent, _ = await send_web_push(title, body, url="/", kind="certificate")
        delivered |= sent > 0
    if not delivered:
        return
    # Keep the marker in memory too. If the data path is read-only, this stops
    # the same push from being sent again every check until the next restart.
    _certificate_alert_sent_for = expires_at
    try:
        _atomic_write(CERTIFICATE_ALERT_FILE, json.dumps({"expires_at": expires_at}))
    except OSError as err:
        print(f"Certificate alert sent, but its state could not be saved: {err}")


async def certificate_alert_loop() -> None:
    while True:
        try:
            await check_certificate_alert()
        except Exception as err:
            print(f"Certificate alert check failed: {err}")
        await asyncio.sleep(CERTIFICATE_ALERT_INTERVAL)


def _request_server_name(request: Request) -> str:
    """Host name to ask Caddy for, so the probe gets the same certificate as the browser."""
    if RING_OFF_HTTPS_HOST:
        return RING_OFF_HTTPS_HOST
    host = (request.headers.get("x-forwarded-host", "").split(",")[0].strip()
            or request.headers.get("host", ""))
    return _split_host(host) if host else ""


@app.get("/api/health")
async def get_health(request: Request):
    """Dashboard health card: HTTPS certificate expiry and Ring sign-in."""
    server_name = _request_server_name(request)
    https = await asyncio.to_thread(_https_health, server_name)
    return {
        "https": https,
        "ring": {"signed_in": ring_token_present()},
    }


# ── Guided setup ──────────────────────────────────────────────────────────────

def _tcp_open(host: str, port: str | int, timeout: float = 2.0) -> bool:
    try:
        with socket.create_connection((host, int(port)), timeout):
            return True
    except Exception:
        return False


def _writable(path: Path) -> bool:
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".ring-off-write-test"
        probe.write_text("")
        probe.unlink()
        return True
    except Exception:
        return False


def setup_is_complete() -> bool:
    return bool(load_settings().get("setup_complete"))


def adopt_existing_install() -> None:
    """Mark setup done for deployments that were configured before the wizard.

    Without this, upgrading users would be sent back through onboarding for an
    install that already works. It runs only when the flag has never been
    written: once the user has finished or explicitly restarted setup, that
    choice is theirs, and re-adopting here would undo "Run setup again" on the
    next restart.
    """
    try:
        stored = json.loads(SETTINGS_FILE.read_text()) if SETTINGS_FILE.exists() else {}
    except Exception as e:
        # A corrupt file must not take the whole app down at startup;
        # load_settings() already falls back to defaults for it.
        print(f"Could not read {SETTINGS_FILE}: {e}")
        return
    if not isinstance(stored, dict) or "setup_complete" in stored:
        return
    if ring_token_present():
        settings = load_settings()
        settings["setup_complete"] = True
        save_settings(settings)
        print("Existing Ring configuration detected — skipping guided setup")


@app.get("/api/setup/state")
async def setup_state():
    cameras = [d for d in device_states.values() if d.get("type") == "camera"]
    return {
        "complete":           setup_is_complete(),
        "ring_authenticated": ring_token_present(),
        "app_password_set":   bool(load_settings().get("app_password_hash")),
        "cameras_found":      len(cameras),
    }


@app.get("/api/setup/preflight")
async def setup_preflight():
    """Health of everything onboarding depends on, with a fix for each failure."""
    checks: list[dict] = []

    def add(key: str, label: str, ok: bool, hint: str, required: bool = True) -> None:
        checks.append({"key": key, "label": label, "ok": ok,
                       "required": required, "hint": None if ok else hint})

    mqtt_ok = _mqtt_connected or await asyncio.to_thread(_tcp_open, MQTT_HOST, MQTT_PORT)
    add("mqtt", "MQTT broker", mqtt_ok,
        f"No broker at {MQTT_HOST}:{MQTT_PORT}. Run `docker compose ps mosquitto` "
        f"— without it no events or devices arrive.")

    # RTSP alone is not enough: ring-mqtt only starts its RTSP server after it
    # has authenticated with Ring, so on a fresh install this check failed, the
    # wizard's Continue stayed disabled, and the Ring sign-in step — the thing
    # that would bring RTSP up — was unreachable.
    ring_mqtt_ok = (await asyncio.to_thread(_tcp_open, RTSP_HOST, RING_MQTT_UI_PORT)
                    or await asyncio.to_thread(_tcp_open, RTSP_HOST, RTSP_PORT))
    add("ring_mqtt", "ring-mqtt bridge", ring_mqtt_ok,
        "ring-mqtt is not answering. It shuts down on startup when "
        "data/ring-mqtt/config.json is missing — check `docker compose logs ring-mqtt`.")

    go2rtc_ok = False
    try:
        async with httpx.AsyncClient(timeout=3) as client:
            go2rtc_ok = (await client.get(f"{GO2RTC_URL}/api/streams")).status_code < 400
    except Exception:
        pass
    add("go2rtc", "go2rtc streaming", go2rtc_ok,
        f"No response from {GO2RTC_URL}. Everything else works; live video will not.",
        required=False)

    add("config", "Camera config writable", _writable(GO2RTC_CONFIG.parent),
        f"Cannot write to {GO2RTC_CONFIG.parent}. Cameras cannot be added automatically.")

    add("videos", "Recordings folder writable", _writable(VIDEO_PATH),
        f"Cannot write to {VIDEO_PATH}. Event clips cannot be saved.", required=False)

    return {
        "ok": all(c["ok"] for c in checks if c["required"]),
        "checks": checks,
    }


def camera_config_list() -> list[dict]:
    """Every known camera with its name and on/off state.

    device_states only holds what MQTT has published since this process started,
    and ring-mqtt re-announces on its own schedule. Cameras already configured,
    named or disabled are merged in, so a restart never makes a working install
    look empty.
    """
    settings = load_settings()
    names = settings.get("camera_names") or {}
    disabled = set(settings.get("disabled_cameras") or [])

    chime_ids = {d for d, s in device_states.items() if s.get("type") == "chime"}
    camera_ids = ({d for d, s in device_states.items() if s.get("type") == "camera"}
                  | set(go2rtc_streams().values())
                  | set(names) | disabled) - chime_ids

    return [
        {
            "device_id":     device_id,
            "name":          names.get(device_id) or f"Camera {device_id[-6:].upper()}",
            "enabled":       device_id not in disabled,
            "battery_level": device_states.get(device_id, {}).get("battery_level"),
            "wifi_signal":   device_states.get(device_id, {}).get("wifi_signal"),
            "has_snapshot":  device_id in snapshots,
        }
        for device_id in sorted(camera_ids)
    ]


@app.get("/api/cameras/config")
async def get_camera_config():
    """Camera names and toggles, for the wizard and the settings sheet alike."""
    return camera_config_list()


@app.post("/api/cameras/config")
async def save_camera_config(req: CameraSelectionRequest):
    return apply_camera_selection(req.cameras)


@app.get("/api/setup/discovered")
async def setup_discovered():
    """Devices seen on MQTT so far, for live progress during onboarding."""
    chime_ids = {d for d, s in device_states.items() if s.get("type") == "chime"}
    cameras = camera_config_list()
    chimes = [
        {
            "device_id":     device_id,
            "name":          f"Chime {device_id[-4:].upper()}",
            "enabled":       True,
            "battery_level": device_states[device_id].get("battery_level"),
            "wifi_signal":   device_states[device_id].get("wifi_signal"),
            "has_snapshot":  False,
        }
        for device_id in sorted(chime_ids)
    ]
    return {
        "ring_authenticated": ring_token_present(),
        "mqtt_connected":     _mqtt_connected,
        "cameras":            cameras,
        "chimes":             chimes,
    }


@app.get("/api/push/key")
async def get_push_key():
    """VAPID public key and subscription count for the browser push UI."""
    try:
        public_key = _vapid_public_key()
    except Exception as err:
        print(f"Could not load web push key: {err}")
        raise HTTPException(500, "Could not load the browser notification key")
    return {"public_key": public_key, "subscriptions": len(load_push_subscriptions())}


@app.post("/api/push/subscribe")
async def subscribe_push(req: PushSubscriptionRequest):
    subscription = normalize_subscription(req.model_dump())
    if subscription is None:
        raise HTTPException(400, "Invalid push subscription")
    try:
        count = push.add_subscription(subscription)
    except SubscriptionLimitError as err:
        raise HTTPException(400, str(err)) from err
    return {"success": True, "subscriptions": count}


@app.post("/api/push/unsubscribe")
async def unsubscribe_push(req: PushUnsubscribeRequest):
    count = push.remove_subscription(req.endpoint.strip())
    return {"success": True, "subscriptions": count}


@app.post("/api/push/test")
async def test_push_notification():
    if not load_push_subscriptions():
        raise HTTPException(400, "Enable browser notifications on a device first")
    sent, failed = await send_web_push(
        "Ring Off", "Test notification — alerts are working.",
        url="/", kind="test", tag="ring-off-test")
    if sent == 0:
        raise HTTPException(502, "Could not send the test notification")
    return {"ok": True, "sent": sent, "failed": failed}


@app.post("/api/setup/test-notification")
async def setup_test_notification(req: TestNotificationRequest):
    """Prove the notification URL works before relying on it for a real event."""
    url = (req.notify_url or load_settings().get("notify_url", "")).strip()
    if not url:
        raise HTTPException(400, "Enter a notification URL first")
    ok, detail = await post_notification(
        url, "Ring Off", "Test notification — alerts are working.",
        click_url=_notification_click_url())
    return {"ok": ok, "detail": detail}


@app.post("/api/setup/complete")
async def setup_finish():
    settings = load_settings()
    settings["setup_complete"] = True
    save_settings(settings)
    return {"success": True}


@app.post("/api/setup/reset")
async def setup_reset():
    """Re-run the wizard from the settings sheet."""
    settings = load_settings()
    settings["setup_complete"] = False
    save_settings(settings)
    return {"success": True}

# ── Ring auth ─────────────────────────────────────────────────────────────────

def _capture_token() -> tuple[Auth, dict]:
    """An Auth that records its token through the public updater callback.

    python-ring-doorbell's third constructor argument exists exactly for this.
    Reading `auth._token` instead worked but depended on a private attribute, so
    a routine dependency bump could have broken Ring sign-in silently.
    """
    captured: dict = {}
    auth = Auth(USER_AGENT, None, captured.update)
    return auth, captured


def _refresh_token_from(auth: Auth, captured: dict) -> str:
    token = captured.get("refresh_token")
    if token:
        return token
    # Older releases only populate the callback on a later refresh.
    token = getattr(auth, "_token", {}).get("refresh_token")
    if not token:
        raise HTTPException(502, "Ring returned no refresh token")
    return token


@app.post("/api/auth/ring")
async def ring_login(req: RingLoginRequest):
    auth, captured = _capture_token()
    try:
        await auth.async_fetch_token(req.email, req.password)
        save_ring_token(_refresh_token_from(auth, captured))
        await auth.async_close()
        restart_ring_mqtt()
        return {"success": True}
    except Requires2FAError:
        sid = str(uuid.uuid4())
        prune_pending_auth()
        pending_auth[sid] = {"auth": auth, "captured": captured, "email": req.email,
                             "password": req.password, "created": time.time()}
        return {"needs_2fa": True, "session_id": sid}
    except Exception as e:
        raise HTTPException(400, str(e))


@app.post("/api/auth/ring/verify")
async def ring_verify(req: RingVerifyRequest):
    prune_pending_auth()
    session = pending_auth.get(req.session_id)
    if not session:
        raise HTTPException(400, "Invalid or expired session — please log in again")
    auth: Auth = session["auth"]
    try:
        await auth.async_fetch_token(session["email"], session["password"], req.code)
        save_ring_token(_refresh_token_from(auth, session.get("captured", {})))
        await auth.async_close()
        pending_auth.pop(req.session_id, None)
        restart_ring_mqtt()
        return {"success": True}
    except Exception as e:
        # The session is deliberately kept: a mistyped code, or a failure while
        # saving the token, should not force the user back through email and
        # password. Abandoned sessions are cleaned up by their TTL.
        raise HTTPException(400, str(e))

# ── Cameras ───────────────────────────────────────────────────────────────────

@app.get("/api/cameras")
async def get_cameras():
    # go2rtc uses lazy RTSP connections: producers is only populated while a stream
    # is actively being viewed. Parse go2rtc.yaml directly so device_id is always
    # available regardless of whether anyone is currently streaming.
    sync_go2rtc_credentials()
    yaml_device_ids = go2rtc_streams()
    settings = load_settings()
    friendly_names = settings.get("camera_names") or {}
    baseus_names = settings.get("baseus_camera_names") or {}
    baseus_right = settings.get("baseus_right_streams") or {}

    try:
        async with httpx.AsyncClient(timeout=5) as client:
            resp = await client.get(f"{GO2RTC_URL}/api/streams")
            streams = resp.json()
            cameras = []
            for name, info in streams.items():
                if name in baseus_right:
                    continue  # right-lens stream belongs to the control tab only
                device_id = yaml_device_ids.get(name)
                if not device_id and isinstance(info, dict):
                    for p in info.get("producers", []):
                        m = re.search(r"/([^/]+)_live", p.get("url", ""))
                        if m:
                            device_id = m.group(1)
                            break
                cameras.append({
                    "id": name,
                    "name": (friendly_names.get(device_id) if device_id else None)
                            or baseus_names.get(name)
                            or name.replace("_", " ").title(),
                    "stream": name,
                    "device_id": device_id,
                    "has_snapshot": device_id in snapshots if device_id else False,
                })
            return cameras
    except Exception:
        return []

# ── Linkind / AiDot lights ────────────────────────────────────────────────────

@app.post("/api/cameras/{device_id}/talk")
async def prepare_camera_talk(device_id: str):
    """Create a short-lived go2rtc Ring source that supports return audio.

    ring-mqtt's RTSP stream is receive-only. go2rtc's native Ring source has a
    backchannel, so two-way talk uses a separate stream. The source is kept in
    go2rtc memory only: the refresh token must not be written to go2rtc.yaml.

    ring-mqtt owns the saved token and its push-notification data. go2rtc's
    discovery call may return a refreshed token, but that token is used only by
    the in-memory talk stream and is never written back to ring-state.json.
    """
    stream = next((name for name, dev in go2rtc_streams().items()
                   if dev == device_id), None)
    if not stream:
        raise HTTPException(404, "Camera not found")

    token = (load_ring_state().get("ring_token")
             or load_ring_config().get("ring_token"))
    if not token:
        raise HTTPException(409, "Ring is not signed in")

    talk_name = f"talk_{stream}"
    try:
        with httpx.Client(timeout=30) as client:
            # go2rtc's Ring source needs both camera_id and device_id. Its
            # discovery endpoint returns the complete source and may refresh
            # the token, so use that URL instead of building one by hand.
            discovery = client.get(f"{GO2RTC_URL}/api/ring",
                                   params={"refresh_token": token}).json()
            sources = discovery.get("sources") or []
            source = next((item for item in sources
                           if f"device_id={device_id}" in item.get("url", "")), None)
            if not source:
                raise HTTPException(502, "go2rtc did not find this Ring camera")
            src = source["url"].replace("&snapshot", "")

            # A 400 is expected here: go2rtc.yaml is mounted read-only, so the
            # stream is added in memory but cannot be persisted. Check the
            # running list instead of trusting the status code. Remove first so
            # a rotated Ring token replaces the old source.
            client.delete(f"{GO2RTC_URL}/api/streams", params={"src": talk_name})
            client.put(f"{GO2RTC_URL}/api/streams",
                       params={"name": talk_name, "src": src})
            streams = client.get(f"{GO2RTC_URL}/api/streams").json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Could not prepare two-way talk: {e}")

    if talk_name not in streams:
        raise HTTPException(502, "go2rtc did not accept the talk stream")
    return {"stream": talk_name}


@app.get("/api/lights")
async def get_lights():
    return lights.snapshot()


@app.get("/api/lights/countries")
async def get_light_countries():
    return supported_countries()


@app.post("/api/lights/reload")
async def reload_lights():
    schedule(lights.reload(force=True))
    return {"success": True}


@app.post("/api/lights/{device_id}/command")
async def light_command(device_id: str, req: LightCommandRequest):
    if req.power is False and any(v is not None for v in (
            req.brightness, req.cct, req.rgbw, req.effect)):
        raise HTTPException(400, "Power off cannot be combined with other settings")
    try:
        state = await lights.command(
            device_id,
            power=req.power,
            brightness=req.brightness,
            cct=req.cct,
            rgbw=req.rgbw,
            effect=req.effect,
        )
    except KeyError:
        raise HTTPException(404, "Unknown light")
    except LightError as e:
        raise HTTPException(400, str(e))
    return {"success": True, "light": state}


@app.post("/api/lights/{device_id}/config")
async def configure_light(device_id: str, req: LightConfigRequest):
    """Save a light's manual IP, schedules and Ring triggers, then return state."""
    if not lights.has_light(device_id):
        raise HTTPException(404, "Unknown light")
    settings = load_settings()

    if req.ip is not None:
        ip = req.ip.strip()
        if ip and not valid_ip(ip):
            raise HTTPException(400, "Invalid IP address")
        ips = dict(settings.get("light_ips") or {})
        if ip:
            ips[device_id] = ip
        else:
            ips.pop(device_id, None)
        settings["light_ips"] = ips

    if req.schedules is not None:
        try:
            normalized = [normalize_schedule(s.model_dump()) for s in req.schedules]
        except ValueError as e:
            raise HTTPException(400, str(e))
        ids = [s["id"] for s in normalized]
        if len(set(ids)) != len(ids):
            raise HTTPException(400, "Schedule ids must be unique")
        schedule_map = dict(settings.get("light_schedules") or {})
        schedule_map[device_id] = normalized
        settings["light_schedules"] = schedule_map

    if req.motion is not None or req.ding is not None:
        triggers_all = {k: dict(v) for k, v in (settings.get("light_triggers") or {}).items()}
        current = {"motion": False, "ding": False, **triggers_all.get(device_id, {})}
        if req.motion is not None:
            current["motion"] = bool(req.motion)
        if req.ding is not None:
            current["ding"] = bool(req.ding)
        triggers_all[device_id] = current
        settings["light_triggers"] = triggers_all

    save_settings(settings)
    if req.ip is not None:
        await lights.set_ip(device_id, (settings.get("light_ips") or {}).get(device_id, ""))
    snapshot = lights.snapshot()
    await broadcast({"type": "lights", "data": snapshot})
    return snapshot

# ── Snapshot ──────────────────────────────────────────────────────────────────

@app.get("/api/snapshot/{device_id}")
async def get_snapshot(device_id: str):
    data = snapshots.get(device_id)
    if not data:
        raise HTTPException(404, "No snapshot available")
    return Response(content=data, media_type="image/jpeg",
                    headers={"Cache-Control": "no-cache"})


@app.get("/api/notification/snapshot/{device_id}")
async def get_notification_snapshot(device_id: str, token: str = ""):
    """Short-lived image link for ntfy and Gotify. No login cookie needed."""
    if _verify_snapshot_token(token) != device_id:
        raise HTTPException(403, "Invalid or expired snapshot link")
    data = snapshots.get(device_id)
    if not data:
        raise HTTPException(404, "No snapshot available")
    # A tap on the push notification opens this image first. Extend an alert's
    # pre-wake hold if one is active, but never start a cold wake from this
    # link: its token is valid for a day and could keep a camera awake.
    schedule(prewake_camera(device_id, extend_only=True))
    return Response(
        content=data, media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=60",
                 "Content-Disposition": 'inline; filename="snapshot.jpg"'},
    )

# ── Events / devices ──────────────────────────────────────────────────────────

@app.get("/api/events")
async def get_events():
    return events


@app.get("/api/devices")
async def get_devices():
    return device_states

# ── Settings / HA ─────────────────────────────────────────────────────────────

@app.get("/api/settings")
async def get_settings():
    s = load_settings()
    return {
        "ha_url":           s.get("ha_url", ""),
        "ha_token_set":     bool(s.get("ha_token")),
        "record_motion":    s.get("record_motion", True),
        "record_ding":      s.get("record_ding", True),
        "record_duration":  s.get("record_duration", 60),
        "retention_days":   s.get("retention_days", 30),
        "notify_url":                s.get("notify_url", ""),
        "public_url":                s.get("public_url", ""),
        "notify_on_motion":          s.get("notify_on_motion", True),
        "notify_on_ding":            s.get("notify_on_ding", True),
        "notify_on_low_battery":     s.get("notify_on_low_battery", True),
        "low_battery_threshold":     s.get("low_battery_threshold", 20),
        "notify_on_connection_lost": s.get("notify_on_connection_lost", True),
        "prewake_seconds":           s.get("prewake_seconds", PREWAKE_DEFAULT_SECONDS),
        "ha_entity_filter": s.get("ha_entity_filter", ""),
        "app_password_set": bool(s.get("app_password_hash")),
        "aidot_username":           s.get("aidot_username", ""),
        "aidot_password_set":       bool(s.get("aidot_password")),
        "aidot_country":            s.get("aidot_country", "US"),
    }


@app.post("/api/settings")
async def save_settings_route(req: SettingsRequest):
    current = load_settings()
    public_url = current.get("public_url", "")
    if req.public_url is not None:
        candidate = req.public_url.strip()
        normalized = _valid_public_url(candidate)
        if candidate and not normalized:
            raise HTTPException(400, "Enter a valid http(s) Dashboard URL")
        public_url = normalized
    prewake_seconds = current.get("prewake_seconds", PREWAKE_DEFAULT_SECONDS)
    if req.prewake_seconds is not None:
        prewake_seconds = max(0, min(PREWAKE_MAX_SECONDS, req.prewake_seconds))
    updated = {
        **current,
        "ha_url":           req.ha_url,
        "ha_token":         req.ha_token if req.ha_token else current.get("ha_token", ""),
        "record_motion":    req.record_motion,
        "record_ding":      req.record_ding,
        "record_duration":  max(10, min(300, req.record_duration)),
        "retention_days":   max(0, req.retention_days),
        "notify_url":                req.notify_url,
        "public_url":                public_url,
        "notify_on_motion":          req.notify_on_motion,
        "notify_on_ding":            req.notify_on_ding,
        "notify_on_low_battery":     req.notify_on_low_battery,
        "low_battery_threshold":     max(1, min(100, req.low_battery_threshold)),
        "notify_on_connection_lost": req.notify_on_connection_lost,
        "prewake_seconds":           prewake_seconds,
        "ha_entity_filter":          req.ha_entity_filter,
    }
    lights_changed = False
    if req.aidot_username is not None:
        username = req.aidot_username.strip()
        lights_changed |= username != current.get("aidot_username", "")
        updated["aidot_username"] = username
    if req.aidot_password:
        updated["aidot_password"] = req.aidot_password
        lights_changed = True
    if req.aidot_country is not None:
        country = req.aidot_country.strip().upper() or "US"
        lights_changed |= country != current.get("aidot_country", "US")
        updated["aidot_country"] = country
    save_settings(updated)
    if prewake_seconds <= 0:
        for entry in list(_prewake_holds.values()):
            cancel_prewake(entry.device_id)
    if lights_changed:
        # Reconnect in the background: the AiDot cloud can take a few seconds.
        schedule(lights.reload())
    return {"success": True}


def ha_filter_terms() -> list[str]:
    """Substrings that mark a Home Assistant entity as interesting.

    Configurable because entity names are language-specific — the default list
    used to be hardcoded and included one German word from the author's own
    setup, which matched nothing for anyone else.
    """
    raw = load_settings().get("ha_entity_filter") or ""
    terms = [t.strip().lower() for t in raw.split(",") if t.strip()]
    return terms or ["ring", "doorbell"]


@app.get("/api/ha/entities")
async def get_ha_entities():
    settings = load_settings()
    if not settings.get("ha_url") or not settings.get("ha_token"):
        raise HTTPException(400, "Home Assistant not configured")
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(
                f"{settings['ha_url'].rstrip('/')}/api/states",
                headers={"Authorization": f"Bearer {settings['ha_token']}"},
            )
            if resp.status_code != 200:
                raise HTTPException(resp.status_code, "HA API error")
            terms = ha_filter_terms()
            return [
                e for e in resp.json()
                if any(term in e["entity_id"].lower()
                       or term in str(e.get("attributes", {})
                                       .get("friendly_name", "")).lower()
                       for term in terms)
            ]
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Could not reach Home Assistant: {e}")

# ── Recordings browser ────────────────────────────────────────────────────────

@app.get("/api/recordings")
async def get_recordings(device_id: str | None = None):
    if not VIDEO_PATH.exists():
        return []
    clips = []
    for device_dir in sorted(VIDEO_PATH.iterdir()):
        if not device_dir.is_dir():
            continue
        if device_id and device_dir.name != device_id:
            continue
        for clip in sorted(device_dir.glob("*.mp4"), reverse=True):
            stat = clip.stat()
            clips.append({
                "device_id": device_dir.name,
                "filename":  clip.name,
                "path":      f"{device_dir.name}/{clip.name}",
                "size":      stat.st_size,
                "created":   datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
                "kind":      "ding" if "_ding" in clip.stem else "motion",
            })
    return clips


def _clip_path(device_id: str, filename: str) -> Path:
    """Resolve a clip inside VIDEO_PATH, or raise. Only .mp4 files qualify."""
    for part in (device_id, filename):
        if (not part or part in (".", "..") or ".." in part
                or "/" in part or "\\" in part or part.startswith(".")):
            raise HTTPException(400, "Invalid path")
    clip_path = VIDEO_PATH / device_id / filename
    if clip_path.suffix != ".mp4" or not clip_path.is_file():
        raise HTTPException(404, "Clip not found")
    return clip_path


@app.get("/recordings/files/{device_id}/{filename}")
async def serve_recording(device_id: str, filename: str, request: Request):
    clip_path = _clip_path(device_id, filename)

    file_size = clip_path.stat().st_size
    range_header = request.headers.get("range")

    def make_iter(start: int = 0, end: int | None = None):
        chunk_size = 65536
        with open(clip_path, "rb") as f:
            f.seek(start)
            remaining = (end - start + 1) if end is not None else None
            while True:
                to_read = min(chunk_size, remaining) if remaining is not None else chunk_size
                chunk = f.read(to_read)
                if not chunk:
                    break
                yield chunk
                if remaining is not None:
                    remaining -= len(chunk)
                    if remaining <= 0:
                        break

    if range_header:
        # Support Range requests for video scrubbing
        match = re.match(r"bytes=(\d+)-(\d*)", range_header)
        if match:
            start = int(match.group(1))
            end = int(match.group(2)) if match.group(2) else file_size - 1
            end = min(end, file_size - 1)
            if start >= file_size or start > end:
                # Unsatisfiable: a negative length used to reach f.read() and 500.
                return Response(status_code=416,
                                headers={"Content-Range": f"bytes */{file_size}"})
            return StreamingResponse(
                make_iter(start, end),
                status_code=206,
                media_type="video/mp4",
                headers={
                    "Content-Range":  f"bytes {start}-{end}/{file_size}",
                    "Content-Length": str(end - start + 1),
                    "Accept-Ranges":  "bytes",
                },
            )

    return StreamingResponse(
        make_iter(),
        media_type="video/mp4",
        headers={
            "Content-Length":      str(file_size),
            "Accept-Ranges":       "bytes",
            "Content-Disposition": f'inline; filename="{filename}"',
        },
    )


@app.delete("/api/recordings/{device_id}/{filename}")
async def delete_recording(device_id: str, filename: str):
    # Same rules as serving: this used to delete any file in a camera folder.
    _clip_path(device_id, filename).unlink()
    return {"success": True}

# ── MJPEG streaming via ffmpeg ────────────────────────────────────────────────

async def _get_device_id(stream_name: str) -> str | None:
    # go2rtc.yaml first: producers is empty unless the stream is already being
    # viewed, which is exactly when the MJPEG fallback is needed.
    device_id = go2rtc_streams().get(stream_name)
    if device_id:
        return device_id
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            resp = await client.get(f"{GO2RTC_URL}/api/streams")
            streams = resp.json()
            for p in streams.get(stream_name, {}).get("producers", []):
                m = re.search(r"/([^/]+)_live", p.get("url", ""))
                if m:
                    return m.group(1)
    except Exception:
        pass
    return None


@app.get("/stream/{stream_name}")
async def stream_mjpeg(stream_name: str):
    device_id = await _get_device_id(stream_name)
    if not device_id:
        raise HTTPException(404, f"No RTSP source found for stream '{stream_name}'")

    src = rtsp_url(device_id)

    async def generate():
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg",
            "-loglevel", "error",
            "-rtsp_transport", "tcp",
            # Socket timeout, which also bounds the wait for DESCRIBE: a
            # waking battery camera needs well over 20 s.
            "-timeout", str(int(STREAM_WAKE_TIMEOUT * 1_000_000)),
            "-i", src,
            "-an",
            "-f", "mpjpeg",
            "-q:v", "5",
            "-r", "15",
            "pipe:1",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            while True:
                chunk = await proc.stdout.read(4096)
                if not chunk:
                    break
                yield chunk
        finally:
            try:
                proc.kill()
            except Exception:
                pass
            await proc.wait()

    return StreamingResponse(
        generate(),
        media_type="multipart/x-mixed-replace; boundary=ffmpeg",
    )

# ── go2rtc HTTP proxy ─────────────────────────────────────────────────────────

@app.get("/proxy/go2rtc/{path:path}")
async def proxy_go2rtc(request: Request, path: str):
    # The frontend only loads go2rtc's player script through here. Forwarding
    # arbitrary methods and paths exposed go2rtc's whole REST API — including
    # POST /api/streams, which can register exec: sources — and /api/config,
    # which contains the RTSP credentials.
    if not re.fullmatch(r"[A-Za-z0-9_\-]+\.js", path):
        raise HTTPException(404, "Not found")
    url = f"{GO2RTC_URL}/{path}"
    params = dict(request.query_params)
    forward_headers = {
        k: v for k, v in request.headers.items()
        if k.lower() not in ("host", "content-length", "cookie", "authorization")
    }
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.request(
                method="GET",
                url=url,
                params=params,
                headers=forward_headers,
            )
        skip = {"transfer-encoding", "connection", "keep-alive"}
        headers = {k: v for k, v in resp.headers.items() if k.lower() not in skip}
        return Response(content=resp.content, status_code=resp.status_code, headers=headers)
    except Exception as e:
        raise HTTPException(502, f"go2rtc unreachable: {e}")

# ── go2rtc WebSocket proxy (WebRTC video streams) ─────────────────────────────

def _split_host(host_header: str) -> str:
    """'nas:8080' → 'nas', '[fe80::1]:8080' → 'fe80::1'."""
    host = host_header.strip()
    if host.startswith("["):
        return host[1:].split("]", 1)[0]
    if host.count(":") == 1:
        return host.split(":", 1)[0]
    return host


def webrtc_candidates(host_header: str) -> list[str]:
    """ICE candidates pointing at go2rtc's published WebRTC port.

    go2rtc runs on a Docker bridge network and only knows its container IP and,
    via STUN, the public IP — neither of which a browser on the LAN can use. So
    WebRTC never connected: the player fell back to MSE, which macOS/Safari's
    hardware decoder rejects for Ring's H.264 after a second ("played briefly,
    then error"). The browser already told us how it reaches this machine, and
    the compose file publishes 8555 on that same machine.
    """
    host = WEBRTC_CANDIDATE_HOST or _split_host(host_header)
    if not host:
        return []
    try:
        socket.inet_pton(socket.AF_INET6 if ":" in host else socket.AF_INET, host)
        addresses = [host]
    except OSError:
        try:
            infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
            addresses = list(dict.fromkeys(i[4][0] for i in infos))
        except OSError:
            # mDNS names do not resolve inside a container, but browsers resolve
            # .local candidates themselves.
            addresses = [host] if host.endswith(".local") else []
            if not addresses:
                print(f"WebRTC: cannot resolve '{host}' — set WEBRTC_CANDIDATE_HOST")

    candidates = []
    for n, address in enumerate(addresses):
        candidates.append(
            f"candidate:ro{n}u 1 udp 2130706431 {address} {WEBRTC_PORT} typ host")
        candidates.append(
            f"candidate:ro{n}t 1 tcp 1518280447 {address} {WEBRTC_PORT} typ host tcptype passive")
    return candidates


# How long a viewer may wait for a camera to wake up. Battery doorbells were
# measured at up to ~26 s from request to first frame.
STREAM_WAKE_TIMEOUT = float(os.getenv("STREAM_WAKE_TIMEOUT", "60"))


class RtspHold:
    """A DESCRIBE-only RTSP session on ring-mqtt that wakes a camera and keeps
    its stream running while someone watches.

    go2rtc answers its own RTSP requests within a fixed 5 s (`Timeout` in
    go2rtc's pkg/rtsp/conn.go; `#timeout=` only covers dialing and data), but
    ring-mqtt answers DESCRIBE only once the camera delivers video. A battery
    doorbell that takes 20 s or more to wake was therefore never streamable:
    go2rtc gave up, ring-mqtt stopped the half-started stream for lack of
    viewers, and every retry started from scratch.

    ring-mqtt's RTSP server counts a client as a viewer from DESCRIBE until the
    connection closes. So this waits for the DESCRIBE answer without go2rtc's
    limit, then keeps the connection open — answering the server's 5 s idle
    deadline with OPTIONS — until the viewer leaves. If this process dies, the
    socket closes and the stream ends with it; nothing can be left running the
    way ring-mqtt's own 24 h "stream ON" keepalive could.
    """

    KEEPALIVE_INTERVAL = 2.0

    def __init__(self, device_id: str):
        self.device_id = device_id
        self._writer: asyncio.StreamWriter | None = None
        self._tasks: list[asyncio.Task] = []

    def _request(self, method: str, url: str, cseq: int, auth: str) -> bytes:
        extra = "Accept: application/sdp\r\n" if method == "DESCRIBE" else ""
        return (f"{method} {url} RTSP/1.0\r\nCSeq: {cseq}\r\n"
                f"User-Agent: {USER_AGENT}\r\n{extra}{auth}\r\n").encode()

    async def open(self) -> bool:
        """True once the camera's stream is up; False if it could not be woken."""
        parts = urlsplit(rtsp_url(self.device_id))
        host, port = parts.hostname or RTSP_HOST, parts.port or 554
        url = f"rtsp://{host}:{port}{parts.path}"
        auth = ""
        if parts.username or parts.password:
            pair = f"{unquote(parts.username or '')}:{unquote(parts.password or '')}"
            auth = f"Authorization: Basic {base64.b64encode(pair.encode()).decode()}\r\n"

        started = time.monotonic()
        try:
            reader, self._writer = await asyncio.wait_for(
                asyncio.open_connection(host, port), 5)
            self._writer.write(self._request("DESCRIBE", url, 1, auth))
            await self._writer.drain()
            status = await asyncio.wait_for(reader.readline(), STREAM_WAKE_TIMEOUT)
        except Exception as e:
            print(f"Stream wake-up for {self.device_id} failed: {e!r}")
            self.close()
            return False

        if not status.startswith(b"RTSP/1.0 200"):
            print(f"Stream wake-up for {self.device_id}: "
                  f"{status.decode(errors='replace').strip() or 'no answer'}")
            self.close()
            return False

        print(f"Camera {self.device_id} awake after {time.monotonic() - started:.1f}s")
        self._tasks = [asyncio.create_task(self._drain(reader)),
                       asyncio.create_task(self._keepalive(url, auth))]
        return True

    async def _drain(self, reader: asyncio.StreamReader) -> None:
        # The SDP body and OPTIONS replies are of no interest; reading them
        # just keeps the server from blocking on a full socket.
        try:
            while await reader.read(65536):
                pass
        except Exception:
            pass

    async def _keepalive(self, url: str, auth: str) -> None:
        cseq = 2
        try:
            while self._writer is not None:
                await asyncio.sleep(self.KEEPALIVE_INTERVAL)
                self._writer.write(self._request("OPTIONS", url, cseq, auth))
                await self._writer.drain()
                cseq += 1
        except Exception:
            pass

    def close(self) -> None:
        for task in self._tasks:
            task.cancel()
        self._tasks = []
        if self._writer is not None:
            try:
                self._writer.close()
            except Exception:
                pass
            self._writer = None


class PreWake:
    """Hold a camera awake for a short time after a motion or doorbell alert.

    Opening the RTSP hold wakes the camera and starts ring-mqtt's live stream.
    Keeping it open for a few seconds means a tap on the dashboard in that
    window finds the camera already awake, so the first frame arrives fast.
    """

    def __init__(self, device_id: str, seconds: int):
        self.device_id = device_id
        self.seconds = seconds
        self.started: float | None = None
        self.until: float | None = None
        self.cap_seconds = max(seconds, PREWAKE_HARD_MAX_SECONDS)
        self.awake = False
        self.hold = RtspHold(device_id)
        self.task: asyncio.Task | None = None

    def extend(self, seconds: int) -> None:
        self.seconds = seconds
        if self.started is not None and self.until is not None:
            self.until = min(
                max(self.until, time.monotonic() + seconds),
                self.started + self.cap_seconds,
            )

    async def run(self) -> None:
        try:
            if not await self.hold.open():
                return
            self.awake = True
            self.started = time.monotonic()
            self.cap_seconds = max(self.seconds, PREWAKE_HARD_MAX_SECONDS)
            self.until = self.started + self.seconds
            print(f"Pre-wake holding camera {self.device_id} for {self.seconds}s")
            while True:
                remaining = self.until - time.monotonic()
                if remaining <= 0:
                    break
                await asyncio.sleep(remaining)
        except asyncio.CancelledError:
            pass
        finally:
            self.hold.close()
            if _prewake_holds.get(self.device_id) is self:
                del _prewake_holds[self.device_id]
            if self.awake:
                print(f"Pre-wake ended for camera {self.device_id}")


_prewake_holds: dict[str, PreWake] = {}


async def prewake_camera(device_id: str, extend_only: bool = False) -> None:
    """Start or extend a short wake-up hold after an alert for device_id."""
    settings = load_settings()
    try:
        seconds = int(settings.get("prewake_seconds", PREWAKE_DEFAULT_SECONDS))
    except (TypeError, ValueError):
        seconds = PREWAKE_DEFAULT_SECONDS
    seconds = max(0, min(PREWAKE_MAX_SECONDS, seconds))
    if seconds <= 0:
        return
    if device_id in set(settings.get("disabled_cameras") or []):
        return
    if device_id not in go2rtc_streams().values():
        return
    existing = _prewake_holds.get(device_id)
    if existing is not None and existing.task and not existing.task.done():
        existing.extend(seconds)
        return
    if extend_only:
        return
    entry = PreWake(device_id, seconds)
    _prewake_holds[device_id] = entry
    entry.task = asyncio.create_task(entry.run())
    entry.task.add_done_callback(_log_task_error)


def cancel_prewake(device_id: str) -> None:
    entry = _prewake_holds.pop(device_id, None)
    if entry is not None:
        if entry.task and not entry.task.done():
            entry.task.cancel()
        entry.hold.close()


@app.websocket("/ws/video")
async def video_proxy(websocket: WebSocket, src: str):
    if not request_is_authorized(websocket.cookies):
        await websocket.close(code=1008, reason="Not authenticated")
        return
    await websocket.accept()
    host_header = (websocket.headers.get("x-forwarded-host", "").split(",")[0]
                   or websocket.headers.get("host", ""))
    # Encoded: a raw "&" or "#" in src would inject extra upstream parameters.
    upstream_url = f"{GO2RTC_WS}/api/ws?src={quote(src, safe='')}"

    # The browser's messages are queued, not forwarded directly: its offer
    # arrives at once, but go2rtc may only be asked once the camera is awake.
    # Reading continuously also notices a viewer who leaves while waiting.
    inbox: asyncio.Queue = asyncio.Queue()

    async def read_client():
        try:
            while True:
                message = await websocket.receive()
                if message["type"] == "websocket.disconnect":
                    break
                await inbox.put(message)
        except Exception:
            pass
        finally:
            inbox.put_nowait(None)

    reader_task = asyncio.create_task(read_client())
    device_id = go2rtc_streams().get(src)
    hold = RtspHold(device_id) if device_id else None
    try:
        if hold is not None:
            waking = asyncio.create_task(hold.open())
            await asyncio.wait({waking, reader_task}, return_when=asyncio.FIRST_COMPLETED)
            if not waking.done():
                # The viewer left before the camera woke: stop waking it.
                waking.cancel()
                await asyncio.gather(waking, return_exceptions=True)
                return
            # Not awake within the limit: still try go2rtc, which reports the
            # error to the player instead of leaving it waiting silently.

        async with ws_lib.connect(upstream_url) as upstream:
            async def to_upstream():
                # go2rtc's signaling is JSON *text* frames. Forward whatever
                # frame type actually arrives — iter_bytes() used to raise on
                # text and silently drop the browser's WebRTC offer.
                try:
                    while (message := await inbox.get()) is not None:
                        if message.get("text") is not None:
                            await upstream.send(message["text"])
                        elif message.get("bytes") is not None:
                            await upstream.send(message["bytes"])
                except Exception:
                    pass

            async def to_client():
                try:
                    async for message in upstream:
                        if isinstance(message, bytes):
                            await websocket.send_bytes(message)
                            continue
                        await websocket.send_text(message)
                        # Candidates are only accepted once the answer is set,
                        # so they follow it directly.
                        if '"webrtc/answer"' in message:
                            for candidate in await asyncio.to_thread(
                                    webrtc_candidates, host_header):
                                await websocket.send_text(json.dumps(
                                    {"type": "webrtc/candidate", "value": candidate}))
                except Exception:
                    pass

            # Whichever side ends first ends the session. gather() waited for
            # both: once WebRTC is up go2rtc sends nothing more over this
            # socket, so after the browser left, to_client() blocked forever,
            # the go2rtc consumer stayed open and so did the Ring livestream —
            # draining the doorbell's battery with nobody watching.
            tasks = [asyncio.create_task(to_upstream()),
                     asyncio.create_task(to_client())]
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
    except Exception as e:
        print(f"Video proxy error ({src}): {e}")
    finally:
        reader_task.cancel()
        if hold is not None:
            hold.close()
        try:
            await websocket.close()
        except Exception:
            pass

# ── Events WebSocket ──────────────────────────────────────────────────────────

@app.websocket("/ws/events")
async def events_ws(websocket: WebSocket):
    if not request_is_authorized(websocket.cookies):
        await websocket.close(code=1008, reason="Not authenticated")
        return
    await websocket.accept()
    ws_clients.add(websocket)
    await websocket.send_json({"type": "history", "data": events})
    await websocket.send_json({"type": "device_states", "data": device_states})
    await websocket.send_json({"type": "lights", "data": lights.snapshot()})
    try:
        while True:
            await websocket.receive_text()  # keep-alive
    except (WebSocketDisconnect, Exception):
        pass
    finally:
        ws_clients.discard(websocket)

# ── Static files ──────────────────────────────────────────────────────────────

# Built by the Docker image at /app/static. Absent when running the backend
# directly for development, where vite serves the frontend on :5173 and proxies
# the API here — mounting unconditionally would crash startup.
STATIC_DIR = Path(os.getenv("STATIC_DIR", "static"))


class FrontendFiles(StaticFiles):
    """Static files with cache headers that survive an update.

    Without Cache-Control, browsers cached index.html heuristically, so after
    an update they kept loading the previous UI — or a blank page once the old
    hashed bundle it referenced was gone. index.html is now revalidated on
    every load (cheap, thanks to the ETag); the hashed bundles under assets/
    never change and may be cached for good.
    """

    async def get_response(self, path: str, scope):
        response = await super().get_response(path, scope)
        # StaticFiles returns OS-native separators; match URL paths instead.
        normalized = path.replace("\\", "/")
        if normalized == "manifest.webmanifest":
            response.headers["Content-Type"] = "application/manifest+json"
        if normalized.startswith("assets/"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        else:
            response.headers["Cache-Control"] = "no-cache"
        return response


if STATIC_DIR.is_dir():
    app.mount("/", FrontendFiles(directory=str(STATIC_DIR), html=True), name="static")
else:
    print(f"No static directory at '{STATIC_DIR}' — serving API only")
