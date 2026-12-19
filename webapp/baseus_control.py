"""Baseus camera controls for the Ring Off control tab.

Two transports are used, matching the official Baseus app:

- PTZ, calibration, aim and push-to-talk go through the camera bridge over a
  token-protected HTTP API. The bridge forwards them to the hub's Unix socket,
  which sends them over the one live P2P session the camera allows.
- Settings (night vision, spotlight, siren, volumes, detection, tracking,
  auto-response) go over the account's Baseus MQTT broker. Every write waits
  for the device's reply and updates the cached state from what it reports.

No secrets are logged. The cloud password and MQTT credentials stay in memory.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

import httpx

BASEUS_ENV_FILE = Path(os.getenv("BASEUS_ENV_FILE", "/baseus/.env"))
BASEUS_CONTROL_URL_DEFAULT = "http://host.docker.internal:18097"
WAKE_FRESH = 45.0
WAKE_WAIT = 15.0
REPLY_TIMEOUT = 30.0
CONNECT_TIMEOUT = 20.0
MQTT_RETRY_MIN = 5.0
MQTT_RETRY_MAX = 60.0
SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


class ControlError(RuntimeError):
    """Base class for errors whose message is safe to show."""


class ControlUnavailable(ControlError):
    """The Baseus control link (MQTT or bridge) is not available."""


class ControlNotApplied(ControlError):
    """The device rejected the write or did not answer."""


class CameraNotFound(ControlError):
    """The requested camera slug is not in the discovered list."""


class BridgeError(ControlError):
    """The bridge HTTP API refused a request."""

    def __init__(self, status: int, code: str, message: str = ""):
        super().__init__(message or code)
        self.status = status
        self.code = code
        self.message = message


def _read_env_file(path: Path) -> dict[str, str]:
    try:
        lines = path.read_text().splitlines()
    except OSError:
        return {}
    values: dict[str, str] = {}
    for line in lines:
        if not line or line.lstrip().startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def _env_value(name: str, default: str = "") -> str:
    value = (os.getenv(name) or "").strip()
    if value:
        return value
    return (_read_env_file(BASEUS_ENV_FILE).get(name) or "").strip() or default


def bridge_config() -> tuple[str, str]:
    """Return (base URL, bearer token) for the bridge control API."""
    url = _env_value("BASEUS_CONTROL_URL", BASEUS_CONTROL_URL_DEFAULT).rstrip("/")
    token = _env_value("BASEUS_CONTROL_TOKEN")
    return url, token


def pcm16le_to_alaw(data: bytes) -> bytes:
    """Convert signed little-endian PCM16 to G.711 A-law (16 kHz mono)."""
    if len(data) % 2:
        data = data[:-1]
    out = bytearray(len(data) // 2)
    for i in range(len(out)):
        sample = int.from_bytes(data[2 * i:2 * i + 2], "little", signed=True)
        out[i] = _alaw_encode_sample(sample)
    return bytes(out)


def _alaw_encode_sample(sample: int) -> int:
    """One standard G.711 A-law codeword from a signed 16-bit sample."""
    mask = 0xD5 if sample >= 0 else 0x55
    if sample < 0:
        sample = -sample - 1
    sample = min(sample, 0x7FFF)
    if sample < 256:
        aval = sample >> 4
    else:
        segment = (sample >> 8).bit_length()
        aval = (segment << 4) | ((sample >> (segment + 3)) & 0x0F)
    return aval ^ mask


def stream_name(slug: str) -> str:
    return "baseus_" + re.sub(r"[^a-z0-9]+", "_", slug.lower()).strip("_")


def _as_int(value: Any, default: int | None = None) -> int | None:
    if isinstance(value, bool):
        return int(value)
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _as_bool(value: Any, default: bool = False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        text = value.strip().lower()
        if text in ("1", "true", "yes", "on"):
            return True
        if text in ("0", "false", "no", "off", ""):
            return False
    return default


def _clamp(value: Any, low: int, high: int, *, name: str) -> int:
    number = _as_int(value)
    if number is None or number < low or number > high:
        raise ValueError(f"{name} must be between {low} and {high}")
    return number


def _require_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be true or false")
    return value


def _pir_from_state(state: dict) -> dict:
    pir = state.get("PIR")
    if isinstance(pir, dict):
        return pir
    entries = state.get("PIRList")
    if isinstance(entries, list):
        for item in entries:
            if (isinstance(item, dict) and isinstance(item.get("PIR"), dict)
                    and _as_int(item.get("channel"), 0) == 0):
                return item["PIR"]
        for item in entries:
            if isinstance(item, dict) and isinstance(item.get("PIR"), dict):
                return item["PIR"]
    return {}


def _auto_respond_from_state(state: dict) -> dict:
    legacy = state.get("autoRespond")
    if isinstance(legacy, dict):
        return legacy
    modern = state.get("autoResponse")
    if isinstance(modern, dict):
        return {
            "auto_respond_switch": modern.get("auto_response_switch", 0),
            "auto_respond_voice": modern.get("auto_response_voice", 0),
            "auto_respond_week": modern.get("auto_response_week", 0),
            "auto_respond_from": 32400,
            "auto_respond_to": 75600,
        }
    return {}


def settings_from_state(state: dict) -> dict:
    """Normalized settings for the dashboard UI."""
    pir = _pir_from_state(state)
    auto = _auto_respond_from_state(state)
    timed = state.get("TimedCruise") if isinstance(state.get("TimedCruise"), dict) else {}
    vision = state.get("vision_state")
    return {
        "camera_on": _as_bool(state.get("camera_on"), True),
        "night_vision": _as_int(state.get("NightVisionMode"), 0),
        "spotlight": _as_int(vision, 0) == 5,
        "spotlight_brightness": _as_int(
            state.get("SpotlightBrightness", state.get("spotlight_bri")), 50) or 50,
        "siren": _as_bool(state.get("alert_voice"), False),
        "speaker_volume": _as_int(state.get("speaker_vol"), 80),
        "prompt_volume": _as_int(state.get("prompt_vol"), 90),
        "mic_status": _as_bool(state.get("mic_status"), True),
        "record_audio": _as_bool(state.get("record_audio_swi"), True),
        "status_light": _as_bool(state.get("light_status"), True),
        "motion_detection": _as_bool(pir.get("pir_state"), True),
        "motion_sensitivity": _as_int(pir.get("pir_sen"), 78),
        "hdr": _as_bool(state.get("high_dyna_range"), False),
        "video_quality": _as_int(state.get("video_quality"), 1),
        "package_detection": _as_bool(state.get("package_detection_switch"), False),
        "face_detection": _as_bool(state.get("FaceSwitch"), False),
        "human_tracking": _as_bool(state.get("HumanTracking"), False),
        "stitching": _as_bool(state.get("StitchingMode"), True),
        "scheduled_cruise": _as_bool(state.get("ScheduledCruise"), False),
        "timed_cruise": {
            "mode": _as_int(timed.get("mode"), 0),
            "enable": _as_bool(timed.get("enable"), False),
            "cruise_interval_hours": _as_int(timed.get("cruise_interval_hours"), 1),
        },
        "auto_respond": {
            "switch": _as_bool(auto.get("auto_respond_switch"), False),
            "from": _as_int(auto.get("auto_respond_from"), 32400),
            "to": _as_int(auto.get("auto_respond_to"), 75600),
            "voice": _as_int(auto.get("auto_respond_voice"), 0),
            "week": _as_int(auto.get("auto_respond_week"), 0),
        },
    }


def _merge_state(state: dict, payload: dict) -> None:
    for key, value in payload.items():
        if key == "vision_state":
            state["vision_state"] = value
        elif key == "spotlight_bri":
            state["SpotlightBrightness"] = value
        elif key == "alert_voice":
            state["alert_voice"] = value
        elif key == "PIR" and isinstance(value, dict):
            pir = dict(_pir_from_state(state))
            pir.update(value)
            state["PIR"] = pir
            entries = state.get("PIRList")
            if isinstance(entries, list):
                for item in entries:
                    if isinstance(item, dict) and isinstance(item.get("PIR"), dict):
                        item["PIR"] = dict(pir)
        elif key == "autoRespond" and isinstance(value, dict):
            current = _auto_respond_from_state(state)
            merged = dict(current)
            merged.update(value)
            state["autoRespond"] = merged
        elif key in ("autoResponse", "TimedCruise") and isinstance(value, dict):
            current = state.get(key)
            merged = dict(current) if isinstance(current, dict) else {}
            merged.update(value)
            state[key] = merged
        else:
            state[key] = value


def build_setting_payload(state: dict, key: str, value: Any) -> tuple[dict, str]:
    """Return (payload, action_id) for one dashboard setting write."""
    if key == "camera_on":
        return {"camera_on": int(_require_bool(value, key))}, ""
    if key == "night_vision":
        return {"NightVisionMode": _clamp(value, 0, 2, name=key)}, ""
    if key == "spotlight":
        on = _require_bool(value, key)
        brightness = _as_int(state.get("SpotlightBrightness",
                                       state.get("spotlight_bri")), 50) or 50
        brightness = max(1, min(100, brightness))
        return {"vision_state": 5 if on else 6,
                "spotlight_bri": brightness}, "VisualSwitch"
    if key == "spotlight_brightness":
        return {"SpotlightBrightness": _clamp(value, 1, 100, name=key)}, ""
    if key == "siren":
        return {"alert_voice": int(_require_bool(value, key))}, ""
    if key == "speaker_volume":
        return {"speaker_vol": _clamp(value, 0, 100, name=key)}, ""
    if key == "prompt_volume":
        return {"prompt_vol": _clamp(value, 0, 100, name=key)}, ""
    if key == "mic_status":
        return {"mic_status": int(_require_bool(value, key))}, ""
    if key == "record_audio":
        return {"record_audio_swi": int(_require_bool(value, key))}, ""
    if key == "status_light":
        return {"light_status": int(_require_bool(value, key))}, ""
    if key == "hdr":
        return {"high_dyna_range": int(_require_bool(value, key))}, ""
    if key == "video_quality":
        return {"video_quality": _clamp(value, 0, 3, name=key)}, ""
    if key == "package_detection":
        return {"package_detection_switch": int(_require_bool(value, key))}, ""
    if key == "face_detection":
        return {"FaceSwitch": int(_require_bool(value, key))}, ""
    if key == "human_tracking":
        return {"HumanTracking": int(_require_bool(value, key))}, ""
    if key == "stitching":
        return {"StitchingMode": int(_require_bool(value, key))}, ""
    if key == "scheduled_cruise":
        return {"ScheduledCruise": int(_require_bool(value, key))}, ""
    if key in ("motion_detection", "motion_sensitivity"):
        pir = dict(_pir_from_state(state))
        if key == "motion_detection":
            pir["pir_state"] = int(_require_bool(value, key))
        else:
            pir["pir_sen"] = _clamp(value, 0, 100, name=key)
        # The app always sends both fields together.
        pir.setdefault("pir_state", 1)
        pir.setdefault("pir_sen", 78)
        return {"PIR": {"pir_state": _as_int(pir["pir_state"], 1),
                        "pir_sen": _as_int(pir["pir_sen"], 78)}}, ""
    if key == "timed_cruise":
        if not isinstance(value, dict):
            raise ValueError("timed_cruise must be an object")
        current = state.get("TimedCruise") if isinstance(state.get("TimedCruise"), dict) else {}
        mode = _clamp(value.get("mode", current.get("mode", 0)), 0, 10, name="timed_cruise.mode")
        enable = _require_bool(value.get("enable", _as_bool(current.get("enable"), False)),
                               "timed_cruise.enable")
        interval = _clamp(value.get("cruise_interval_hours",
                                     current.get("cruise_interval_hours", 1)),
                          1, 24, name="timed_cruise.cruise_interval_hours")
        return {"TimedCruise": {"mode": mode, "enable": int(enable),
                                "cruise_interval_hours": interval}}, ""
    if key == "auto_respond":
        if not isinstance(value, dict):
            raise ValueError("auto_respond must be an object")
        current = _auto_respond_from_state(state)
        merged = {
            "auto_respond_switch": current.get("auto_respond_switch", 0),
            "auto_respond_from": current.get("auto_respond_from", 32400),
            "auto_respond_to": current.get("auto_respond_to", 75600),
            "auto_respond_voice": current.get("auto_respond_voice", 0),
            "auto_respond_week": current.get("auto_respond_week", 0),
        }
        if "switch" in value:
            merged["auto_respond_switch"] = int(_require_bool(value["switch"], "auto_respond.switch"))
        if "from" in value:
            merged["auto_respond_from"] = _clamp(value["from"], 0, 86399, name="auto_respond.from")
        if "to" in value:
            merged["auto_respond_to"] = _clamp(value["to"], 0, 86399, name="auto_respond.to")
        if "voice" in value:
            merged["auto_respond_voice"] = _clamp(value["voice"], 0, 9, name="auto_respond.voice")
        if "week" in value:
            merged["auto_respond_week"] = _clamp(value["week"], 0, 127, name="auto_respond.week")
        return {"autoRespond": merged}, ""
    if key == "quick_reply":
        quick_id = _clamp(value, 0, 9, name="quick_reply")
        return {"action": 1, "quick_id": quick_id}, "PlayQuickReply"
    raise ValueError("unknown setting")


class BaseusControlManager:
    """Discovers Baseus cameras and keeps one account MQTT link for settings."""

    def __init__(self, *, env_file: Path | None = None, cloud_factory=None):
        self.env_file = Path(env_file) if env_file else BASEUS_ENV_FILE
        self._cloud_factory = cloud_factory
        self._lock = threading.RLock()
        self._write_lock = threading.Lock()
        self._cameras: dict[str, dict] = {}
        self._states: dict[str, dict] = {}
        self._last_seen: dict[str, float] = {}
        self._wake_waiters: dict[str, dict] = {}
        self._pending: dict[int, dict] = {}
        self._seq = 0
        self._client = None
        self._params = None
        self._connected = threading.Event()
        self._status = "idle"
        self._error = ""
        self._started = False
        self._stop = threading.Event()
        self._refresh = threading.Event()
        self._thread: threading.Thread | None = None

    # --- lifecycle ---
    def start(self) -> None:
        with self._lock:
            if self._started:
                return
            self._started = True
            self._stop.clear()
            self._thread = threading.Thread(target=self._run, name="baseus-control", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        with self._lock:
            self._started = False
            self._stop.set()
            self._refresh.set()
            client = self._client
            self._client = None
            thread = self._thread
            self._thread = None
        self._connected.clear()
        if client is not None:
            try:
                client.disconnect()
            except Exception:  # noqa: BLE001 - best effort on shutdown
                pass
            try:
                client.loop_stop()
            except Exception:  # noqa: BLE001
                pass
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=2.0)
        with self._lock:
            for pending in self._pending.values():
                pending["event"].set()
            self._pending.clear()

    def refresh(self) -> None:
        self._refresh.set()

    def _account_env(self) -> dict[str, str]:
        values = _read_env_file(self.env_file)
        account = (os.getenv("BASEUS_ACCOUNT") or values.get("BASEUS_ACCOUNT") or "").strip()
        password = (os.getenv("BASEUS_PASSWORD") or values.get("BASEUS_PASSWORD") or "").strip()
        region = (os.getenv("BASEUS_REGION") or values.get("BASEUS_REGION") or "US").strip()
        country = (os.getenv("BASEUS_COUNTRYCODE") or values.get("BASEUS_COUNTRYCODE") or "1").strip()
        return {"account": account, "password": password, "region": region,
                "country_code": country}

    def _make_cloud(self, env: dict[str, str]):
        if self._cloud_factory is not None:
            return self._cloud_factory(env)
        import baseus_cloud

        cls = baseus_cloud._client_class()
        return cls(env["account"], env["password"], env["region"],
                   country_code=env["country_code"])

    def _run(self) -> None:
        delay = MQTT_RETRY_MIN
        while not self._stop.is_set():
            env = self._account_env()
            if not env["account"] or not env["password"]:
                self._set_status("unconfigured", "")
                self._refresh.wait(2.0)
                self._refresh.clear()
                continue
            self._set_status("connecting", "")
            try:
                params = self._connect_once(env)
            except Exception as exc:  # noqa: BLE001 - never leak secrets
                self._set_status("error", _safe_error(exc))
                self._refresh.wait(delay)
                self._refresh.clear()
                delay = min(delay * 2, MQTT_RETRY_MAX)
                continue
            delay = MQTT_RETRY_MIN
            self._set_status("connected", "")
            # Keep the link until shutdown or an explicit refresh.
            while not self._stop.is_set() and not self._refresh.is_set():
                if not self._connected.is_set():
                    # Paho retries the broker connection on its own. If it stays
                    # down for a long time, fetch fresh broker settings.
                    if self._wait_connected(timeout=60.0):
                        break
                    if not self._stop.is_set() and not self._refresh.is_set():
                        self._refresh.set()
                self._refresh.wait(1.0)
            self._refresh.clear()
            self._drop_client()
            if self._stop.is_set():
                break

    def _wait_connected(self, timeout: float) -> bool:
        deadline = time.monotonic() + timeout
        while not self._stop.is_set() and not self._refresh.is_set():
            if self._connected.wait(timeout=min(0.5, max(0.0, deadline - time.monotonic()))):
                return True
            if time.monotonic() >= deadline:
                return False
        return False

    def _set_status(self, status: str, error: str) -> None:
        with self._lock:
            self._status = status
            self._error = error

    def _drop_client(self) -> None:
        self._connected.clear()
        with self._lock:
            client = self._client
            self._client = None
            self._params = None
            for pending in self._pending.values():
                pending["event"].set()
            self._pending.clear()
        if client is not None:
            try:
                client.disconnect()
            except Exception:  # noqa: BLE001
                pass
            try:
                client.loop_stop()
            except Exception:  # noqa: BLE001
                pass

    def _connect_once(self, env: dict[str, str]):
        cloud = self._make_cloud(env)
        cloud.login()
        cameras = cloud.discover_cameras()
        try:
            params = cloud.mqtt_config()
        except Exception as exc:  # noqa: BLE001 - keep broker details private
            raise ControlUnavailable("The Baseus control link could not start.") from exc
        required = ("host", "port", "username", "password", "client_id",
                    "publish", "subscribe")
        if not isinstance(params, dict) or any(
                params.get(key) in (None, "") for key in required):
            raise ControlUnavailable("The Baseus control link could not start.")
        try:
            port = int(params["port"])
        except (TypeError, ValueError) as exc:
            raise ControlUnavailable("The Baseus control link could not start.") from exc
        camera_records: dict[str, dict] = {}
        states: dict[str, dict] = {}
        for cam in cameras:
            slug = str(getattr(cam, "slug", "") or "").strip()
            if not slug:
                continue
            extra = getattr(cam, "extra", {}) or {}
            info = extra.get("child_info")
            if not isinstance(info, dict):
                info = extra.get("device_info") if isinstance(extra.get("device_info"), dict) else {}
            camera_records[slug] = {
                "slug": slug,
                "name": str(getattr(cam, "name", "") or slug),
                "camera_sn": str(getattr(cam, "camera_sn", "") or ""),
                "product_id": str(getattr(cam, "product_id", "") or ""),
                "wake_key": str(getattr(cam, "wake_key", "") or ""),
                "channel": int(getattr(cam, "channel", 0) or 0),
            }
            states[slug] = dict(info)
        with self._lock:
            self._cameras = camera_records
            self._states = states
            self._last_seen.clear()

        client = self._new_client(params)
        client.username_pw_set(str(params["username"]), str(params["password"]))
        try:
            client.tls_set()
        except Exception:  # noqa: BLE001
            pass
        client.reconnect_delay_set(min_delay=1, max_delay=60)

        def on_connect(_client, _userdata, _flags, reason_code, _properties=None):
            failure = getattr(reason_code, "is_failure", None)
            if failure is None:
                failure = reason_code != 0
            if failure:
                self._set_status("error", "The Baseus control link could not connect.")
                return
            _client.subscribe(str(self._params["subscribe"]), qos=1)

        def on_subscribe(_client, _userdata, _mid, reason_codes, _properties=None):
            failure = False
            try:
                failure = bool(reason_codes[0].is_failure)
            except Exception:  # noqa: BLE001
                failure = False
            if failure:
                self._set_status("error", "The Baseus control link could not subscribe.")
                return
            with self._lock:
                self._error = ""
                self._status = "connected"
                self._params = params
            self._connected.set()

        def on_disconnect(_client, _userdata, _flags, _reason_code, _properties=None):
            self._connected.clear()

        def on_message(_client, _userdata, message):
            try:
                body = json.loads(message.payload.decode("utf-8", "replace"))
            except (ValueError, UnicodeError):
                return
            if isinstance(body, dict):
                self._on_message(body)

        client.on_connect = on_connect
        client.on_subscribe = on_subscribe
        client.on_disconnect = on_disconnect
        client.on_message = on_message
        self._connected.clear()
        with self._lock:
            self._client = client
            self._params = params
        client.connect_async(str(params["host"]), port, keepalive=60)
        client.loop_start()
        if not self._wait_connected(CONNECT_TIMEOUT):
            self._drop_client()
            raise ControlUnavailable("The Baseus control link could not connect.")
        return params

    def _new_client(self, params: dict):
        import paho.mqtt.client as mqtt

        client_id = str(params["client_id"])
        try:
            return mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                               client_id=client_id, clean_session=True)
        except AttributeError:
            return mqtt.Client(client_id=client_id, clean_session=True)

    # --- incoming messages ---
    def _camera_by_sn(self, sn: str) -> dict | None:
        if not sn:
            return None
        with self._lock:
            for cam in self._cameras.values():
                if cam.get("camera_sn") == sn:
                    return cam
        return None

    def _on_message(self, body: dict) -> None:
        method = body.get("method")
        expands = body.get("expands") if isinstance(body.get("expands"), dict) else {}
        sn = str(expands.get("sn") or body.get("sn") or "")
        payload = body.get("payload") if isinstance(body.get("payload"), dict) else {}
        if not sn and isinstance(payload.get("sn"), str):
            sn = payload["sn"]
        cam = self._camera_by_sn(sn)
        if cam is not None:
            with self._lock:
                self._last_seen[sn] = time.monotonic()
        if method == "AppActionReply" and body.get("actionId") == "WatchDevice":
            # The broker sends a status-only reply first; wait for the camera's
            # own result=1 before sending the setting.
            with self._lock:
                waiter = self._wake_waiters.get(sn)
            if (waiter is not None and _as_int(body.get("seq")) == waiter["seq"]
                    and payload.get("result") == 1):
                waiter["event"].set()

        if method in ("AppControlReply", "AppActionReply"):
            seq = _as_int(body.get("seq"))
            with self._lock:
                pending = self._pending.get(seq) if seq is not None else None
            if pending is None:
                return
            if pending.get("sn") and sn and pending["sn"] != sn:
                return
            # Ignore the broker's status-only echo; the camera reply carries
            # the result or the applied properties.
            if "status" in payload and "result" not in payload:
                return
            with self._lock:
                pending["reply"] = body
            pending["event"].set()
            return

        if method != "DeviceNotify":
            return
        notify = body.get("notifyId")
        if notify == "DeviceProperty" and cam is not None:
            with self._lock:
                state = self._states.setdefault(cam["slug"], {})
                _merge_state(state, payload)

    # --- publishing ---
    def _require_link(self):
        if not self._connected.is_set() or self._client is None or self._params is None:
            raise ControlUnavailable(
                self._error or "The Baseus control link is not connected yet.")
        return self._client, self._params

    def _next_seq(self) -> int:
        with self._lock:
            self._seq += 1
            return self._seq

    def _publish(self, body: dict, *, qos: int = 1) -> None:
        client, params = self._require_link()
        try:
            info = client.publish(str(params["publish"]), json.dumps(body), qos=qos)
        except Exception as exc:  # noqa: BLE001
            raise ControlUnavailable("The Baseus control link could not send.") from exc
        rc = getattr(info, "rc", 0)
        if rc != 0:
            raise ControlUnavailable("The Baseus control link could not send.")

    @staticmethod
    def _expands(cam: dict, *, timeout_ms: int = 20000, wake: bool = False) -> dict:
        expands = {"sn": cam["camera_sn"], "productId": cam.get("product_id", ""),
                   "expire": int(time.time() * 1000) + timeout_ms}
        if wake:
            expands["wake_key"] = cam.get("wake_key", "")
        return expands

    def _wake(self, cam: dict) -> None:
        sn = cam["camera_sn"]
        if not cam.get("wake_key"):
            return
        with self._lock:
            if time.monotonic() - self._last_seen.get(sn, 0.0) < WAKE_FRESH:
                return
            seq = self._next_seq()
            event = threading.Event()
            waiter = {"event": event, "seq": seq}
            self._wake_waiters[sn] = waiter
        try:
            # Matches the verified bridge wake envelope (wake.py): AppAction,
            # wake_key in snake_case, 120 s expiry, QoS 2.
            body = {"method": "AppAction", "actionId": "WatchDevice",
                    "expands": self._expands(cam, timeout_ms=120000, wake=True),
                    "payload": {"timestamp": int(time.time() * 1000), "mode": 1},
                    "seq": str(seq)}
            self._publish(body, qos=2)
            event.wait(WAKE_WAIT)
        finally:
            with self._lock:
                if self._wake_waiters.get(sn) is waiter:
                    self._wake_waiters.pop(sn, None)

    # --- public state ---
    def status(self) -> dict:
        env = self._account_env()
        configured = bool(env["account"] and env["password"])
        with self._lock:
            status = self._status if configured else "unconfigured"
            error = self._error if configured else ""
        url, token = bridge_config()
        return {
            "configured": configured,
            "status": status,
            "error": error,
            "bridge_configured": bool(url and token),
        }

    def cameras_payload(self) -> dict:
        info = self.status()
        with self._lock:
            items = []
            for slug, cam in self._cameras.items():
                state = self._states.get(slug, {})
                left = stream_name(slug)
                right = stream_name(f"{slug}-right")
                items.append({
                    "slug": slug,
                    "name": cam["name"],
                    "streams": {
                        "left": left,
                        "right": right,
                    },
                    "settings": settings_from_state(state),
                })
        return {**info, "cameras": items}

    def require_camera(self, slug: str) -> dict:
        if not isinstance(slug, str) or not SLUG_RE.match(slug):
            raise CameraNotFound("Camera not found.")
        with self._lock:
            cam = self._cameras.get(slug)
        if cam is None:
            raise CameraNotFound("Camera not found.")
        return cam

    def set_value(self, slug: str, key: str, value: Any) -> dict:
        cam = self.require_camera(slug)
        with self._write_lock:
            with self._lock:
                state = self._states.setdefault(slug, {})
                try:
                    payload, action_id = build_setting_payload(state, key, value)
                except ValueError as exc:
                    raise ControlNotApplied(str(exc)) from exc
                self._require_link()
            self._wake(cam)
            with self._lock:
                seq = self._next_seq()
                event = threading.Event()
                pending = {"event": event, "reply": None, "sn": cam["camera_sn"]}
                self._pending[seq] = pending
                if action_id:
                    # AppAction controls carry the wake key (as in the app).
                    expands = self._expands(cam, wake=True)
                    body = {"method": "AppAction", "actionId": action_id,
                            "expands": expands, "payload": payload, "seq": str(seq)}
                else:
                    # AppControl is rejected when wake_key is present; omit it.
                    expands = self._expands(cam)
                    body = {"method": "AppControl", "expands": expands,
                            "payload": payload, "seq": str(seq)}
            try:
                self._publish(body)
                if not event.wait(REPLY_TIMEOUT):
                    raise ControlNotApplied(
                        f"{cam['name']} did not answer within {REPLY_TIMEOUT:.0f} seconds. "
                        "The camera may be asleep or offline.")
            finally:
                with self._lock:
                    self._pending.pop(seq, None)
            with self._lock:
                reply = pending.get("reply") or {}
            reply_payload = (reply.get("payload")
                             if isinstance(reply.get("payload"), dict) else {})
            result = reply.get("result", reply_payload.get("result"))
            if result is not None and _as_int(result) == 0:
                code = reply.get("code", reply_payload.get("code"))
                raise ControlNotApplied(
                    f"{cam['name']} rejected the change"
                    + (f" (code {code})" if code is not None else "")
                    + ".")
            applied = {name: value for name, value in reply_payload.items()
                       if name not in ("result", "status", "code", "message")}
            with self._lock:
                state = self._states.setdefault(slug, {})
                _merge_state(state, applied or payload)
                normalized = settings_from_state(state)
            return {
                "success": True,
                "slug": slug,
                "key": key,
                "settings": normalized,
            }


def _safe_error(exc: Exception) -> str:
    if isinstance(exc, ControlError):
        return str(exc) or "The Baseus control link could not start."
    text = str(exc).strip()
    if type(exc).__name__ == "BaseusError" and text and not any(
            word in text.lower() for word in ("password", "token", "account", "http")):
        return text
    return "The Baseus control link could not start."


manager = BaseusControlManager()


# --- bridge HTTP helpers -----------------------------------------------------

async def bridge_post_client(client: httpx.AsyncClient, url: str, token: str,
                             path: str, *, json_body: dict | None = None,
                             content: bytes | None = None) -> dict:
    headers = {"Authorization": f"Bearer {token}"}
    if content is not None:
        headers["Content-Type"] = "application/octet-stream"
    elif json_body is not None:
        headers["Content-Type"] = "application/json"
    try:
        resp = await client.post(f"{url}{path}", headers=headers,
                                 json=json_body, content=content)
    except httpx.HTTPError as exc:
        raise BridgeError(503, "bridge_unreachable",
                          "The camera bridge is not reachable. Check that it is running.") from exc
    return bridge_response(resp)


async def bridge_post(path: str, *, json_body: dict | None = None,
                      content: bytes | None = None,
                      timeout: float = 5.0) -> dict:
    url, token = bridge_config()
    if not token:
        raise BridgeError(503, "not_configured",
                          "Camera controls are not configured on the server yet.")
    async with httpx.AsyncClient(timeout=timeout) as client:
        return await bridge_post_client(client, url, token, path,
                                        json_body=json_body, content=content)


def bridge_response(resp: httpx.Response) -> dict:
    try:
        data = resp.json()
    except ValueError:
        data = {}
    if resp.status_code < 300 and isinstance(data, dict) and data.get("ok", True):
        return data
    code = data.get("error") if isinstance(data, dict) else ""
    message = data.get("message") if isinstance(data, dict) else ""
    if resp.status_code == 401:
        raise BridgeError(503, "bridge_auth",
                          "The camera bridge refused the control token. Check BASEUS_CONTROL_TOKEN.")
    status = resp.status_code if resp.status_code in (400, 404, 409) else 502
    raise BridgeError(status, code or "bridge_error",
                      message or "The camera did not accept the command.")


def ptz_body(action: str, channel: int, **fields) -> dict:
    body = {"action": action, "channel": channel}
    body.update({key: value for key, value in fields.items() if value is not None})
    return body
