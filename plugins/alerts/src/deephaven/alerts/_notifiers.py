"""Notification channels for alerts."""

from __future__ import annotations

import json
import logging
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Any, Callable, Literal, Union

logger = logging.getLogger(__name__)

Severity = Literal["info", "warning", "critical"]
SEVERITIES: tuple[str, ...] = ("info", "warning", "critical")


@dataclass(frozen=True)
class Alert:
    """A fired alert.

    Attributes:
        rule: The name of the rule that fired.
        key: The value(s) of the rule's ``by`` columns, joined with ``" | "``, or ``""``.
        severity: One of ``"info"``, ``"warning"`` or ``"critical"``.
        message: The rendered alert message.
        timestamp: When the alert fired (UTC).
        values: The row that triggered the alert, as plain Python values.
        notify: The channels the alert was sent to.
    """

    rule: str
    key: str
    severity: str
    message: str
    timestamp: datetime
    values: dict[str, Any] = field(default_factory=dict)
    notify: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        """Return the alert as a JSON-friendly dictionary."""
        d = asdict(self)
        d["timestamp"] = self.timestamp.isoformat()
        d["notify"] = list(self.notify)
        return d


class Notifier:
    """Base class for alert notification channels."""

    name = "custom"

    def send(self, alert: Alert) -> None:
        """Deliver an alert. Called on a background thread, so it may block."""
        raise NotImplementedError


class Callback(Notifier):
    """Call a Python function with each :class:`Alert`."""

    name = "callback"

    def __init__(self, fn: Callable[[Alert], Any]):
        self._fn = fn

    def send(self, alert: Alert) -> None:
        self._fn(alert)


class Log(Notifier):
    """Log each alert with the ``logging`` module."""

    name = "log"

    _LEVELS = {
        "info": logging.INFO,
        "warning": logging.WARNING,
        "critical": logging.CRITICAL,
    }

    def send(self, alert: Alert) -> None:
        logger.log(
            self._LEVELS.get(alert.severity, logging.WARNING), "%s", alert.message
        )


class Webhook(Notifier):
    """POST each alert to a webhook URL.

    Args:
        url: The webhook URL.
        format: ``"slack"`` and ``"teams"`` post ``{"text": ...}``, which Slack and
            Microsoft Teams incoming webhooks accept. ``"json"`` posts the full alert.
        timeout: Request timeout in seconds.
        headers: Extra HTTP headers.
    """

    name = "webhook"

    def __init__(
        self,
        url: str,
        format: Literal["slack", "teams", "json"] = "slack",
        timeout: float = 5.0,
        headers: dict[str, str] | None = None,
    ):
        if format not in ("slack", "teams", "json"):
            raise ValueError(f"Unknown webhook format {format!r}")
        self.url = url
        self.format = format
        self.timeout = timeout
        self.headers = headers or {}

    def payload(self, alert: Alert) -> dict[str, Any]:
        """Build the JSON body posted for an alert."""
        if self.format == "json":
            return alert.to_dict()
        icon = {"info": "ℹ️", "warning": "⚠️", "critical": "🚨"}.get(alert.severity, "")
        if self.format == "slack":
            return {"text": f"{icon} *{alert.rule}* {alert.message}"}
        return {"text": f"{icon} **{alert.rule}** {alert.message}"}

    def send(self, alert: Alert) -> None:
        body = json.dumps(self.payload(alert), default=str).encode("utf-8")
        request = urllib.request.Request(
            self.url,
            data=body,
            headers={"Content-Type": "application/json", **self.headers},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            response.read()


NotifyTarget = Union[str, Notifier, Callable[[Alert], Any]]
"""``"toast"``, ``"log"``, a :class:`Notifier`, or a function taking an :class:`Alert`."""


def normalize_notify(
    notify: NotifyTarget | list[NotifyTarget] | tuple[NotifyTarget, ...] | None,
) -> tuple[tuple[str, ...], list[Notifier]]:
    """Split notify targets into channel names and server-side notifiers.

    ``"toast"`` is delivered by UI components (see :func:`deephaven.alerts.toaster`),
    so it only appears in the channel names.
    """
    if notify is None:
        items: list[NotifyTarget] = []
    elif isinstance(notify, (list, tuple)):
        items = list(notify)
    else:
        items = [notify]
    names: list[str] = []
    notifiers: list[Notifier] = []
    for item in items:
        if item == "toast":
            names.append("toast")
        elif item == "log":
            names.append("log")
            notifiers.append(Log())
        elif isinstance(item, Notifier):
            names.append(item.name)
            notifiers.append(item)
        elif callable(item):
            names.append("callback")
            notifiers.append(Callback(item))
        else:
            raise ValueError(f"Unknown notify target {item!r}")
    return tuple(dict.fromkeys(names)), notifiers
