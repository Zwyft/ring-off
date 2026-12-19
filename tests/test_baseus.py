"""The Baseus sign-in: terms, saving the account, and a bridge file that fails.

The cloud call itself is replaced in every test, so nothing reaches the network.
"""

import json

import pytest
import yaml
from fastapi.testclient import TestClient


@pytest.fixture
def baseus_env(app, tmp_path, monkeypatch):
    """A stand-in for ~/baseus-stack/.env, as the container sees it."""
    path = tmp_path / "bridge" / ".env"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "BASEUS_ACCOUNT=\n"
        "BASEUS_PASSWORD=\n"
        "BASEUS_REGION=US\n"
        "BASEUS_TRANSPORT=cloud\n"
    )
    monkeypatch.setattr(app, "BASEUS_ENV_FILE", path)
    return path


@pytest.fixture
def cloud(app, monkeypatch):
    """Records the call and answers like a successful Baseus sign-in."""
    seen = {}

    def fake_discover(account, password, region="US"):
        seen.update(account=account, password=password, region=region)
        return "US", [
            {"name": "Jake's Room", "slug": "jake-s-room"},
            {"name": "Garage", "slug": "garage"},
        ]

    monkeypatch.setattr(app.baseus_cloud, "discover_cameras", fake_discover)
    monkeypatch.setattr(app, "_go2rtc_restart", lambda: True)
    return seen




def post_login(app, **overrides):
    body = {"account": "jake@example.com", "password": "hunter2",
            "region": "US", "accept_terms": True}
    body.update(overrides)
    return TestClient(app.app).post("/api/baseus/login", json=body)


def test_the_terms_must_be_accepted(app, baseus_env, cloud):
    response = post_login(app, accept_terms=False)

    assert response.status_code == 400
    assert "terms" in response.json()["detail"].lower()
    assert cloud == {}, "the cloud must not be called before the terms are accepted"


def test_a_refused_login_is_reported_and_nothing_is_saved(app, baseus_env, monkeypatch):
    def refuse(*args, **kwargs):
        raise app.baseus_cloud.BaseusError("Baseus refused the login: wrong password")

    monkeypatch.setattr(app.baseus_cloud, "discover_cameras", refuse)

    response = post_login(app)

    assert response.status_code == 400
    assert "wrong password" in response.json()["detail"]
    assert app.load_settings().get("baseus_account", "") == ""


def test_a_sign_in_saves_the_account_and_the_bridge_file(app, baseus_env, cloud):
    response = post_login(app, account="  jake@example.com  ")

    assert response.status_code == 200
    assert response.json() == {"success": True, "region": "US",
                               "cameras": ["Jake's Room", "Garage"],
                               "bridge": "restarts with the new account within a few seconds"}

    stored = app.load_settings()
    assert stored["baseus_account"] == "jake@example.com"
    assert stored["baseus_region"] == "US"
    assert "baseus_password" not in stored, "the password belongs in the bridge file only"
    assert stored["baseus_terms_accepted"], "the acceptance time must be recorded"

    written = baseus_env.read_text()
    assert "BASEUS_ACCOUNT=jake@example.com" in written
    assert "BASEUS_PASSWORD=hunter2" in written
    assert "BASEUS_TRANSPORT=cloud" in written, "other bridge settings must survive"


def test_a_missing_bridge_file_fails_the_sign_in(app, tmp_path, monkeypatch, cloud):
    monkeypatch.setattr(app, "BASEUS_ENV_FILE", tmp_path / "nowhere" / ".env")

    response = post_login(app)

    assert response.status_code == 500
    assert "bridge file" in response.json()["detail"]
    assert "Nothing was saved" in response.json()["detail"]
    assert app.load_settings().get("baseus_account", "") == ""


def test_an_unwritable_bridge_file_fails_the_sign_in(app, baseus_env, monkeypatch, cloud):
    def refuse(self, *args, **kwargs):
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(type(baseus_env), "write_text", refuse)

    response = post_login(app)

    assert response.status_code == 500
    assert "could not be written" in response.json()["detail"]
    assert app.load_settings().get("baseus_account", "") == ""


def test_sign_in_adds_the_baseus_streams_to_go2rtc(app, baseus_env, cloud):
    response = post_login(app)

    assert response.status_code == 200
    streams = yaml.safe_load(app.GO2RTC_CONFIG.read_text())["streams"]
    for name, slug in (("baseus_jake_s_room", "jake-s-room"),
                       ("baseus_garage", "garage")):
        src = streams[name]
        assert src.startswith("exec:ffmpeg ")
        assert f"-i rtsp://host.docker.internal:8554/{slug} " in src
        assert "-analyzeduration 200000 -probesize 131072" in src
        assert "-timeout 330000000" in src
        assert "-c:v libx264" in src
        assert src.endswith("{output}#starttimeout=330")
    names = app.load_settings()["baseus_camera_names"]
    assert names["baseus_jake_s_room"] == "Jake's Room"
    assert names["baseus_garage"] == "Garage"


