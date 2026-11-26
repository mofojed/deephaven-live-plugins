"""Plugin registration for the query graph."""

import logging

from deephaven.plugin import Callback, Registration
from deephaven.plugin.utilities import DheSafeCallbackWrapper, create_js_plugin

PACKAGE_NAMESPACE = "deephaven.query_graph"
JS_NAME = "_js"

logger = logging.getLogger(__name__)


class QueryGraphRegistration(Registration):
    """Register the QueryGraph object type and its JS plugin."""

    @classmethod
    def register_into(cls, callback: Callback) -> None:
        from ._widget import QueryGraphType
        from ._collector import ensure_ancestors_log

        # The ancestors log only records entries published after it is created, so
        # create it at startup, before any user tables exist.
        try:
            ensure_ancestors_log()
        except Exception:  # noqa: BLE001 - lineage is best effort
            logger.exception("Could not start the update performance ancestors log")

        callback = DheSafeCallbackWrapper(callback)
        callback.register(QueryGraphType)
        callback.register(create_js_plugin(PACKAGE_NAMESPACE, JS_NAME))
