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


# ── Browser web push ──────────────────────────────────────────────────────────

def push_subscription(endpoint="https://push.example/one"):
    return {
        "endpoint": endpoint,
        "expirationTime": None,
        "keys": {"p256dh": "B" * 87, "auth": "A" * 22},
    }


def save_push_subscriptions(app, *subscriptions):
    with app._push_lock:
        app._write_push_subscriptions(list(subscriptions))


def test_vapid_key_is_created_once_and_can_sign(app):
    from py_vapid import Vapid

    public_key = app._vapid_public_key()
    assert app._vapid_public_key() == public_key
    raw = app._b64url_decode(public_key)
    assert len(raw) == 65 and raw[0] == 4
    assert app._vapid_private_key_path().exists()

    key = Vapid.from_file(private_key_file=str(app._vapid_private_key_path()))
    headers = key.sign({"sub": app.RING_OFF_VAPID_SUBJECT,
                        "aud": "https://push.example"})
    assert "Authorization" in headers


def test_push_subscription_endpoints_store_dedupe_and_remove(app):
    session = client(app)
    sub = push_subscription()

    first = session.post("/api/push/subscribe", json=sub)
    assert first.status_code == 200
    assert first.json()["subscriptions"] == 1

    assert session.post("/api/push/subscribe", json=sub).json()["subscriptions"] == 1
    status = session.get("/api/push/key").json()
    assert status["subscriptions"] == 1
    assert status["public_key"] == app._vapid_public_key()

    removed = session.post("/api/push/unsubscribe", json={"endpoint": sub["endpoint"]})
    assert removed.status_code == 200
    assert removed.json()["subscriptions"] == 0
    assert app.load_push_subscriptions() == []


@pytest.mark.parametrize("endpoint", [
    "http://push.example/one",
    "not a url",
    "https://user:pass@push.example/one",
    "",
])
def test_invalid_push_subscription_is_rejected(app, endpoint):
    sub = push_subscription(endpoint)
    assert client(app).post("/api/push/subscribe", json=sub).status_code == 400


def test_push_subscription_with_bad_keys_is_rejected(app):
    sub = push_subscription()
    sub["keys"]["auth"] = ""
    assert client(app).post("/api/push/subscribe", json=sub).status_code == 400


def test_push_endpoints_require_login_when_password_is_set(app):
    app.save_settings({**app.SETTINGS_DEFAULTS, "app_password_hash": "hash"})
    session = client(app)
    assert session.get("/api/push/key").status_code == 401
    assert session.post("/api/push/subscribe", json=push_subscription()).status_code == 401
    assert session.post("/api/push/test", json={}).status_code == 401


def test_send_web_push_posts_payload_and_removes_expired_subscription(app, monkeypatch, capsys):
    save_push_subscriptions(app, push_subscription("https://push.example/ok"),
                            push_subscription("https://push.example/gone"))
    calls = []

    class GoneResponse:
        status_code = 410

    def fake_webpush(subscription_info, data, **kwargs):
        calls.append((subscription_info["endpoint"], json.loads(data), kwargs))
        if subscription_info["endpoint"].endswith("/gone"):
            raise app.WebPushException("gone", response=GoneResponse())
        return object()

    monkeypatch.setattr(app, "webpush", fake_webpush)
    sent, failed = asyncio.run(app.send_web_push(
        "Doorbell", "Doorbell rang at Front Door",
        url="/?camera=front_door&live=1", kind="ding"))

    assert (sent, failed) == (1, 1)
    assert {c[0] for c in calls} == {"https://push.example/ok", "https://push.example/gone"}
    payload = calls[0][1]
    assert payload["title"] == "Doorbell"
    assert payload["body"] == "Doorbell rang at Front Door"
    assert payload["url"] == "/?camera=front_door&live=1"
    assert payload["kind"] == "ding"
    assert payload["icon"] == "/icons/icon-192.png"
    kwargs = calls[0][2]
    assert kwargs["vapid_private_key"] == str(app._vapid_private_key_path())
    assert kwargs["vapid_claims"] == {"sub": app.RING_OFF_VAPID_SUBJECT}
    assert kwargs["ttl"] == app.PUSH_TTL_SECONDS

    remaining = app.load_push_subscriptions()
    assert [s["endpoint"] for s in remaining] == ["https://push.example/ok"]
    output = capsys.readouterr().out
    assert "push.example" not in output
    assert "Web push failed for 1 subscription(s)" in output


