# Nietzsche Training Monitor

A read-only, responsive dashboard for model training and evaluation. It charts validation and training loss, next-token accuracy, perplexity, paired and written evaluations, model comparisons and checkpoint history. It refreshes from stored training records every five seconds while the page is open.

This repository is the **public source code only**. The deployed monitor, connected Google Drive account, actual reports, checkpoint files, private resource identifiers and credentials are not included.

## Structure

- `web/` – HTML, styling, interactive dashboard and polling logic.
- `worker/server.js` – private server-side snapshot handler and metric projection.
- `scripts/build.mjs` – dependency-free build.
- `tests/snapshot.test.mjs` – synthetic fixture tests.

## Build and test

Requires Node.js 20+.

```sh
node scripts/build.mjs
node --test tests/snapshot.test.mjs
```

The build produces `dist/server/index.mjs`, an ES module Worker with a default fetch handler. This is a server-backed application, not a GitHub Pages deployment.

## Private deployment configuration

The source expects a hosting environment that supplies an authenticated, request-scoped app connector (`ctx.props.CONNECTORS`) with a read-only Google Drive connection, and enforces site visitor authentication. Configure the following **server-side** settings in your own deployment:

- `DRIVE_CONNECTOR_ID` – the permitted Google Drive connector identifier.
- `REPORTS_FOLDER_URL` – your private Drive evaluation reports folder URL.
- `MODEL_FOLDERS_JSON` – optional JSON mapping versions (for example, `"0.9"`) to their Drive checkpoint folders.

Do not commit real settings, tokens, OAuth secrets, data or model files. The server discovers folder and report records, reads only bounded JSON metadata, never downloads model weights, restricts requests to the same origin and does not provide a general-purpose connector proxy.

The dashboard shows saved checkpoint data, not unrecorded GPU state or real-time Colab runtime telemetry. Evaluation thresholds are 60% accuracy, loss ≤ 2.0, perplexity ≤ 7.4, 16/16 paired answers and 16/16 good written answers, evaluated on one checkpoint.

## Live trainer telemetry

The private dashboard polls a separate small JSON heartbeat every five seconds while visible. Live training loss and step counts are observed from the trainer console; they are not validation scores. Stale or missing heartbeats are displayed explicitly. The optional Python observer (`telemetry/observer.py`) uses an already-authorized Drive API client to update one dedicated owner-private `Nietzsche_live_telemetry.json` file, not model files. Configure `LIVE_TELEMETRY_URL` to the exact private file URL on the server only. The observer parses the training log, samples CPU and RAM where available, and does not start training, modify weights, change thresholds, or send credentials. Wire it to the existing training process only after the run is authorized, and do not start duplicate jobs.

The original saved-report refresh is separate. Actual delivery latency depends on network and Drive availability; live telemetry is not a substitute for complete evaluation and independent review.

## GitHub Pages

The repository root contains a public launch page that directs authorized visitors to the private dashboard. GitHub Pages does not process or display live training data itself.

## Error states

Ordinary telemetry errors and stale active heartbeats display a red error-only telemetry panel. A reported unexpected stop or critical trainer failure applies a red theme across the page and hides unreliable live metrics; the last confirmed critical state remains visible through connection failures until the trainer reports a new healthy state.

Folder contents use the Drive fetch action's bounded folder JSON response, so the monitor does not depend on the optional standalone folder-listing action.

Both saved reports and live telemetry check every five seconds while the dashboard is visible. Saved reports are downloaded again only when a fresh folder inventory differs; manual Refresh forces a full read. Polls never overlap.

When a folder reaches the fetch action's 100-entry limit, advertised pagination is used if available; otherwise displayed checkpoint counts are marked as lower bounds. Evaluation reports remain independently available.

The live file may be supplied by a scheduled trainer or notebook using its existing authorized Drive connection. The dashboard distinguishes an idle runner, a fresh heartbeat, a stale feed and a confirmed trainer error. Never run a second session just to update the monitor.

Optional `TRAINER_RESERVATIONS_FOLDER_URL` can be configured server-side to read the existing private run reservations. An unfinished reservation with no matching heartbeat is an error, not proof that the trainer is running. No live step or loss is estimated.

Observed steps per second uses either reported measurements or successive actual step samples from the same epoch and opaque run key. CPU and RAM require real runner-side samples; unavailable values are labeled rather than estimated.

The dashboard defaults to the active saved model and newest available epoch. Users can pin a checkpoint or manually select another model; the Follow latest / Follow active model controls restore automatic selection.
