"""Plugin registration for the tick heatmap."""

from deephaven.plugin import Callback, Registration
from deephaven.plugin.utilities import DheSafeCallbackWrapper, create_js_plugin

PACKAGE_NAMESPACE = "deephaven.tick_heatmap"
JS_NAME = "_js"


class TickHeatmapRegistration(Registration):
    """Register the tick heatmap JS plugin."""

    @classmethod
    def register_into(cls, callback: Callback) -> None:
        callback = DheSafeCallbackWrapper(callback)
        callback.register(create_js_plugin(PACKAGE_NAMESPACE, JS_NAME))
