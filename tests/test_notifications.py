"""Push notification images, tap links, and signed snapshot URLs."""

import asyncio
import json
import time

import pytest


def client(app):
    from fastapi.testclient import TestClient
    return TestClient(app.app)      # no context manager: skips lifespan/MQTT


class FakeResponse:
    def __init__(self, status_code=200, text="ok"):
        self.status_code = status_code
        self.text = text


class FakeClient:
    def __init__(self, calls, put_status=200, put_text="ok"):
        self.calls = calls
        self.put_status = put_status
        self.put_text = put_text

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def post(self, url, **kwargs):
        self.calls.append(("POST", url, kwargs))
        return FakeResponse()

    async def put(self, url, **kwargs):
        self.calls.append(("PUT", url, kwargs))
        return FakeResponse(self.put_status, self.put_text)


def test_ntfy_text_notification_sends_click_and_dashboard_action(app, monkeypatch):
    calls = []
    monkeypatch.setattr(app.httpx, "AsyncClient", lambda *a, **kw: FakeClient(calls))

    ok, detail = asyncio.run(app.post_notification(
        "https://ntfy.sh/topic", "Title", "Body",
        click_url="https://dash.example/snapshot.jpg",
        action_url="https://dash.example/",
    ))

    assert ok and detail == "HTTP 200"
    method, url, kwargs = calls[0]
    assert method == "POST"
    assert url == "https://ntfy.sh/topic"
    assert kwargs["headers"]["Title"] == "Title"
    assert kwargs["headers"]["Click"] == "https://dash.example/snapshot.jpg"
    assert kwargs["headers"]["Actions"] == (
        "view, Open dashboard, https://dash.example/, clear=true")
    assert kwargs["content"] == b"Body"


def test_ntfy_notification_uploads_the_snapshot_bytes(app, monkeypatch):
    calls = []
    monkeypatch.setattr(app.httpx, "AsyncClient", lambda *a, **kw: FakeClient(calls))

    ok, _ = asyncio.run(app.post_notification(
        "https://ntfy.sh/topic", "Title", "Body",
        image_bytes=b"\xff\xd8jpeg",
        click_url="https://dash.example/snapshot.jpg",
        action_url="https://dash.example/",
    ))

    assert ok
    method, url, kwargs = calls[0]
    assert method == "PUT"
    assert url == "https://ntfy.sh/topic"
    assert kwargs["headers"]["Title"] == "Title"
    assert kwargs["headers"]["Message"] == "Body"
    assert kwargs["headers"]["Filename"] == "snapshot.jpg"
    assert kwargs["headers"]["Content-Type"] == "image/jpeg"
    assert kwargs["headers"]["Click"] == "https://dash.example/snapshot.jpg"
    assert kwargs["headers"]["Actions"] == (
        "view, Open dashboard, https://dash.example/, clear=true")
    assert kwargs["content"] == b"\xff\xd8jpeg"


def test_ntfy_encodes_non_ascii_image_headers(app, monkeypatch):
    calls = []
    monkeypatch.setattr(app.httpx, "AsyncClient", lambda *a, **kw: FakeClient(calls))

    ok, _ = asyncio.run(app.post_notification(
        "https://ntfy.sh/topic", "Tür", "Bewegung an der Haustür",
        image_bytes=b"\xff\xd8jpeg"))

    assert ok
    headers = calls[0][2]["headers"]
    assert headers["Title"].startswith("=?UTF-8?B?")
    assert headers["Message"].startswith("=?UTF-8?B?")


def test_ntfy_falls_back_to_text_when_the_image_is_rejected(
        app, monkeypatch, capsys):
    calls = []
    monkeypatch.setattr(
        app.httpx, "AsyncClient",
        lambda *a, **kw: FakeClient(
            calls, put_status=413, put_text="attachments not allowed"))

    ok, _ = asyncio.run(app.post_notification(
        "https://ntfy.sh/topic", "Title", "Body", image_bytes=b"\xff\xd8jpeg"))

    assert ok
    assert [call[0] for call in calls] == ["PUT", "POST"]
    assert calls[1][2]["headers"]["Title"] == "Title"
    assert calls[1][2]["content"] == b"Body"
    out = capsys.readouterr().out
    assert "ntfy image upload failed: HTTP 413 (attachments not allowed)" in out
    assert "sending text only" in out


