# Deephaven Live Plugins

Plugins for working with live, ticking data in [Deephaven](https://deephaven.io).

| Plugin                                 | Package                         | What it does                                                                     |
| -------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------- |
| [Query Graph](./plugins/query-graph)   | `deephaven-plugin-query-graph`  | A live map of how your tables derive from each other, and what each step costs.  |
| [Tick Heatmap](./plugins/tick-heatmap) | `deephaven-plugin-tick-heatmap` | Tints grid cells as they change, and shows how fast each table and column ticks. |
| [Alerts](./plugins/alerts)             | `deephaven-plugin-alerts`       | Watch rules on ticking tables, with toasts, a log table and custom notifiers.    |
| [Annotations](./plugins/annotations)   | `deephaven-plugin-annotations`  | Notes pinned to rows and cells of live tables, shared by everyone viewing them.  |

## Installation

Install the plugins you want into the same Python environment as your Deephaven server, then restart the server:

```sh
pip install deephaven-plugin-query-graph deephaven-plugin-tick-heatmap deephaven-plugin-alerts deephaven-plugin-annotations
```

Each plugin's README has usage and examples.

## Development

You need Node 24 (see [.nvmrc](./.nvmrc)), Python 3.10+ and Java 17+.

```sh
# Build the JS for Query Graph and Tick Heatmap
npm ci
npm run build

# Install the server and the plugins in editable mode
python -m venv .venv
source .venv/bin/activate
pip install deephaven-server -e plugins/annotations -e plugins/alerts -e plugins/query-graph -e plugins/tick-heatmap

# Start a server at http://localhost:10000. The flags give Query Graph complete, per-second stats.
deephaven server --jvm-args "-DUpdatePerformanceTracker.reportIntervalMillis=1000 -DQueryPerformance.minimumUpdateLogDurationNanos=0"
```

The editable installs copy each plugin's built JS into its Python package. After changing JS, run `npm run build` and reinstall that plugin (for example `pip install -e plugins/tick-heatmap`), then restart the server.

### Tests

```sh
npm run test:unit   # JS unit tests
npm run test:lint   # ESLint
npm run types       # TypeScript
cd plugins/query-graph && tox -e py3.12   # Python tests for one plugin
pre-commit run --all-files                # black, pyright, ruff
```

## Releasing

Each plugin is versioned and released on its own, from a tag named `<plugin>-v<version>`. Only the Python packages are published. They bundle the JS, so nothing goes to npm.

### One-time setup

1. On PyPI, open **Your projects → Publishing** and add a pending publisher for each package (`deephaven-plugin-annotations`, `deephaven-plugin-alerts`, `deephaven-plugin-query-graph`, `deephaven-plugin-tick-heatmap`):
   - Owner: `mofojed`
   - Repository: `deephaven-live-plugins`
   - Workflow: `release.yml`
   - Environment: `pypi`
2. In this repository on GitHub, open **Settings → Environments** and create an environment named `pypi`. Adding yourself as a required reviewer makes every release wait for your approval.

### Each release

```sh
tools/release.sh query-graph 0.1.0
git push origin HEAD query-graph-v0.1.0
```

`tools/release.sh` sets the version in the plugin's `setup.cfg` (and its JS `package.json`), commits, and tags. Pushing the tag runs [release.yml](./.github/workflows/release.yml), which checks the tag matches the version, builds the wheel with its JS, publishes it to PyPI and creates a GitHub release.

## License

[Apache 2.0](./LICENSE)