def test_changed_streams_restart_go2rtc(app, baseus_env, cloud, monkeypatch):
    calls = []
    monkeypatch.setattr(app, "_go2rtc_restart", lambda: calls.append(True) or True)

    response = post_login(app)

    assert response.status_code == 200
    assert calls == [True], "the running go2rtc must reload the new stream lines"


def test_unchanged_streams_do_not_restart_go2rtc(app, baseus_env, cloud, monkeypatch):
    post_login(app)
    calls = []
    monkeypatch.setattr(app, "_go2rtc_restart", lambda: calls.append(True) or True)

    app.sync_baseus_streams([
        {"name": "Jake's Room", "slug": "jake-s-room"},
        {"name": "Garage", "slug": "garage"},
    ])

    assert calls == []


def test_old_baseus_stream_line_is_replaced(app, baseus_env, cloud):
    app.GO2RTC_CONFIG.parent.mkdir(parents=True, exist_ok=True)
    app.GO2RTC_CONFIG.write_text(
        "streams:\n"
        "  baseus_garage: ffmpeg:rtsp://host.docker.internal:8554/garage#video=h264#timeout=240\n"
    )

    response = post_login(app)

    assert response.status_code == 200
    streams = yaml.safe_load(app.GO2RTC_CONFIG.read_text())["streams"]
    assert streams["baseus_garage"].startswith("exec:ffmpeg ")
    assert "#video=h264#timeout=240" not in streams["baseus_garage"]
    assert "baseus_jake_s_room" in streams


def test_timeout_setting_controls_both_timeouts(app, baseus_env, cloud, monkeypatch):
    monkeypatch.setattr(app, "BASEUS_FFMPEG_TIMEOUT", "45")

    post_login(app)

    src = yaml.safe_load(app.GO2RTC_CONFIG.read_text())["streams"]["baseus_garage"]
    assert "-timeout 45000000 " in src
    assert src.endswith("{output}#starttimeout=45")


def test_invalid_timeout_falls_back_to_default(app, baseus_env, cloud, monkeypatch):
    monkeypatch.setattr(app, "BASEUS_FFMPEG_TIMEOUT", "not-a-number")

    response = post_login(app)

    assert response.status_code == 200
    src = yaml.safe_load(app.GO2RTC_CONFIG.read_text())["streams"]["baseus_garage"]
    assert "-timeout 330000000 " in src
    assert src.endswith("{output}#starttimeout=330")


def test_the_answer_says_the_bridge_picks_the_account_up(app, baseus_env, cloud):
    """The bridge watches its env file, so the wizard must not claim a restart."""
    response = post_login(app)

    assert response.status_code == 200
    assert "restarts with the new account" in response.json()["bridge"]


def test_a_missing_bridge_client_is_reported(app, baseus_env, tmp_path, monkeypatch):
    """Without the mounted bridge source the wizard must say so, not guess."""
    monkeypatch.setenv("BASEUS_BRIDGE_SOURCE", str(tmp_path / "empty"))

    response = post_login(app)

    assert response.status_code == 400
    assert "not mounted" in response.json()["detail"]
    assert app.load_settings().get("baseus_account", "") == ""


def test_the_wizard_keeps_no_copy_of_the_baseus_client(app):
    """One client only: the bridge owns the login, the keys and the regions."""
    from pathlib import Path

    source = Path(app.baseus_cloud.__file__).read_text(encoding="utf-8")

    for copied in ("BEGIN PUBLIC KEY", "baseussecurity.com", "AUTH_HOSTS",
                   "XM_APP_SECRET", "SIGN_SALT"):
        assert copied not in source, f"{copied} belongs to the bridge, not the webapp"
    assert "baseus_bridge.cloud" in source, "the bridge client must be imported"


def test_state_reports_nothing_before_a_sign_in(app, baseus_env):
    state = TestClient(app.app).get("/api/baseus/state").json()

    assert state["configured"] is False
    assert state["account"] == ""
    assert state["region"] == "US"


def test_state_reports_the_saved_account(app, baseus_env, cloud):
    post_login(app)

    state = TestClient(app.app).get("/api/baseus/state").json()

    assert state["configured"] is True
    assert state["account"] == "jake@example.com"
    assert state["region"] == "US"
    assert state["terms_accepted"]
    assert "hunter2" not in json.dumps(state), "the password must never be returned"


