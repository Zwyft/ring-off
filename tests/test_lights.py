"""Linkind / AiDot lights: schedules, commands, triggers and API routes."""

import asyncio
from datetime import datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from aidot_lights import (
    LightError, LightManager, cct_bounds, friendly_error, is_auth_error,
    normalize_schedule, schedule_due,
)


class FakeInfo:
    def __init__(self, name="Porch", presets=None, enable_rgbw=True, enable_cct=True,
                 cct_min=None, cct_max=None):
        self.name = name
        self.model_id = "lk.WIFI-RGBWLight-D0006"
        self.dev_id = "dev1"
        self.presets = presets if presets is not None else {
            "Flame": object(), "Sunset": object(),
        }
        self.preset_names = list(self.presets)
        self.enable_rgbw = enable_rgbw
        self.enable_cct = enable_cct
        if cct_min is not None:
            self.cct_min = cct_min
        if cct_max is not None:
            self.cct_max = cct_max


class FakeStatus:
    def __init__(self, online=True, on=False, dimming=255, cct=2700,
                 rgbw=(255, 0, 0, 0), effect=""):
        self.online = online
        self.on = on
        self.dimming = dimming
        self.cct = cct
        self.rgbw = rgbw
        self.effect = effect


class FakeDeviceClient:
    def __init__(self, info=None, status=None):
        self.info = info or FakeInfo()
        self.status = status or FakeStatus()
        self.calls = []
        self._ip_address = "192.168.1.50"
        self.on_status_update = None

    async def async_turn_on(self):
        self.calls.append(("turn_on",))
        self.status.on = True

    async def async_turn_off(self):
        self.calls.append(("turn_off",))
        self.status.on = False

    async def async_set_brightness(self, value):
        self.calls.append(("brightness", value))
        self.status.dimming = value
        self.status.on = True

    async def async_set_cct(self, kelvin):
        self.calls.append(("cct", kelvin))
        self.status.cct = kelvin
        self.status.effect = ""

    async def async_set_rgbw(self, rgbw):
        self.calls.append(("rgbw", tuple(rgbw)))
        self.status.rgbw = tuple(rgbw)

    async def async_set_effect(self, name):
        self.calls.append(("effect", name))
        self.status.effect = name

    async def reset(self):
        self.calls.append(("reset",))

    async def async_login(self):
        self.calls.append(("login",))


BASE_SETTINGS = {
    "aidot_username": "user@example.com",
    "aidot_password": "secret",
    "aidot_country": "US",
    "light_schedules": {},
    "light_triggers": {},
    "light_ips": {},
}


def make_manager(overrides=None, device=None, get_settings=None):
    store = {**BASE_SETTINGS, **(overrides or {})}
    broadcasts = []

    async def broadcast(message):
        broadcasts.append(message)

    manager = LightManager(get_settings or (lambda: dict(store)), broadcast)
    dc = device or FakeDeviceClient()
    manager._devices["dev1"] = dc
    manager._raw["dev1"] = {}
    manager._locks["dev1"] = asyncio.Lock()
    manager._status = "ready"
    manager._stopped = True  # no background notify tasks in unit tests
    return manager, dc, store, broadcasts


def test_login_refusals_are_not_retried():
    class ClientResponseError(Exception):
        def __init__(self, status):
            super().__init__("response error")
            self.status = status

    class AidotUserOrPassIncorrect(Exception):
        pass

    class NetworkError(Exception):
        pass

    assert is_auth_error(ClientResponseError(400)) is True
    assert is_auth_error(ClientResponseError(429)) is True
    assert is_auth_error(AidotUserOrPassIncorrect()) is True
    assert is_auth_error(NetworkError()) is False
    assert "locks the account" in friendly_error(ClientResponseError(400))
    assert "e-mail or password" in friendly_error(AidotUserOrPassIncorrect())


# ── Schedules helper ──────────────────────────────────────────────────────────