def test_ntfy_fallback_warning_redacts_the_notification_url(
        app, monkeypatch, capsys):
    calls = []
    url = "https://ntfy.sh/my-secret-topic"
    monkeypatch.setattr(
        app.httpx, "AsyncClient",
        lambda *a, **kw: FakeClient(
            calls, put_status=413,
            put_text=f"rejected {url} and ?token=secret-token"))

    ok, _ = asyncio.run(app.post_notification(
        url, "Title", "Body", image_bytes=b"\xff\xd8jpeg"))

    assert ok
    out = capsys.readouterr().out
    assert "my-secret-topic" not in out
    assert "secret-token" not in out
    assert "<notification URL>" in out
    assert "token=<redacted>" in out


def test_ntfy_fallback_warning_redacts_a_url_across_the_length_cut(
        app, monkeypatch, capsys):
    calls = []
    url = "https://ntfy.sh/my-secret-topic"
    monkeypatch.setattr(
        app.httpx, "AsyncClient",
        lambda *a, **kw: FakeClient(
            calls, put_status=413, put_text="x" * 190 + " " + url + "/extra"))

    ok, _ = asyncio.run(app.post_notification(
        url, "Title", "Body", image_bytes=b"\xff\xd8jpeg"))

    assert ok
    out = capsys.readouterr().out
    assert "my-secret-topic" not in out
    assert "ntfy image upload failed: HTTP 413" in out


def test_notification_error_redacts_a_url_across_the_length_cut(
        app, monkeypatch):
    class RejectingClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            return FakeResponse(413, "x" * 190 + " " + url + "/extra")

    monkeypatch.setattr(
        app.httpx, "AsyncClient", lambda *a, **kw: RejectingClient())
    url = "https://ntfy.sh/my-secret-topic"

    ok, detail = asyncio.run(app.post_notification(url, "Title", "Body"))

    assert not ok
    assert "my-secret-topic" not in detail
    assert "HTTP 413" in detail


def test_notification_errors_do_not_print_the_url(app, monkeypatch):
    class FailingClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            raise OSError(f"failed for {url}")

    monkeypatch.setattr(app.httpx, "AsyncClient", lambda *a, **kw: FailingClient())

    for url in ("https://gotify.example/message?token=secret",
                "gotify.example/message?token=secret"):
        ok, detail = asyncio.run(app.post_notification(url, "Title", "Body"))
        assert not ok
        assert "secret" not in detail
        assert "<notification URL>" in detail


def test_gotify_notification_sends_image_and_click(app, monkeypatch):
    calls = []
    monkeypatch.setattr(app.httpx, "AsyncClient", lambda *a, **kw: FakeClient(calls))

    ok, _ = asyncio.run(app.post_notification(
        "https://gotify.example/message?token=x", "Title", "Body",
        image_url="https://dash.example/snapshot.jpg",
        click_url="https://dash.example/",
    ))

    assert ok
    method, _, kwargs = calls[0]
    assert method == "POST"
    notification = kwargs["json"]["extras"]["client::notification"]
    assert notification["bigImageUrl"] == "https://dash.example/snapshot.jpg"
    assert notification["click"]["url"] == "https://dash.example/"


def test_send_notification_adds_snapshot_and_click(app, monkeypatch):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "notify_url": "https://gotify.example/message?token=x",
        "public_url": "https://dash.example:8443",
        "camera_names": {"cam1": "Front Door"},
    })
    app.store_snapshot("cam1", b"\xff\xd8jpeg")
    captured = {}

    async def fake(url, title, body, image_url=None, image_bytes=None,
                   click_url=None, action_url=None):
        captured.update(url=url, title=title, body=body, image_url=image_url,
                        image_bytes=image_bytes, click_url=click_url,
                        action_url=action_url)
        return True, "HTTP 200"

    monkeypatch.setattr(app, "post_notification", fake)
    asyncio.run(app.send_notification({
        "id": "e1", "device_id": "cam1", "kind": "motion",
        "person_detected": True,
    }))

    assert captured["title"] == "Person Detected"
    assert "Front Door" in captured["body"]
    prefix = "https://dash.example:8443/api/notification/snapshot/cam1?token="
    assert captured["image_url"].startswith(prefix)
    assert captured["click_url"].startswith(prefix)
    assert captured["click_url"] != captured["image_url"]
    assert captured["action_url"] == "https://dash.example:8443/"
    image_token = captured["image_url"].split("?token=", 1)[1]
    click_token = captured["click_url"].split("?token=", 1)[1]
    image_exp = json.loads(app._b64url_decode(image_token.split(".")[0]))["exp"]
    click_exp = json.loads(app._b64url_decode(click_token.split(".")[0]))["exp"]
    assert click_exp - image_exp >= 80000


