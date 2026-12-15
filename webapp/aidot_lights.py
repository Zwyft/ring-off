"""Linkind / AiDot Wi-Fi lights: cloud login, local control, effects and schedules.

Wraps python-aidot, the maker's library that Home Assistant also uses. The
AiDot cloud is only used to sign in and read the list of lights, their local
keys and their effect presets. Power, brightness, white temperature and colour
go directly to the light on the local network (TCP port 10000). Effects such as
Flame run through the same AiDot cloud command the phone app sends, because the
bulb's effect scripts live on the controller / cloud side.

Nothing here touches the network at import time. LightManager is driven by
main.py's lifespan, settings routes and MQTT events.
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
import time
import uuid
from datetime import datetime
from typing import Any, Awaitable, Callable

# python-aidot logs every packet, including the device login payload, at
# WARNING. That floods the container log and exposes the local light password.
logging.getLogger("aidot").setLevel(logging.ERROR)

TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]  # Monday = 0, like datetime.weekday()
SCHEDULER_INTERVAL = 15           # seconds between schedule checks
DEVICE_REFRESH_INTERVAL = 6 * 3600
RETRY_INTERVAL = 60               # seconds before retrying a failed cloud login
LOGIN_COOLDOWN = 60               # minimum seconds between logins with the same account


class LightError(Exception):
    """A light command was refused or could not be sent."""


def valid_time(value: str) -> bool:
    return bool(TIME_RE.match(value or ""))


def valid_ip(value: str) -> bool:
    try:
        ipaddress.ip_address((value or "").strip())
        return True
    except ValueError:
        return False


def schedule_due(schedule: dict, now: datetime) -> bool:
    """True when a schedule should run at `now` (local time, minute precision)."""
    if not schedule.get("enabled", True):
        return False
    if not valid_time(str(schedule.get("time") or "")):
        return False
    days = schedule.get("days") or ALL_DAYS
    if now.weekday() not in days:
        return False
    return schedule["time"] == now.strftime("%H:%M")


def normalize_schedule(data: dict) -> dict:
    """Validate and clean one schedule, raising ValueError when it is invalid."""
    time_str = str(data.get("time") or "").strip()
    if not valid_time(time_str):
        raise ValueError("Time must be HH:MM")

    raw_days = data.get("days")
    days = sorted({int(d) for d in (raw_days if raw_days is not None else ALL_DAYS)})
    if not days or any(d < 0 or d > 6 for d in days):
        raise ValueError("Pick at least one weekday")

    raw_action = data.get("action") or {}
    on = bool(raw_action.get("on", True))
    action: dict[str, Any] = {"on": on}
    if on:
        if raw_action.get("brightness") is not None:
            action["brightness"] = max(1, min(100, int(raw_action["brightness"])))
        if raw_action.get("cct") is not None:
            action["cct"] = int(raw_action["cct"])
        rgbw = raw_action.get("rgbw")
        if rgbw is not None:
            if len(rgbw) != 4 or any(int(c) < 0 or int(c) > 255 for c in rgbw):
                raise ValueError("Colour must be four values (r, g, b, w) from 0 to 255")
            action["rgbw"] = [int(c) for c in rgbw]
        if raw_action.get("effect"):
            action["effect"] = str(raw_action["effect"])

    return {
        "id": str(data.get("id") or uuid.uuid4().hex[:12]),
        "enabled": bool(data.get("enabled", True)),
        "time": time_str,
        "days": days,
        "action": action,
    }


def _int_or_none(value: Any) -> int | None:
    try:
        number = int(float(value))
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def cct_bounds(info: Any, raw: dict) -> tuple[int, int]:
    """White-temperature range of a light, in Kelvin.

    python-aidot only fills cct_min/cct_max for CCT-only products; RGBW bulbs
    therefore fall back to the product's service modules, then to a sane range.
    """
    lo = _int_or_none(getattr(info, "cct_min", None))
    hi = _int_or_none(getattr(info, "cct_max", None))
    if lo and hi and hi > lo:
        return lo, hi

    product = raw.get("product") if isinstance(raw, dict) else None
    for service in (product or {}).get("serviceModules") or []:
        for prop in service.get("properties") or []:
            if not isinstance(prop, dict):
                continue
            p_lo = _int_or_none(prop.get("minValue"))
            p_hi = _int_or_none(prop.get("maxValue"))
            if p_lo and p_hi and 1000 <= p_lo < p_hi <= 10000:
                return p_lo, p_hi
    return 2700, 6500


def is_auth_error(err: Exception) -> bool:
    """True when retrying the same credentials will only make things worse.

    AiDot answers a wrong password, a locked account or a region mismatch with
    HTTP 400, and asks to wait with HTTP 429. Retrying those every minute can
    keep the account locked, so the manager waits for new credentials or a
    manual reconnect instead.
    """
    name = type(err).__name__
    if name in ("AidotUserOrPassIncorrect", "AidotAuthFailed"):
        return True
    return name == "ClientResponseError" and getattr(err, "status", None) in (400, 401, 403, 429)


def friendly_error(err: Exception) -> str:
    name = type(err).__name__
    if name == "AidotUserOrPassIncorrect":
        return "AiDot refused the e-mail or password."
    if name == "AidotAuthFailed":
        return "AiDot login failed. Check the e-mail, password and country."
    status = getattr(err, "status", None)
    if name == "ClientResponseError" and status in (400, 401, 403):
        return (
            f"AiDot refused the login (HTTP {status}). Check the e-mail, password and "
            "country. After several tries AiDot locks the account for 1 minute."
        )
    if name == "ClientResponseError" and status == 429:
        return "AiDot asked to wait before another login. Wait 1 minute, then press Reconnect."
    return f"Could not reach the AiDot cloud: {err}"[:300]


def supported_countries() -> list[dict]:
    """Country choices for the AiDot account, as [{id, name, region}]."""
    try:
        from aidot.const import SUPPORTED_COUNTRYS
        return sorted(
            ({"id": c["id"], "name": c["name"], "region": c.get("region", "")}
             for c in SUPPORTED_COUNTRYS),
            key=lambda c: c["name"],
        )
    except Exception:
        return [
            {"id": "AU", "name": "Australia", "region": "JP"},
            {"id": "CA", "name": "Canada", "region": "US"},
            {"id": "FR", "name": "France", "region": "EU"},
            {"id": "DE", "name": "Germany", "region": "EU"},
            {"id": "NL", "name": "Netherlands", "region": "EU"},
            {"id": "GB", "name": "United Kingdom", "region": "EU"},
            {"id": "US", "name": "United States", "region": "US"},
        ]


class LightManager:
    """Owns the AiDot session, the local light connections and the scheduler."""

    def __init__(
        self,
        get_settings: Callable[[], dict],
        broadcast: Callable[[dict], Awaitable[None]],
    ) -> None:
        self._get_settings = get_settings
        self._broadcast = broadcast

        self._client: Any = None
        self._session: Any = None
        self._devices: dict[str, Any] = {}
        self._raw: dict[str, dict] = {}
        self._cloud_ips: dict[str, str | None] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self._modes: dict[str, str] = {}
        self._last_status: dict[str, tuple] = {}

        self._status = "not_configured"   # not_configured | connecting | ready | error
        self._error = ""
        self._credentials: tuple[str, str, str] | None = None
        self._last_login_attempt = 0.0

        self._reload_lock = asyncio.Lock()
        self._scheduler_task: asyncio.Task | None = None
        self._refresh_task: asyncio.Task | None = None
        self._notify_task: asyncio.Task | None = None
        self._fired: dict[tuple[str, str, str], float] = {}
        self._bg_tasks: set[asyncio.Task] = set()
        self._stopped = False

    def _spawn(self, coro) -> asyncio.Task:
        """Keep a reference to a background task so it cannot be collected."""
        task = asyncio.create_task(coro)
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)
        return task

    # ── lifecycle ─────────────────────────────────────────────────────────────

    async def start(self) -> None:
        self._stopped = False
        if self._scheduler_task is None or self._scheduler_task.done():
            self._scheduler_task = asyncio.create_task(
                self._scheduler_loop(), name="aidot-scheduler")
        if self._settings_credentials() is not None:
            # Do not block web server startup on the AiDot cloud.
            self._spawn(self._safe_reload())

    async def stop(self) -> None:
        self._stopped = True
        tasks = [t for t in (self._scheduler_task, self._refresh_task, self._notify_task,
                             *self._bg_tasks)
                 if t is not None and not t.done()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._scheduler_task = self._refresh_task = self._notify_task = None
        self._bg_tasks.clear()
        await self._teardown()

    async def _safe_reload(self, force: bool = False) -> None:
        try:
            await self.reload(force=force)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"AiDot reload error: {e!r}")

    async def reload(self, force: bool = False) -> None:
        """(Re)connect using the credentials currently saved in settings."""
        async with self._reload_lock:
            creds = self._settings_credentials()
            if creds is None:
                self._cancel_refresh()
                await self._teardown()
                self._credentials = None
                self._status = "not_configured"
                self._error = ""
                await self._notify()
                return
            if not force and creds == self._credentials and self._status == "ready":
                return
            same_account = creds == self._credentials
            elapsed = time.monotonic() - self._last_login_attempt
            if same_account and self._last_login_attempt and elapsed < LOGIN_COOLDOWN:
                wait = int(LOGIN_COOLDOWN - elapsed) + 1
                self._status = "error"
                self._error = f"Wait {wait} seconds before trying the AiDot login again."
                await self._notify()
                return
            self._cancel_refresh()
            await self._teardown()
            self._credentials = creds
            await self._connect(creds)

    def _settings_credentials(self) -> tuple[str, str, str] | None:
        settings = self._get_settings()
        username = (settings.get("aidot_username") or "").strip()
        password = settings.get("aidot_password") or ""
        country = (settings.get("aidot_country") or "US").strip().upper() or "US"
        if not username or not password:
            return None
        return username, password, country

    async def _connect(self, creds: tuple[str, str, str]) -> None:
        username, password, country = creds
        self._last_login_attempt = time.monotonic()
        self._status = "connecting"
        self._error = ""
        await self._notify()

        try:
            import aiohttp
        except Exception as e:
            self._status = "error"
            self._error = f"aiohttp is not installed: {e}"[:300]
            await self._notify()
            return
        try:
            from aidot.client import AidotClient
        except Exception as e:
            self._status = "error"
            self._error = f"The AiDot library is not installed: {e}"[:300]
            await self._notify()
            return

        try:
            session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=30))
            self._session = session
            client = AidotClient(
                session=session,
                country_code=country,
                username=username,
                password=password,
            )
            self._client = client
            await client.async_post_login()
            data = await client.async_get_all_device()

            saved_ips = self._get_settings().get("light_ips") or {}
            for device in data.get("device_list") or []:
                if not self._is_supported_light(device):
                    continue
                dev_id = device["id"]
                self._raw[dev_id] = device
                props = device.get("properties") if isinstance(device.get("properties"), dict) else {}
                cloud_ip = props.get("ipAddress")
                self._cloud_ips[dev_id] = cloud_ip if isinstance(cloud_ip, str) and valid_ip(cloud_ip) else None

                manual_ip = str(saved_ips.get(dev_id) or "").strip()
                device_arg = device
                if manual_ip and valid_ip(manual_ip):
                    # Keep the discovery callback pointing at the public client by
                    # registering through get_device_client, but hand it the manual
                    # address so the first connection goes to the right place.
                    device_arg = {**device, "properties": {**props, "ipAddress": manual_ip}}

                device_client = client.get_device_client(device_arg)
                device_client.on_status_update = self._status_callback(dev_id)
                self._devices[dev_id] = device_client
                self._locks[dev_id] = asyncio.Lock()
                status = device_client.status
                self._modes[dev_id] = "effect" if getattr(status, "effect", "") else "white"
                self._last_status[dev_id] = self._status_key(status)

            self._status = "ready"
            self._error = ""
            print(f"AiDot: {len(self._devices)} light(s) ready")
            await self._notify()
            self._schedule_refresh()
        except Exception as e:
            self._status = "error"
            self._error = friendly_error(e)
            # A refused login will not fix itself; retrying every minute can
            # keep the account locked. Wait for new settings or a manual retry.
            auth_refused = is_auth_error(e)
            device_count = len(self._devices)
            print(f"AiDot connection failed ({device_count} light(s) loaded): {type(e).__name__}: {self._error}")
            await self._teardown()
            if not self._stopped:
                await self._notify()
                if not auth_refused:
                    self._schedule_retry()

    async def _teardown(self) -> None:
        for device_client in list(self._devices.values()):
            try:
                device_client.on_status_update = None
            except Exception:
                pass
        self._devices.clear()
        self._raw.clear()
        self._cloud_ips.clear()
        self._locks.clear()
        self._modes.clear()
        self._last_status.clear()
        client, session = self._client, self._session
        self._client = self._session = None
        if client is not None:
            try:
                await client.async_cleanup()
            except Exception as e:
                print(f"AiDot cleanup error: {e!r}")
        if session is not None and not session.closed:
            try:
                await session.close()
            except Exception:
                pass

    @staticmethod
    def _is_supported_light(device: dict) -> bool:
        aes = device.get("aesKey")
        return (
            device.get("type") == "light"
            and isinstance(aes, (list, tuple))
            and len(aes) > 0
            and bool(aes[0])
        )

    # ── change notifications ──────────────────────────────────────────────────

    @staticmethod
    def _status_key(status: Any) -> tuple:
        return (
            bool(getattr(status, "on", False)),
            tuple(getattr(status, "rgbw", ()) or ()),
            getattr(status, "cct", None),
            getattr(status, "effect", "") or "",
        )

    def _track_mode(self, dev_id: str, status: Any) -> None:
        """Remember colour/white/effect mode for the 3D preview.

        python-aidot keeps both rgbw and cct on the status object, so a change
        in one of them tells us which mode the bulb is in.
        """
        effect = getattr(status, "effect", "") or ""
        previous = self._last_status.get(dev_id)
        current = self._status_key(status)
        self._last_status[dev_id] = current
        if previous is None:
            if effect:
                self._modes[dev_id] = "effect"
            return
        rgbw_changed = current[1] != previous[1]
        cct_changed = current[2] != previous[2]
        effect_changed = current[3] != previous[3]
        if effect_changed and effect:
            self._modes[dev_id] = "effect"
        elif rgbw_changed:
            self._modes[dev_id] = "color"
        elif cct_changed:
            self._modes[dev_id] = "white"
        elif effect and self._modes.get(dev_id) not in ("color", "white"):
            self._modes[dev_id] = "effect"
        elif effect_changed:
            self._modes[dev_id] = "white"

    def _status_callback(self, dev_id: str):
        def changed(status: Any = None) -> None:
            if status is not None:
                self._track_mode(dev_id, status)
            self._notify_soon()
        return changed

    def _notify_soon(self) -> None:
        if self._stopped:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._notify_task is None or self._notify_task.done():
            self._notify_task = loop.create_task(self._debounced_notify())

    async def _debounced_notify(self) -> None:
        try:
            await asyncio.sleep(0.1)
            await self._notify()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"AiDot broadcast error: {e!r}")

    async def _notify(self) -> None:
        try:
            await self._broadcast({"type": "lights", "data": self.snapshot()})
        except Exception as e:
            print(f"AiDot broadcast error: {e!r}")

    def _cancel_refresh(self) -> None:
        task = self._refresh_task
        self._refresh_task = None
        if task is not None and task is not asyncio.current_task() and not task.done():
            task.cancel()

    def _schedule_refresh(self) -> None:
        self._cancel_refresh()
        if self._stopped:
            return
        self._refresh_task = asyncio.create_task(
            self._refresh_later(DEVICE_REFRESH_INTERVAL))

    def _schedule_retry(self) -> None:
        self._cancel_refresh()
        if self._stopped:
            return
        self._refresh_task = asyncio.create_task(
            self._refresh_later(RETRY_INTERVAL))

    async def _refresh_later(self, delay: float) -> None:
        try:
            await asyncio.sleep(delay)
        except asyncio.CancelledError:
            return
        if self._stopped:
            return
        await self._safe_reload(force=True)

    # ── state snapshot ────────────────────────────────────────────────────────

    def snapshot(self) -> dict:
        settings = self._get_settings()
        schedules_all = settings.get("light_schedules") or {}
        triggers_all = settings.get("light_triggers") or {}
        ips = settings.get("light_ips") or {}

        configured = bool((settings.get("aidot_username") or "").strip()
                          and settings.get("aidot_password"))
        status = self._status
        if not configured:
            status = "not_configured"
        elif status == "not_configured":
            # Credentials saved but the manager has not connected yet.
            status = "connecting"

        lights = [
            self._light_snapshot(dev_id, dc, schedules_all, triggers_all, ips)
            for dev_id, dc in sorted(
                self._devices.items(),
                key=lambda item: str(getattr(item[1].info, "name", "") or item[0]).lower(),
            )
        ]
        return {
            "configured": configured,
            "status": status,
            "error": self._error,
            "lights": lights,
        }

    def _light_snapshot(
        self,
        dev_id: str,
        device_client: Any,
        schedules_all: dict,
        triggers_all: dict,
        ips: dict,
    ) -> dict:
        info, status = device_client.info, device_client.status
        lo, hi = cct_bounds(info, self._raw.get(dev_id, {}))
        rgbw = list(getattr(status, "rgbw", (255, 0, 0, 0)) or (255, 0, 0, 0))
        rgbw = [int(c) for c in rgbw[:4]] + [0] * max(0, 4 - len(rgbw))
        triggers = triggers_all.get(dev_id) or {}
        return {
            "id": dev_id,
            "name": info.name or dev_id[-6:],
            "model": getattr(info, "model_id", "") or "",
            "online": bool(status.online),
            "on": bool(status.on),
            "brightness": max(0, min(100, round(status.dimming * 100 / 255))),
            "cct": int(getattr(status, "cct", 2700) or 2700),
            "cct_min": lo,
            "cct_max": hi,
            "rgbw": rgbw,
            "supports_color": bool(getattr(info, "enable_rgbw", False)),
            "supports_cct": bool(getattr(info, "enable_cct", False)),
            "effect": getattr(status, "effect", "") or "",
            "mode": self._modes.get(dev_id) or ("effect" if (getattr(status, "effect", "") or "") else "white"),
            "effects": list(getattr(info, "preset_names", []) or []),
            "ip": getattr(device_client, "_ip_address", "") or "",
            "manual_ip": ips.get(dev_id, "") or "",
            "schedules": list(schedules_all.get(dev_id) or []),
            "triggers": {
                "motion": bool(triggers.get("motion")),
                "ding": bool(triggers.get("ding")),
            },
        }

    def has_light(self, dev_id: str) -> bool:
        return dev_id in self._devices

    def get_light(self, dev_id: str) -> dict | None:
        if dev_id not in self._devices:
            return None
        settings = self._get_settings()
        return self._light_snapshot(
            dev_id,
            self._devices[dev_id],
            settings.get("light_schedules") or {},
            settings.get("light_triggers") or {},
            settings.get("light_ips") or {},
        )

    # ── commands ──────────────────────────────────────────────────────────────

    async def command(
        self,
        dev_id: str,
        *,
        power: bool | None = None,
        brightness: int | None = None,
        cct: int | None = None,
        rgbw: list[int] | None = None,
        effect: str | None = None,
    ) -> dict | None:
        """Send a command to one light. Raises KeyError / LightError."""
        device_client = self._devices.get(dev_id)
        if device_client is None:
            raise KeyError(dev_id)
        if power is False and any(v is not None for v in (brightness, cct, rgbw, effect)):
            raise LightError("Power off cannot be combined with other settings")

        lock = self._locks.setdefault(dev_id, asyncio.Lock())
        async with lock:
            status = device_client.status
            local_change = any(v is not None for v in (power, brightness, cct, rgbw))
            if local_change and not status.online:
                raise LightError(
                    "The light is offline. Check its power and Wi-Fi, or set "
                    "its IP address under Auto → Connection."
                )
            if effect and self._client is None:
                raise LightError("AiDot cloud is not connected")
            try:
                if power is True:
                    await device_client.async_turn_on()
                elif power is False:
                    await device_client.async_turn_off()
                elif (local_change or effect) and not status.on:
                    # The app switches the light on before changing colour or
                    # running an effect; an off bulb would otherwise stay dark.
                    await device_client.async_turn_on()

                if brightness is not None:
                    pct = max(1, min(100, int(brightness)))
                    await device_client.async_set_brightness(round(pct * 255 / 100))
                if cct is not None:
                    lo, hi = cct_bounds(device_client.info, self._raw.get(dev_id, {}))
                    kelvin = int(cct)
                    if kelvin < lo or kelvin > hi:
                        raise LightError(
                            f"White temperature must be between {lo} K and {hi} K")
                    await device_client.async_set_cct(kelvin)
                if rgbw is not None:
                    if len(rgbw) != 4 or any(int(c) < 0 or int(c) > 255 for c in rgbw):
                        raise LightError(
                            "Colour must be four values (r, g, b, w) from 0 to 255")
                    await device_client.async_set_rgbw(tuple(int(c) for c in rgbw))
                if effect:
                    names = list(getattr(device_client.info, "preset_names", []) or [])
                    if effect not in names:
                        raise LightError("This light has no effect with that name")
                    await device_client.async_set_effect(effect)
            except LightError:
                raise
            except ValueError as e:
                raise LightError(str(e)) from e
            except Exception as e:
                raise LightError(f"Light command failed: {e}") from e

        if effect:
            self._modes[dev_id] = "effect"
        elif rgbw is not None:
            self._modes[dev_id] = "color"
        elif cct is not None:
            self._modes[dev_id] = "white"
        self._notify_soon()
        return self.get_light(dev_id)

    async def set_ip(self, dev_id: str, ip: str) -> None:
        """Apply a manual IP override to a live light connection."""
        device_client = self._devices.get(dev_id)
        if device_client is None:
            return
        target = (ip or "").strip() or self._cloud_ips.get(dev_id)
        if target == getattr(device_client, "_ip_address", None):
            return
        try:
            device_client._ip_address = target
            await device_client.reset()
        except Exception as e:
            print(f"AiDot reset error for {dev_id}: {e!r}")
            return
        self._notify_soon()
        if target and self._client is not None:
            self._spawn(device_client.async_login())

    # ── schedules ─────────────────────────────────────────────────────────────

    async def _scheduler_loop(self) -> None:
        while not self._stopped:
            try:
                await self.run_schedules()
            except asyncio.CancelledError:
                raise
            except Exception as e:
                print(f"AiDot scheduler error: {e!r}")
            try:
                await asyncio.sleep(SCHEDULER_INTERVAL)
            except asyncio.CancelledError:
                raise

    async def run_schedules(self, now: datetime | None = None) -> list[str]:
        """Run every schedule due at `now`. Each schedule fires once per minute."""
        now = now or datetime.now()
        stamp = now.strftime("%Y-%m-%d %H:%M")
        fired: list[str] = []
        all_schedules = self._get_settings().get("light_schedules") or {}
        for dev_id, schedules in all_schedules.items():
            if dev_id not in self._devices:
                continue
            for schedule in schedules or []:
                if not schedule_due(schedule, now):
                    continue
                key = (dev_id, str(schedule.get("id") or ""), stamp)
                if key in self._fired:
                    continue
                self._fired[key] = time.time()
                fired.append(f"{dev_id}:{schedule.get('id')}")
                action = schedule.get("action") or {}
                try:
                    if action.get("on", True):
                        await self.command(
                            dev_id,
                            power=True,
                            brightness=action.get("brightness"),
                            cct=action.get("cct"),
                            rgbw=action.get("rgbw"),
                            effect=action.get("effect"),
                        )
                    else:
                        await self.command(dev_id, power=False)
                except Exception as e:
                    print(f"Light schedule {schedule.get('id')} for {dev_id} failed: {e}")

        if len(self._fired) > 2000:
            cutoff = time.time() - 2 * 86400
            self._fired = {k: t for k, t in self._fired.items() if t >= cutoff}
        return fired

    # ── Ring triggers ─────────────────────────────────────────────────────────

    async def on_ring_event(self, kind: str) -> None:
        """Turn on lights that are set to react to a Ring motion / ding event."""
        if kind not in ("motion", "ding"):
            return
        triggers_all = self._get_settings().get("light_triggers") or {}
        for dev_id, triggers in triggers_all.items():
            if not (triggers or {}).get(kind):
                continue
            device_client = self._devices.get(dev_id)
            if device_client is None or not device_client.status.online:
                continue
            # Already lit (maybe running an effect): leave it alone.
            if device_client.status.on:
                continue
            try:
                await self.command(dev_id, power=True)
            except Exception as e:
                print(f"Light trigger ({kind}) for {dev_id} failed: {e}")
