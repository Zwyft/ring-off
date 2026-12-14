"""Baseus sign-in for the setup wizard.

There is one Baseus client, and it belongs to the camera bridge
(``~/baseus-stack/src/baseus_bridge/cloud.py``). This module imports that client
instead of keeping a second copy of the login, the RSA key and the cloud keys,
so a change to the camera side reaches the wizard too.

The bridge's source directory is mounted read-only into this container at
``/baseus-bridge`` (see docker-compose.override.yml).
"""

from __future__ import annotations

import os
import sys
from pathlib import Path


class BaseusError(RuntimeError):
    """A message safe to show the user."""


def bridge_source() -> Path:
    return Path(os.getenv("BASEUS_BRIDGE_SOURCE", "/baseus-bridge"))


def _client_class():
    """Import the bridge's BaseusCloud, or explain why it is not there."""
    source = bridge_source()
    module = source / "baseus_bridge" / "cloud.py"
    if not module.exists():
        raise BaseusError(
            f"the Baseus client is not mounted at {source}. Mount "
            "~/baseus-stack/src there (see docker-compose.override.yml).")

    if str(source) not in sys.path:
        sys.path.insert(0, str(source))
    try:
        from baseus_bridge.cloud import BaseusCloud
    except ImportError as err:
        raise BaseusError(f"the Baseus client could not be loaded: {err}") from err
    return BaseusCloud


def login_and_list_cameras(account: str, password: str, region: str = "US",
                           country_code: str = "1",
                           timeout: float = 25.0) -> tuple[str, list[str]]:
    """Check the account and return (region, camera names).

    Raises BaseusError with a message that is safe to show the user.
    """
    BaseusCloud = _client_class()
    try:
        cloud = BaseusCloud(account, password, region,
                            country_code=country_code, timeout=timeout)
        cloud.login()
        cameras = cloud.discover_cameras()
    except Exception as err:  # the bridge raises CloudError; network errors too
        raise BaseusError(str(err)) from err

    resolved = getattr(cloud, "resolved_region", None) or (region or "US").upper()
    return resolved, [camera.name for camera in cameras]