def test_ntfy_send_notification_opens_snapshot_and_dashboard_button(app, monkeypatch):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "notify_url": "https://ntfy.sh/topic",
        "public_url": "https://dash.example:8443",
    })
    app.store_snapshot("cam1", b"\xff\xd8jpeg")
    captured = {}

    async def fake(url, title, body, image_url=None, image_bytes=None,
                   click_url=None, action_url=None):
        captured.update(image_url=image_url, image_bytes=image_bytes,
                        click_url=click_url, action_url=action_url)
        return True, "HTTP 200"

    monkeypatch.setattr(app, "post_notification", fake)
    asyncio.run(app.send_notification({
        "id": "e1", "device_id": "cam1", "kind": "motion",
    }))

    assert captured["image_url"] is None
    assert captured["image_bytes"] == b"\xff\xd8jpeg"
    assert captured["click_url"].startswith(
        "https://dash.example:8443/api/notification/snapshot/cam1?token=")
    assert captured["action_url"] == "https://dash.example:8443/"


def test_send_notification_waits_for_a_new_snapshot(app, monkeypatch):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "notify_url": "https://ntfy.sh/topic",
        "public_url": "https://dash.example:8443",
    })
    app.snapshots["cam1"] = b"old"
    app._snapshot_times["cam1"] = time.time() - 30
    captured = {}

    async def fake(url, title, body, image_url=None, image_bytes=None,
                   click_url=None, action_url=None):
        captured.update(image_url=image_url, image_bytes=image_bytes)
        return True, "HTTP 200"

    async def fake_sleep(_):
        app.store_snapshot("cam1", b"new")

    monkeypatch.setattr(app, "post_notification", fake)
    monkeypatch.setattr(app.asyncio, "sleep", fake_sleep)
    asyncio.run(app.send_notification({
        "id": "e1", "device_id": "cam1", "kind": "motion",
    }))

    assert captured["image_bytes"] == b"new"


def test_send_notification_does_not_send_an_old_snapshot(app, monkeypatch):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "notify_url": "https://ntfy.sh/topic",
    })
    app.snapshots["cam1"] = b"old"
    app._snapshot_times["cam1"] = time.time() - 30
    captured = {}

    async def fake(url, title, body, image_url=None, image_bytes=None,
                   click_url=None, action_url=None):
        captured.update(image_url=image_url, image_bytes=image_bytes)
        return True, "HTTP 200"

    async def fake_sleep(_):
        return None

    monkeypatch.setattr(app, "post_notification", fake)
    monkeypatch.setattr(app.asyncio, "sleep", fake_sleep)
    asyncio.run(app.send_notification({
        "id": "e1", "device_id": "cam1", "kind": "motion",
    }))

    assert captured["image_bytes"] is None


def test_send_notification_without_a_snapshot_keeps_the_click_link(app, monkeypatch):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "notify_url": "https://ntfy.sh/topic",
        "public_url": "https://dash.example",
    })
    app.snapshots.clear()
    captured = {}

    async def fake(url, title, body, image_url=None, image_bytes=None,
                   click_url=None, action_url=None):
        captured.update(image_url=image_url, image_bytes=image_bytes,
                        click_url=click_url, action_url=action_url)
        return True, "HTTP 200"

    monkeypatch.setattr(app, "post_notification", fake)
    asyncio.run(app.send_notification({
        "id": "e1", "device_id": "cam1", "kind": "ding",
    }))

    assert captured["image_url"] is None
    assert captured["image_bytes"] is None
    assert captured["click_url"] == "https://dash.example/"
    assert captured["action_url"] is None


def test_send_notification_without_a_public_url_still_sends_image_bytes(app, monkeypatch):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "notify_url": "https://ntfy.sh/topic",
    })
    app.store_snapshot("cam1", b"\xff\xd8jpeg")
    captured = {}

    async def fake(url, title, body, image_url=None, image_bytes=None,
                   click_url=None, action_url=None):
        captured.update(image_url=image_url, image_bytes=image_bytes,
                        click_url=click_url, action_url=action_url)
        return True, "HTTP 200"

    monkeypatch.setattr(app, "post_notification", fake)
    asyncio.run(app.send_notification({
        "id": "e1", "device_id": "cam1", "kind": "motion",
    }))

    assert captured["image_url"] is None
    assert captured["image_bytes"] == b"\xff\xd8jpeg"
    assert captured["click_url"] is None
    assert captured["action_url"] is None