def test_schedule_due_matches_time_day_and_enabled():
    monday_1830 = datetime(2026, 12, 14, 18, 30)
    schedule = {"enabled": True, "time": "18:30", "days": [0]}
    assert schedule_due(schedule, monday_1830) is True
    assert schedule_due(schedule, datetime(2026, 12, 15, 18, 30)) is False  # Tuesday
    assert schedule_due(schedule, datetime(2026, 12, 14, 18, 31)) is False
    assert schedule_due({**schedule, "enabled": False}, monday_1830) is False
    assert schedule_due({**schedule, "time": "25:00"}, monday_1830) is False


def test_normalize_schedule_validates_and_cleans():
    schedule = normalize_schedule({
        "time": "07:05",
        "days": [4, 0, 0],
        "action": {"on": True, "brightness": 150, "effect": "Flame"},
    })
    assert schedule["time"] == "07:05"
    assert schedule["days"] == [0, 4]
    assert schedule["enabled"] is True
    assert schedule["id"]
    assert schedule["action"] == {"on": True, "brightness": 100, "effect": "Flame"}

    # Turning off ignores colour settings.
    off = normalize_schedule({"time": "23:00", "action": {
        "on": False, "brightness": 50, "effect": "Flame",
    }})
    assert off["action"] == {"on": False}
    assert off["days"] == [0, 1, 2, 3, 4, 5, 6]

    for bad in (
        {"time": "7pm", "action": {"on": True}},
        {"time": "08:00", "days": [], "action": {"on": True}},
        {"time": "08:00", "days": [7], "action": {"on": True}},
        {"time": "08:00", "action": {"on": True, "rgbw": [1, 2, 3]}},
        {"time": "08:00", "action": {"on": True, "rgbw": [0, 0, 0, 300]}},
    ):
        with pytest.raises(ValueError):
            normalize_schedule(bad)


def test_cct_bounds_uses_info_then_product_then_default():
    info = SimpleNamespace(cct_min=1800, cct_max=6500)
    assert cct_bounds(info, {}) == (1800, 6500)

    raw = {"product": {"serviceModules": [
        {"identity": "control.light.cct", "properties": [{"minValue": "2000", "maxValue": "5000"}]},
    ]}}
    assert cct_bounds(SimpleNamespace(), raw) == (2000, 5000)
    assert cct_bounds(SimpleNamespace(), {}) == (2700, 6500)


# ── Snapshot and commands ─────────────────────────────────────────────────────

def test_snapshot_merges_state_with_schedules_triggers_and_ip():
    device = FakeDeviceClient(
        status=FakeStatus(online=True, on=True, dimming=128, cct=3000, rgbw=(10, 20, 30, 40)),
    )
    manager, _, _, _ = make_manager({
        "light_schedules": {"dev1": [{
            "id": "s1", "enabled": True, "time": "18:00", "days": [0],
            "action": {"on": True, "brightness": 80},
        }]},
        "light_triggers": {"dev1": {"motion": True, "ding": False}},
        "light_ips": {"dev1": "10.0.0.5"},
    }, device=device)

    snapshot = manager.snapshot()
    assert snapshot["configured"] is True
    assert snapshot["status"] == "ready"
    light = snapshot["lights"][0]
    assert light["name"] == "Porch"
    assert light["on"] is True
    assert light["brightness"] == 50  # dimming is 0-255 internally
    assert light["rgbw"] == [10, 20, 30, 40]
    assert light["cct"] == 3000
    assert light["effects"] == ["Flame", "Sunset"]
    assert light["manual_ip"] == "10.0.0.5"
    assert light["ip"] == "192.168.1.50"
    assert light["triggers"] == {"motion": True, "ding": False}
    assert light["schedules"][0]["id"] == "s1"