def test_send_notification_uses_web_push_without_notify_url_and_links_camera(app, monkeypatch):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "notify_url": "",
        "camera_names": {"cam1": "Front Door"},
    })
    save_push_subscriptions(app, push_subscription())
    monkeypatch.setattr(app, "go2rtc_streams", lambda: {"front_door": "cam1"})
    external = []
    captured = {}

    async def fake_external(*args, **kwargs):
        external.append(args)
        return True, "HTTP 200"

    async def fake_web_push(title, body, *, url="/", kind="alert", tag=None):
        captured.update(title=title, body=body, url=url, kind=kind, tag=tag)
        return 1, 0

    monkeypatch.setattr(app, "post_notification", fake_external)
    monkeypatch.setattr(app, "send_web_push", fake_web_push)
    asyncio.run(app.send_notification({
        "id": "e1", "device_id": "cam1", "kind": "ding",
    }))

    assert external == []
    assert captured == {
        "title": "Doorbell",
        "body": "Doorbell rang at Front Door",
        "url": "/?camera=front_door&live=1",
        "kind": "ding",
        "tag": None,
    }


def test_send_notification_sends_both_channels_when_configured(app, monkeypatch):
    app.save_settings({
        **app.SETTINGS_DEFAULTS,
        "notify_url": "https://ntfy.sh/topic",
    })
    save_push_subscriptions(app, push_subscription())
    calls = []

    async def fake_external(*args, **kwargs):
        calls.append("external")
        return True, "HTTP 200"

    async def fake_web_push(*args, **kwargs):
        calls.append("web")
        return 1, 0

    async def fake_sleep(_):
        return None

    monkeypatch.setattr(app, "post_notification", fake_external)
    monkeypatch.setattr(app, "send_web_push", fake_web_push)
    monkeypatch.setattr(app.asyncio, "sleep", fake_sleep)
    asyncio.run(app.send_notification({
        "id": "e1", "device_id": "cam1", "kind": "motion",
    }))

    assert sorted(calls) == ["external", "web"]


def test_send_device_alert_uses_web_push_without_notify_url(app, monkeypatch):
    app.save_settings({**app.SETTINGS_DEFAULTS, "notify_url": ""})
    save_push_subscriptions(app, push_subscription())
    external = []
    captured = {}

    async def fake_external(*args, **kwargs):
        external.append(args)
        return True, "HTTP 200"

    async def fake_web_push(title, body, *, url="/", kind="alert", tag=None):
        captured.update(title=title, body=body, url=url, kind=kind)
        return 1, 0

    monkeypatch.setattr(app, "post_notification", fake_external)
    monkeypatch.setattr(app, "send_web_push", fake_web_push)
    asyncio.run(app.send_device_alert("Low Battery", "Battery at 10%"))

    assert external == []
    assert captured == {"title": "Low Battery", "body": "Battery at 10%",
                        "url": "/", "kind": "device"}


def test_push_test_endpoint_requires_a_subscription_and_sends(app, monkeypatch):
    session = client(app)
    assert session.post("/api/push/test", json={}).status_code == 400

    save_push_subscriptions(app, push_subscription())
    captured = {}

    async def fake_web_push(title, body, *, url="/", kind="alert", tag=None):
        captured.update(title=title, body=body, url=url, kind=kind, tag=tag)
        return 1, 0

    monkeypatch.setattr(app, "send_web_push", fake_web_push)
    response = session.post("/api/push/test", json={})

    assert response.status_code == 200
    assert response.json() == {"ok": True, "sent": 1, "failed": 0}
    assert captured["title"] == "Ring Off"
    assert captured["url"] == "/"
    assert captured["tag"] == "ring-off-test"


def test_certificate_alert_can_use_web_push_without_notify_url(app, monkeypatch):
    save_push_subscriptions(app, push_subscription())
    monkeypatch.setattr(app, "RING_OFF_HTTPS_HOST", "door.example.com")
    monkeypatch.setattr(app, "_https_health", lambda host: {
        "status": "expiring", "expires_at": "2026-12-28T13:08:48Z",
        "days_left": 12, "error": None})
    calls = []

    async def fake_web_push(title, body, *, url="/", kind="alert", tag=None):
        calls.append((title, body, url, kind))
        return 1, 0

    monkeypatch.setattr(app, "send_web_push", fake_web_push)
    asyncio.run(app.check_certificate_alert())
    asyncio.run(app.check_certificate_alert())

    assert len(calls) == 1
    assert calls[0][2:] == ("/", "certificate")
    assert app.CERTIFICATE_ALERT_FILE.exists()


def test_changing_the_password_clears_browser_push_subscriptions(app):
    asyncio.run(app.set_password(app.SetPasswordRequest(password="old")))
    save_push_subscriptions(app, push_subscription())
    assert len(app.load_push_subscriptions()) == 1

    asyncio.run(app.set_password(app.SetPasswordRequest(
        password="new", current_password="old")))

    assert app.load_push_subscriptions() == []