def test_public_url_setting_wins(app):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "public_url": "https://dash.example:8443/",
    })
    assert app._public_base_url() == "https://dash.example:8443"


def test_public_url_falls_back_to_the_https_host(app):
    app.RING_OFF_HTTPS_HOST = "door.example.com"
    app.RING_OFF_HTTPS_PORT = 9443
    assert app._public_base_url() == "https://door.example.com:9443"


def test_public_url_env_wins_over_the_https_host(app):
    app.RING_OFF_PUBLIC_URL = "https://public.example"
    app.RING_OFF_HTTPS_HOST = "door.example.com"
    assert app._public_base_url() == "https://public.example"


@pytest.mark.parametrize("value", [
    "javascript:alert(1)",
    "https://dash.example/?",
    "https://dash.example/#",
    "https://dash.example:abc",
    "https://dash.example:",
    "https://dash.example:0",
    "https://dash.example/a,b",
    "https://dash.example/a;b",
    "https://dash.example/a b",
])
def test_invalid_public_url_is_ignored(app, value):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "public_url": value,
    })
    assert app._public_base_url() == ""


def test_snapshot_token_is_device_bound_and_tamper_evident(app):
    token = app._snapshot_token("cam1")
    assert app._verify_snapshot_token(token) == "cam1"
    assert app._verify_snapshot_token(token + "x") is None
    assert app._verify_snapshot_token(app._snapshot_token("cam2")) == "cam2"


def test_snapshot_token_survives_a_secret_cache_reset(app):
    token = app._snapshot_token("cam1")
    app._notification_secret_cache = None
    assert app._verify_snapshot_token(token) == "cam1"


def test_expired_snapshot_token_is_rejected(app):
    assert app._verify_snapshot_token(app._snapshot_token("cam1", ttl=-1)) is None


def test_notification_snapshot_works_without_a_login_cookie(app):
    app.save_settings({**app.SETTINGS_DEFAULTS, "app_password_hash": "hash"})
    app.snapshots["cam1"] = b"\xff\xd8jpeg"
    token = app._snapshot_token("cam1")

    response = client(app).get(f"/api/notification/snapshot/cam1?token={token}")

    assert response.status_code == 200
    assert response.content == b"\xff\xd8jpeg"
    assert response.headers["content-type"] == "image/jpeg"


def test_notification_snapshot_rejects_a_bad_token(app):
    app.save_settings({**app.SETTINGS_DEFAULTS, "app_password_hash": "hash"})
    app.snapshots["cam1"] = b"\xff\xd8jpeg"

    response = client(app).get("/api/notification/snapshot/cam1?token=bad")

    assert response.status_code == 403


def test_notification_snapshot_rejects_a_token_for_another_device(app):
    app.save_settings({**app.SETTINGS_DEFAULTS, "app_password_hash": "hash"})
    app.snapshots["cam1"] = b"\xff\xd8jpeg"
    token = app._snapshot_token("cam2")

    response = client(app).get(f"/api/notification/snapshot/cam1?token={token}")

    assert response.status_code == 403


def test_notification_snapshot_is_404_without_an_image(app):
    app.save_settings({**app.SETTINGS_DEFAULTS, "app_password_hash": "hash"})
    token = app._snapshot_token("cam1")

    response = client(app).get(f"/api/notification/snapshot/cam1?token={token}")

    assert response.status_code == 404


def test_public_url_is_saved_and_returned(app):
    request = app.SettingsRequest(public_url="https://dash.example:8443/")
    asyncio.run(app.save_settings_route(request))

    assert app.load_settings()["public_url"] == "https://dash.example:8443"
    assert asyncio.run(app.get_settings())["public_url"] == "https://dash.example:8443"


def test_invalid_public_url_is_rejected(app):
    request = app.SettingsRequest(public_url="ftp://dash.example")
    with pytest.raises(app.HTTPException) as exc:
        asyncio.run(app.save_settings_route(request))

    assert exc.value.status_code == 400


def test_public_url_is_preserved_when_not_sent(app):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "public_url": "https://dash.example",
    })
    request = app.SettingsRequest(notify_url="https://ntfy.sh/topic")
    asyncio.run(app.save_settings_route(request))

    assert app.load_settings()["public_url"] == "https://dash.example"