def test_snapshot_mode_tracks_effect_colour_and_white():
    manager, dc, _, _ = make_manager()
    dc.status.effect = "Firefly"
    assert manager.snapshot()["lights"][0]["mode"] == "effect"
    asyncio.run(manager.command("dev1", rgbw=[0, 0, 255, 0]))
    assert manager.snapshot()["lights"][0]["mode"] == "color"
    asyncio.run(manager.command("dev1", cct=3500))
    assert manager.snapshot()["lights"][0]["mode"] == "white"
    # A status report from the bulb switches the tracked mode too.
    manager._last_status["dev1"] = manager._status_key(dc.status)
    dc.status.rgbw = (255, 0, 0, 0)
    manager._track_mode("dev1", dc.status)
    assert manager.snapshot()["lights"][0]["mode"] == "color"


def test_snapshot_reports_connecting_when_credentials_saved_but_not_loaded():
    manager, _, _, _ = make_manager()
    manager._status = "not_configured"
    manager._devices.clear()
    assert manager.snapshot()["status"] == "connecting"


def test_command_turns_on_before_brightness_and_effect():
    manager, dc, _, _ = make_manager()
    manager._client = object()

    asyncio.run(manager.command("dev1", brightness=50))
    assert dc.calls[:2] == [("turn_on",), ("brightness", 128)]

    asyncio.run(manager.command("dev1", effect="Flame"))
    assert dc.calls[-1] == ("effect", "Flame")
    assert dc.calls.count(("turn_on",)) == 1  # already on: no extra power command


def test_command_validates_light_state_values_and_names():
    manager, dc, _, _ = make_manager()
    manager._client = object()

    dc.status.online = False
    with pytest.raises(LightError):
        asyncio.run(manager.command("dev1", power=True))
    dc.status.online = True

    with pytest.raises(LightError):
        asyncio.run(manager.command("dev1", effect="Missing"))
    with pytest.raises(LightError):
        asyncio.run(manager.command("dev1", cct=1200))
    with pytest.raises(LightError):
        asyncio.run(manager.command("dev1", rgbw=[1, 2, 3]))
    with pytest.raises(LightError):
        asyncio.run(manager.command("dev1", power=False, brightness=50))
    with pytest.raises(KeyError):
        asyncio.run(manager.command("other", power=True))


def test_command_requires_cloud_for_effects():
    manager, dc, _, _ = make_manager()
    manager._client = None
    with pytest.raises(LightError):
        asyncio.run(manager.command("dev1", effect="Flame"))


# ── Scheduler and Ring triggers ───────────────────────────────────────────────

def test_schedules_fire_once_per_minute_for_the_right_weekday():
    manager, dc, _, _ = make_manager({
        "light_schedules": {"dev1": [
            {"id": "s1", "enabled": True, "time": "18:30", "days": [0],
             "action": {"on": True, "brightness": 70, "effect": "Flame"}},
            {"id": "s2", "enabled": True, "time": "18:30", "days": [1],
             "action": {"on": False}},
        ]},
    })
    manager._client = object()

    monday = datetime(2026, 12, 14, 18, 30)
    assert asyncio.run(manager.run_schedules(monday)) == ["dev1:s1"]
    assert ("turn_on",) in dc.calls
    assert ("brightness", 178) in dc.calls
    assert ("effect", "Flame") in dc.calls

    # Same minute again from the 15 s tick: must not run twice.
    assert asyncio.run(manager.run_schedules(monday)) == []

    tuesday = datetime(2026, 12, 15, 18, 30)
    assert asyncio.run(manager.run_schedules(tuesday)) == ["dev1:s2"]
    assert ("turn_off",) in dc.calls


def test_ring_triggers_only_turn_on_configured_lights_that_are_off():
    manager, dc, _, _ = make_manager({
        "light_triggers": {"dev1": {"motion": True, "ding": False}},
    })
    asyncio.run(manager.on_ring_event("ding"))
    assert dc.calls == []

    asyncio.run(manager.on_ring_event("motion"))
    assert dc.calls == [("turn_on",)]

    # A light that is already on (for example running Flame) stays untouched.
    dc.calls.clear()
    asyncio.run(manager.on_ring_event("motion"))
    assert dc.calls == []


# ── API routes ────────────────────────────────────────────────────────────────