# ── Baseus control tab ───────────────────────────────────────────────────────

def test_right_lens_streams_are_added_but_kept_out_of_the_camera_grid(app, baseus_env, cloud, monkeypatch):
    import asyncio

    post_login(app)
    streams = yaml.safe_load(app.GO2RTC_CONFIG.read_text())["streams"]
    for name, slug in (("baseus_jake_s_room_right", "jake-s-room-right"),
                       ("baseus_garage_right", "garage-right")):
        assert f"-i rtsp://host.docker.internal:8554/{slug} " in streams[name]
    assert app.load_settings()["baseus_right_streams"] == {
        "baseus_jake_s_room_right": "baseus_jake_s_room",
        "baseus_garage_right": "baseus_garage",
    }

    class Response:
        @staticmethod
        def json():
            return {
                "front_door": {"producers": []},
                "baseus_jake_s_room": {"producers": []},
                "baseus_jake_s_room_right": {"producers": []},
            }

    class Client:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url): return Response()

    monkeypatch.setattr(app.httpx, "AsyncClient", lambda **kw: Client())
    cameras = asyncio.run(app.get_cameras())
    ids = [camera["id"] for camera in cameras]
    assert "baseus_jake_s_room" in ids
    assert "baseus_jake_s_room_right" not in ids


def test_alaw_conversion_matches_g711_vectors():
    import struct

    import baseus_control

    values = [0, 1, -1, 15, -16, 100, -100, 255, -256, 256, -257, 511, 512,
              1024, 4096, 16384, 32767, -32768]
    raw = b"".join(struct.pack("<h", value) for value in values)
    assert list(baseus_control.pcm16le_to_alaw(raw)) == [
        213, 213, 85, 213, 85, 211, 83, 218, 90, 197, 69, 202, 245, 229,
        133, 165, 170, 42,
    ]


def test_setting_payloads_match_the_app_protocol():
    import baseus_control

    state = {
        "NightVisionMode": 1,
        "SpotlightBrightness": 25,
        "PIRList": [{"PIR": {"pir_state": 1, "pir_sen": 78}, "channel": 0}],
        "autoRespond": {"auto_respond_switch": 0, "auto_respond_from": 32400,
                        "auto_respond_to": 75600, "auto_respond_voice": 0,
                        "auto_respond_week": 62},
    }
    assert baseus_control.build_setting_payload(state, "night_vision", 2) == (
        {"NightVisionMode": 2}, "")
    assert baseus_control.build_setting_payload(state, "spotlight", True) == (
        {"vision_state": 5, "spotlight_bri": 25}, "VisualSwitch")
    payload, action = baseus_control.build_setting_payload(state, "motion_sensitivity", 55)
    assert action == ""
    assert payload == {"PIR": {"pir_state": 1, "pir_sen": 55}}
    payload, action = baseus_control.build_setting_payload(
        state, "auto_respond", {"switch": True, "from": 3600})
    assert action == ""
    assert payload["autoRespond"] == {
        "auto_respond_switch": 1, "auto_respond_from": 3600,
        "auto_respond_to": 75600, "auto_respond_voice": 0,
        "auto_respond_week": 62,
    }
    payload, action = baseus_control.build_setting_payload(state, "quick_reply", 2)
    assert (payload, action) == ({"action": 1, "quick_id": 2}, "PlayQuickReply")
    assert baseus_control.settings_from_state(state)["motion_sensitivity"] == 78


