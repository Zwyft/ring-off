"""Baseus sign-in for the setup wizard.

There is one Baseus client, and it belongs to the camera bridge
(``~/baseus-stack/src/baseus_bridge/cloud.py``). This module imports that client
instead of keeping a second copy of the login, the RSA key and the cloud keys,
so a change on the camera side reaches the wizard too.

The bridge's source directory is mounted read-only into this container at
``/baseus-bridge`` (see docker-compose.override.yml).
"""

import os
import sys
from pathlib import Path


class BaseusError(RuntimeError):
    """A message safe to show the user."""


def _client_class():
    """Import the bridge's BaseusCloud, or explain why it is not there."""
    source = Path(os.getenv("BASEUS_BRIDGE_SOURCE", "/baseus-bridge"))
    if not (source / "baseus_bridge" / "cloud.py").exists():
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


def discover_cameras(account: str, password: str,
                     region: str = "US") -> tuple[str, list[dict]]:
    """Check the account and return (region, cameras with name and slug).

    Raises BaseusError with a message that is safe to show the user.
    """
    BaseusCloud = _client_class()
    try:
        cloud = BaseusCloud(account, password, region)
        cloud.login()
        cameras = cloud.discover_cameras()
    except Exception as err:  # the bridge raises CloudError; network errors too
        raise BaseusError(str(err)) from err

    return cloud.resolved_region or region.upper(), [
        {"name": camera.name, "slug": camera.slug} for camera in cameras
    ]
