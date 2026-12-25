# Nietzsche Training Monitor

A read-only, responsive dashboard for model training and evaluation. It charts validation and training loss, next-token accuracy, perplexity, paired and written evaluations, model comparisons and checkpoint history. It refreshes from stored training records every five seconds while the page is visible.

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
node --test tests/*.test.mjs
```

The build produces `dist/server/index.mjs`, an ES module Worker with a default fetch handler. This is a server-backed application, not a GitHub Pages deployment.

## Private deployment configuration

The source expects a hosting environment that supplies an authenticated, request-scoped app connector (`ctx.props.CONNECTORS`) with a read-only Google Drive connection, and enforces site visitor authentication. Configure the following **server-side** settings in your own deployment:

- `DRIVE_CONNECTOR_ID` – the permitted Google Drive connector identifier.
- `REPORTS_FOLDER_URL` – your private Drive evaluation reports folder URL.
- `REPORT_INDEX_URL` – optional owner-private JSON file URL for a separately refreshed metadata index, used only when folder listing is partial. The index schema is `{schema:1,folder,generated_at,files:[{id,title,modified_time,size}]}`; the live folder must overlap the index, and current metadata takes priority. Never include actual data or private identifiers in public source.
- `MODEL_FOLDERS_JSON` – optional JSON mapping versions (for example, `"0.9"`) to their Drive checkpoint folders.

Do not commit real settings, tokens, OAuth secrets, data or model files. The server discovers folder and report records, reads only bounded JSON metadata, never downloads model weights, restricts requests to the same origin and does not provide a general-purpose connector proxy.

The saved-report view shows recorded checkpoint data, not unrecorded GPU state. The live heartbeat is separate. Evaluation thresholds are 60% accuracy, loss ≤ 2.0, perplexity ≤ 7.4, 16/16 paired answers and 16/16 good written answers, evaluated on one checkpoint.

## Live trainer telemetry

The private dashboard polls a separate small JSON heartbeat every five seconds while visible. Live training loss and step counts are observed from the trainer console; they are not validation scores. Stale or missing heartbeats are displayed explicitly. The optional Python observer (`telemetry/observer.py`) uses an already-authorized Drive API client to update one dedicated owner-private `Nietzsche_live_telemetry.json` file, not model files. Configure `LIVE_TELEMETRY_URL` to the exact private file URL on the server only. The observer parses the training log, samples CPU and RAM where available, and does not start training, modify weights, change thresholds, or send credentials. Wire it to the existing training process only after the run is authorized, and do not start duplicate jobs.

The original saved-report refresh is separate. Actual delivery latency depends on network and Drive availability; live telemetry is not a substitute for complete evaluation and independent review.

## Native Nietzsche OS interface

The owner-private deployment also offers a data-only `/native-bridge` document. The bridge accepts only the fixed read-only snapshot, history and heartbeat requests from the exact Nietzsche OS origin and parent window; responses target that same origin. The OS renders the actual dashboard components in its own DOM, and uses the hidden connection only for authenticated JSON. The private Site's owner authorization remains required for all bridge and API requests. No public live metrics, proxy credentials, or arbitrary Drive requests are provided.

The native OS also supports an explicit first-party data connection window for browsers restricting third-party authentication. The window accepts pairing only from its original opener at the exact OS origin; after transferring a dedicated MessagePort, it disconnects its opener. All reads still run under the private Site's visitor authentication, with no training records shown in the connection window. The OS retries transient transport failures and never opens a separate window automatically.