def test_control_manager_sends_and_confirms_a_setting(tmp_path, monkeypatch):
    import threading
    import time

    import baseus_control

    env_file = tmp_path / ".env"
    env_file.write_text("BASEUS_ACCOUNT=a@b.c\nBASEUS_PASSWORD=pw\nBASEUS_REGION=US\n")

    class Info:
        rc = 0

    class FakeCloud:
        def login(self): pass

        def discover_cameras(self):
            cam = type("Cam", (), {})()
            cam.slug = "jake-s-room"
            cam.name = "Jake's Room"
            cam.camera_sn = "SN123"
            cam.product_id = "PID"
            cam.wake_key = "WK"
            cam.channel = 0
            cam.extra = {"device_info": {
                "NightVisionMode": 1, "SpotlightBrightness": 25,
                "PIRList": [{"PIR": {"pir_state": 1, "pir_sen": 78}, "channel": 0}],
            }}
            return [cam]

        def mqtt_config(self):
            return {"host": "broker", "port": 8883, "username": "u",
                    "password": "p", "client_id": "cid", "publish": "pub",
                    "subscribe": "sub"}

    manager = baseus_control.BaseusControlManager(
        env_file=env_file, cloud_factory=lambda env: FakeCloud())

    class FakeClient:
        def __init__(self):
            self.published = []

        def username_pw_set(self, *a): pass
        def tls_set(self): pass
        def reconnect_delay_set(self, **kw): pass
        def connect_async(self, *a, **kw): pass

        def loop_start(self):
            self.on_connect(self, None, None, 0, None)
            Sub = type("Sub", (), {"is_failure": False})
            self.on_subscribe(self, None, 1, [Sub()], None)

        def subscribe(self, topic, qos=1):
            self.topic = topic

        def publish(self, topic, payload, qos=1):
            body = json.loads(payload)
            self.published.append(body)
            seq = body["seq"]

            def reply():
                manager._on_message({
                    "method": ("AppActionReply" if body.get("method") == "AppAction"
                               else "AppControlReply"),
                    "actionId": body.get("actionId"),
                    "seq": seq, "result": True,
                    "expands": body["expands"], "payload": body["payload"],
                })

            if body.get("method") == "AppAction":
                # Broker status reply first, then the camera's real answer.
                threading.Timer(0.01, lambda: manager._on_message({
                    "method": "AppActionReply", "actionId": body.get("actionId"),
                    "seq": seq, "result": True, "payload": {"status": 1},
                    "expands": {"sn": "SN123"},
                })).start()
                if body.get("actionId") == "WatchDevice":
                    threading.Timer(0.03, lambda: manager._on_message({
                        "method": "AppActionReply", "actionId": "WatchDevice",
                        "seq": seq, "result": True, "payload": {"result": 1},
                        "expands": {"sn": "SN123"},
                    })).start()
                else:
                    threading.Timer(0.03, reply).start()
            else:
                threading.Timer(0.02, reply).start()
            return Info()

        def disconnect(self): pass
        def loop_stop(self): pass

    fake = FakeClient()
    monkeypatch.setattr(manager, "_new_client", lambda params: fake)
    manager.start()
    try:
        deadline = time.monotonic() + 5
        while manager.status()["status"] != "connected" and time.monotonic() < deadline:
            time.sleep(0.02)
        assert manager.status()["status"] == "connected"
        payload = manager.cameras_payload()
        assert payload["cameras"][0]["streams"] == {
            "left": "baseus_jake_s_room", "right": "baseus_jake_s_room_right"}
        result = manager.set_value("jake-s-room", "night_vision", 2)
        assert result["settings"]["night_vision"] == 2
        wake_msg = fake.published[-2]
        assert wake_msg["method"] == "AppAction" and wake_msg["actionId"] == "WatchDevice"
        assert wake_msg["expands"]["wake_key"] == "WK"
        sent = fake.published[-1]
        assert sent["method"] == "AppControl"
        assert sent["payload"] == {"NightVisionMode": 2}
        assert sent["expands"]["sn"] == "SN123"
        assert sent["expands"]["productId"] == "PID"
        assert "wake_key" not in sent["expands"]
        spotlight = manager.set_value("jake-s-room", "spotlight", True)
        assert spotlight["settings"]["spotlight"] is True
        assert fake.published[-1]["method"] == "AppAction"
        assert fake.published[-1]["actionId"] == "VisualSwitch"
        assert fake.published[-1]["payload"]["vision_state"] == 5
        assert fake.published[-1]["expands"]["wake_key"] == "WK"
    finally:
        manager.stop()


def test_ptz_rejects_bad_input_before_calling_the_bridge(app, baseus_env, cloud, monkeypatch):
    import baseus_control

    called = []
    async def fake_post(path, **kw):
        called.append((path, kw))
        return {"ok": True}

    monkeypatch.setattr(baseus_control, "bridge_post", fake_post)
    manager = baseus_control.BaseusControlManager(env_file=baseus_env)
    manager._cameras = {"garage": {"slug": "garage", "name": "Garage", "camera_sn": "SN",
                                    "product_id": "P", "wake_key": "", "channel": 0}}
    monkeypatch.setattr(baseus_control, "manager", manager)

    response = TestClient(app.app).post("/api/baseus/control/garage/ptz",
                                        json={"action": "direction", "channel": 0, "direction": 2})
    assert response.status_code == 400
    assert called == []
    response = TestClient(app.app).post("/api/baseus/control/garage/ptz",
                                        json={"action": "direction", "channel": 0, "direction": 5})
    assert response.status_code == 200
    assert called[-1][0] == "/control/garage/ptz"
    assert called[-1][1]["json_body"] == {"action": "direction", "channel": 0, "direction": 5}