def test_settings_routes_store_hidden_aidot_credentials(app, monkeypatch):
    manager, _, _, _ = make_manager()
    monkeypatch.setattr(app, "lights", manager)

    request = app.SettingsRequest(
        aidot_username=" user@example.com ", aidot_password="secret",
        aidot_country="de",
    )
    asyncio.run(app.save_settings_route(request))

    stored = app.load_settings()
    assert stored["aidot_username"] == "user@example.com"
    assert stored["aidot_password"] == "secret"
    assert stored["aidot_country"] == "DE"

    public = asyncio.run(app.get_settings())
    assert public["aidot_username"] == "user@example.com"
    assert public["aidot_password_set"] is True
    assert public["aidot_country"] == "DE"
    assert "aidot_password" not in public

    # Re-saving other settings without a password keeps the stored password.
    asyncio.run(app.save_settings_route(app.SettingsRequest(
        aidot_username="user@example.com", aidot_country="DE",
        record_duration=90,
    )))
    assert app.load_settings()["aidot_password"] == "secret"


def test_configure_light_route_saves_ip_schedules_and_triggers(app, monkeypatch):
    app.save_settings({**app.SETTINGS_DEFAULTS, **BASE_SETTINGS})
    manager, dc, _, _ = make_manager(get_settings=app.load_settings)
    manager._locks["dev1"] = asyncio.Lock()
    monkeypatch.setattr(app, "lights", manager)

    request = app.LightConfigRequest(
        ip="192.168.1.99",
        motion=True,
        ding=False,
        schedules=[app.LightSchedule(
            time="07:05", days=[0, 2],
            action=app.LightAction(on=True, brightness=40, effect="Flame"),
        )],
    )
    snapshot = asyncio.run(app.configure_light("dev1", request))

    light = snapshot["lights"][0]
    assert light["manual_ip"] == "192.168.1.99"
    assert light["ip"] == "192.168.1.99"
    assert light["triggers"] == {"motion": True, "ding": False}
    schedule = light["schedules"][0]
    assert schedule["time"] == "07:05"
    assert schedule["days"] == [0, 2]
    assert schedule["id"]
    assert schedule["action"] == {"on": True, "brightness": 40, "effect": "Flame"}

    stored = app.load_settings()
    assert stored["light_ips"] == {"dev1": "192.168.1.99"}
    assert stored["light_triggers"]["dev1"] == {"motion": True, "ding": False}

    with pytest.raises(HTTPException) as bad_ip:
        asyncio.run(app.configure_light("dev1", app.LightConfigRequest(ip="not-an-ip")))
    assert bad_ip.value.status_code == 400

    with pytest.raises(HTTPException) as bad_time:
        asyncio.run(app.configure_light("dev1", app.LightConfigRequest(
            schedules=[app.LightSchedule(
                time="25:99", action=app.LightAction(on=False))])))
    assert bad_time.value.status_code == 400

    with pytest.raises(HTTPException) as unknown:
        asyncio.run(app.configure_light("nope", app.LightConfigRequest(motion=True)))
    assert unknown.value.status_code == 404


def test_light_command_route_maps_errors(app, monkeypatch):
    manager, dc, _, _ = make_manager()
    manager._client = object()
    monkeypatch.setattr(app, "lights", manager)

    result = asyncio.run(app.light_command("dev1", app.LightCommandRequest(power=True)))
    assert result["success"] is True
    assert result["light"]["on"] is True

    with pytest.raises(HTTPException) as offline:
        asyncio.run(app.light_command("dev1", app.LightCommandRequest(effect="Missing")))
    assert offline.value.status_code == 400

    with pytest.raises(HTTPException) as unknown:
        asyncio.run(app.light_command("nope", app.LightCommandRequest(power=True)))
    assert unknown.value.status_code == 404

    with pytest.raises(HTTPException) as conflict:
        asyncio.run(app.light_command(
            "dev1", app.LightCommandRequest(power=False, brightness=50)))
    assert conflict.value.status_code == 400
