"""The Baseus sign-in: terms, saving the account, and a bridge file that fails.

The cloud call itself is replaced in every test, so nothing reaches the network.
"""

import json

import pytest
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

    def fake(account, password, region="US"):
        seen.update(account=account, password=password, region=region)
        return "US", ["Jake's Room", "Garage"]

    monkeypatch.setattr(app.baseus_cloud, "login_and_list_cameras", fake)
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

    monkeypatch.setattr(app.baseus_cloud, "login_and_list_cameras", refuse)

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
