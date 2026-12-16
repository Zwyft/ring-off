"""Browser Web Push notifications: VAPID keys, subscriptions and delivery.

Self-hosted Web Push needs no external notification service. The server VAPID
key and the browser subscriptions live next to settings.json, and pywebpush
signs and sends each alert. ntfy.sh and Gotify delivery stays in main.py; this
module only handles the browser push channel.

Nothing here touches the network at import time. main.py creates one
WebPushService and drives it from settings routes and alert events.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote, urlsplit

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from pywebpush import WebPushException, webpush

RING_OFF_VAPID_SUBJECT = (os.getenv("VAPID_SUBJECT", "").strip()
                         or "https://github.com")
PUSH_MAX_SUBSCRIPTIONS = 30
PUSH_TTL_SECONDS = 3600

_PUSH_KEY_PATTERN = re.compile(r"^[A-Za-z0-9_\-+/]+={0,2}$")


class SubscriptionLimitError(ValueError):
    """Adding another browser would exceed the subscription limit."""


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def camera_stream_for_device(device_id: str, streams: dict[str, str]) -> str | None:
    """Return the go2rtc stream name mapped to a camera device."""
    for stream, mapped in streams.items():
        if mapped == device_id:
            return stream
    return None


def camera_live_url(camera_ref: str | None) -> str:
    """Deep link that opens a camera's live view in the dashboard."""
    if not camera_ref:
        return "/"
    return f"/?camera={quote(camera_ref, safe='')}&live=1"


def normalize_subscription(value: Any) -> dict | None:
    """Return a clean subscription dict, or None when any part is invalid."""
    if not isinstance(value, dict):
        return None
    endpoint = str(value.get("endpoint") or "").strip()
    keys = value.get("keys")
    if not endpoint or len(endpoint) > 2048 or not isinstance(keys, dict):
        return None
    try:
        parsed = urlsplit(endpoint)
        parsed.port
    except ValueError:
        return None
    if (parsed.scheme != "https" or not parsed.hostname
            or parsed.username or parsed.password):
        return None
    p256dh = str(keys.get("p256dh") or "").strip()
    auth = str(keys.get("auth") or "").strip()
    if not (40 <= len(p256dh) <= 200 and 8 <= len(auth) <= 100):
        return None
    if not (_PUSH_KEY_PATTERN.fullmatch(p256dh) and _PUSH_KEY_PATTERN.fullmatch(auth)):
        return None
    expiration = value.get("expirationTime")
    if not isinstance(expiration, (int, float)) or isinstance(expiration, bool):
        expiration = None
    return {
        "endpoint": endpoint,
        "expirationTime": expiration,
        "keys": {"p256dh": p256dh, "auth": auth},
    }


def _send_one(subscription: dict, payload: dict, key_path: Path,
              vapid_subject: str, ttl_seconds: int,
              send: Callable[..., Any]) -> tuple[bool, int | None]:
    try:
        send(
            subscription_info=subscription,
            data=json.dumps(payload, separators=(",", ":")),
            vapid_private_key=str(key_path),
            vapid_claims={"sub": vapid_subject},
            ttl=ttl_seconds,
            timeout=10,
        )
        return True, None
    except WebPushException as err:
        status = getattr(getattr(err, "response", None), "status_code", None)
        return False, status if isinstance(status, int) else None
    except Exception:
        return False, None


