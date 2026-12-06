# dsh-autoclaw-native

Drive the local **AutoClaw** desktop agent from DSH through its headless
`app-server` JSON-RPC backend. The plugin gives the model one tool,
`autoclaw_ask`, plus a loopback-only HTTP route for delegating a self-contained
task and getting the final text back.

The plugin has a host half (tool + routes) and a web client half (a right
sidebar tab). AutoClaw is a separate application and does not see the current
conversation — every delegated task must be self-contained.

## What it does

- Keeps one `zcode app-server --stdio` child process alive (lazily started,
  restarted if it dies), using AutoClaw's bundled `zcode.cjs` and Node.
- Reuses one AutoClaw session per workspace via
  `~/.dsh/dsh-autoclaw-native/auto-session-map.json` — a later dispatch in the
  same directory continues the same conversation.
- Auto-answers the backend's `interaction/*` requests so a headless run never
  hangs waiting for a human. Permission requests are denied automatically.
- If a turn exceeds `askTimeoutMs`, it is **not** killed outright: AutoClaw is
  asked to summarise and pause, and only if no summary arrives is the turn
  stopped and the summary re-requested.

## Install

Install as a DSH bundle (the manifest carries `cordis.patch.yml`, which inserts
`autoclaw-native` with the measured `autoClawRoot`). No manual edits to the
profile are needed.

## Model-facing tool

`autoclaw_ask`

| Parameter | Required | Meaning |
| --- | --- | --- |
| `description` | yes | Short 3–5 word label for display. |
| `prompt` | yes | Complete, self-contained task for AutoClaw. |
| `cwd` | yes | Absolute workspace directory (app-server sessions are per-workspace). |
| `model` | no | Model name from `GET /models`, or `providerId/modelId`. Omit for the account default. |

It drives the app-server backend directly and returns `{ status, text, sessionId,
created, elapsedMs }` (or `{ status: "error", error }`).

## HTTP routes (loopback only)

- `GET /plugins/dsh-autoclaw-native/status` — install paths and backend state.
  Read-only: never spawns a backend or sends a prompt.
- `GET /plugins/dsh-autoclaw-native/models` — `{ models, providerId, source:"personal" }`,
  read at request time from the account's provider table. Only model names and
  provider ids are returned — never credentials.
- `POST /plugins/dsh-autoclaw-native/ask` — body `{ "prompt": "...", "cwd": "/abs/path", "model": "GLM-4.7-Flash" }`
  (`model` optional). `cwd` is required and must be an existing absolute
  directory. Failures come back as HTTP 200 with `{ status: "error", error, backend: "app-server" }`.

## Sidebar tab

After a DSH restart, the right sidebar has an **AutoClaw** tab with backend
status, a model dropdown (fed by `/models`), a cwd field, and a prompt box. It
uses only the three loopback routes above and never contacts AutoClaw directly.

## Configuration

| Key | Default | Purpose |
| --- | --- | --- |
| `autoClawRoot` | `C:\Users\A005490\AppData\Local\Programs\AutoClaw2` | Install root; all other paths are derived from it. |
| `autoClawEntry` | `""` | Absolute `zcode.cjs` path override. |
| `autoClawNode` | `""` | Node binary override (must support `node:sqlite`). |
| `builtinProviderFile` | `""` | Builtin provider table override. |
| `personalProviderFile` | `""` | Personal provider table override. |
| `appVersion` | `2.6.0` | Sent as `ZCODE_APP_VERSION`. |
| `askTimeoutMs` | `600000` | How long to wait for the turn. |
| `summaryBackstopMs` | `120000` | How long to wait for the summary before a hard stop. |
| `cacheMs` | `15000` | Status cache lifetime. |

## Limits

- **Only the app-server channel** is implemented. There is no CDP, CLI, or
  manual channel, and no channel selector.
- Dispatches consume the user's AutoClaw account quota (shared `~/.zcode`).
- Z.ai apps can silently self-update: if paths or the app version change,
  override the Config values above (a re-run of `probe1-readonly.mjs` shows the
  current paths).
- The backend runs under AutoClaw's own Node (v24+, with `node:sqlite`); an
  older Node will fail to start it.

See `docs/DETAIL.md` for the protocol, timeout ladder, and troubleshooting.