class WebPushService:
    """Owns browser push storage, the VAPID key and delivery.

    Every dependency is a callable, so main.py supplies its live configuration
    and tests can redirect paths or patch delivery without reloading this
    module.
    """

    def __init__(
        self,
        settings_file: Callable[[], Path],
        atomic_write: Callable[[Path, str], None],
        get_webpush: Callable[[], Callable[..., Any]],
        *,
        get_vapid_subject: Callable[[], str],
        get_ttl_seconds: Callable[[], int],
        get_max_subscriptions: Callable[[], int],
    ) -> None:
        self._settings_file = settings_file
        self._atomic_write = atomic_write
        self._get_webpush = get_webpush
        self._get_vapid_subject = get_vapid_subject
        self._get_ttl_seconds = get_ttl_seconds
        self._get_max_subscriptions = get_max_subscriptions
        self._lock = threading.Lock()
        self._vapid_lock = threading.Lock()

    @property
    def lock(self) -> threading.Lock:
        """Lock for atomic subscription updates; tests use this hook too."""
        return self._lock

    def subscriptions_path(self) -> Path:
        """Browser push subscriptions next to settings.json."""
        return Path(os.getenv(
            "PUSH_SUBSCRIPTIONS_FILE",
            str(self._settings_file().parent / "push_subscriptions.json")))

    def vapid_private_key_path(self) -> Path:
        """Server VAPID key next to settings.json; generated on first use."""
        return Path(os.getenv(
            "VAPID_PRIVATE_KEY_FILE",
            str(self._settings_file().parent / "vapid-private.pem")))

    def load_subscriptions(self) -> list[dict]:
        """Read stored browser push subscriptions; bad entries are ignored."""
        try:
            stored = json.loads(self.subscriptions_path().read_text())
        except (OSError, ValueError):
            return []
        if not isinstance(stored, list):
            return []
        cleaned: list[dict] = []
        seen: set[str] = set()
        for item in stored:
            sub = normalize_subscription(item)
            if sub is not None and sub["endpoint"] not in seen:
                seen.add(sub["endpoint"])
                cleaned.append(sub)
        return cleaned

    def write_subscriptions(self, subscriptions: list[dict]) -> None:
        """Write subscriptions; callers hold `lock` for read-modify-write."""
        path = self.subscriptions_path()
        self._atomic_write(path, json.dumps(subscriptions, indent=2))
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass

    def add_subscription(self, subscription: dict) -> int:
        """Store one subscription, replacing any entry with the same endpoint."""
        with self._lock:
            current = self.load_subscriptions()
            updated = [s for s in current
                       if s["endpoint"] != subscription["endpoint"]]
            if len(updated) >= self._get_max_subscriptions():
                raise SubscriptionLimitError("Too many subscribed devices")
            updated.append(subscription)
            self.write_subscriptions(updated)
        return len(updated)

    def remove_subscription(self, endpoint: str) -> int:
        """Remove a subscription by endpoint and return the remaining count."""
        with self._lock:
            current = self.load_subscriptions()
            updated = [s for s in current if s["endpoint"] != endpoint]
            if len(updated) != len(current):
                self.write_subscriptions(updated)
        return len(updated)

    def clear_subscriptions(self) -> None:
        """Remove every subscription, e.g. after the dashboard password changes."""
        with self._lock:
            try:
                self.subscriptions_path().unlink()
            except FileNotFoundError:
                pass
            except OSError as err:
                print(f"Could not clear browser push subscriptions: {err}")

    def _load_or_create_vapid_private_key(self):
        """Return (path, key) for the server's VAPID key; create it on first use."""
        path = self.vapid_private_key_path()
        with self._vapid_lock:
            try:
                pem = path.read_bytes()
            except FileNotFoundError:
                key = ec.generate_private_key(ec.SECP256R1())
                pem = key.private_bytes(
                    serialization.Encoding.PEM,
                    serialization.PrivateFormat.PKCS8,
                    serialization.NoEncryption(),
                )
                self._atomic_write(path, pem.decode())
                try:
                    os.chmod(path, 0o600)
                except OSError:
                    pass
            else:
                key = serialization.load_pem_private_key(pem, password=None)
                if (not isinstance(key, ec.EllipticCurvePrivateKey)
                        or not isinstance(key.curve, ec.SECP256R1)):
                    raise ValueError("VAPID key must be a P-256 private key")
            return path, key

    def public_key(self) -> str:
        """Base64url uncompressed P-256 public key for applicationServerKey."""
        _, key = self._load_or_create_vapid_private_key()
        raw = key.public_key().public_bytes(
            serialization.Encoding.X962,
            serialization.PublicFormat.UncompressedPoint,
        )
        return _b64url_encode(raw)

    async def send_web_push(self, title: str, body: str, *, url: str = "/",
                            kind: str = "alert",
                            tag: str | None = None) -> tuple[int, int]:
        """Send one browser push to every subscribed device.

        Returns (sent, failed). Expired subscriptions (HTTP 404/410) are removed
        so a phone that uninstalled the app stops receiving attempts. Endpoints
        are treated as secrets and are never printed.
        """
        subscriptions = self.load_subscriptions()
        if not subscriptions:
            return 0, 0
        try:
            key_path, _ = self._load_or_create_vapid_private_key()
        except Exception as err:
            print(f"Web push unavailable: {err}")
            return 0, len(subscriptions)
        payload = {
            "title": title,
            "body": body,
            "url": url,
            "kind": kind,
            "icon": "/icons/icon-192.png",
            "badge": "/icons/icon-192.png",
            "timestamp": int(time.time() * 1000),
        }
        if tag:
            payload["tag"] = tag
        send = self._get_webpush()
        vapid_subject = self._get_vapid_subject()
        ttl_seconds = self._get_ttl_seconds()
        results = await asyncio.gather(*(
            asyncio.to_thread(_send_one, sub, payload, key_path,
                              vapid_subject, ttl_seconds, send)
            for sub in subscriptions
        ))
        sent = sum(1 for ok, _ in results if ok)
        failed = len(subscriptions) - sent
        dead = {sub["endpoint"]
                for sub, (ok, status) in zip(subscriptions, results)
                if not ok and status in (404, 410)}
        if dead:
            try:
                with self._lock:
                    current = self.load_subscriptions()
                    remaining = [s for s in current if s["endpoint"] not in dead]
                    if len(remaining) != len(current):
                        self.write_subscriptions(remaining)
            except OSError as err:
                print(f"Could not remove expired web push subscriptions: {err}")
        if failed:
            reasons = ", ".join(dict.fromkeys(
                "network error" if status is None else f"HTTP {status}"
                for ok, status in results if not ok
            ))
            print(f"Web push failed for {failed} subscription(s): {reasons}")
        return sent, failed
