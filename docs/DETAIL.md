# Implementation detail

## Why app-server

AutoClaw bundles the same GLM/zcode agent (0.13.3) as ZCode, at
`<AutoClaw>/resources/vendor/zcode/zcode.cjs`. Its `app-server` subcommand runs
as a plain Node child process — no GUI, no debug port. A live probe on
2026-12-03 confirmed:

- `session/list` handshake answers (`{"sessions":[]}`);
- `session/create` → `session/subscribe` → `session/send` with a trivial prompt
  reaches `turn.completed` (`response: "收到"`, `resultType: "success"`);
- the protocol surface is isomorphic with ZCode's (all ten methods present with
  identical call sites), so the transport is a direct copy of
  `dsh-zcode-native/lib/app-server.js` with AutoClaw paths and names.

CDP is not used: in the packaged AutoClaw build it is gated behind the QA
triple-env combination and a single instance lock.

## Wire protocol

Line-delimited JSON on stdin/stdout, **no `jsonrpc` field**:

- `{ id, no method }` — response to a request we sent;
- `{ id, method }` — a server→client request, which **must** be answered;
- `{ method, no id }` — notification, no reply.

Methods used here: `session/list`, `session/create`, `session/subscribe`
(required — without it the backend pushes zero events), `session/send`,
`session/read`, `session/stop`, `session/resume`, `v4/command`. Errors carry
`{ id, error: { message, code } }` (`-32010` = a turn is already running).

Server→client requests are auto-answered: runtime preferences, reply language,
and a refusal for permission / user-input / MCP-auth / provider-header requests.
Leaving them unanswered would hang the backend.

## Environment injected into the child

The env keys stay `ZCODE_*` — they are the app-server protocol's keys, not
product keys. Values point at AutoClaw:

| Key | Default |
| --- | --- |
| `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` | `<root>/resources/vendor/zcode/provider/zcode-builtin.json` |
| `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` | `~/.zcode/v2/provider_config.json` |
| `ZCODE_APP_VERSION` | `2.6.0` |

The child uses `<root>/resources/vendor/node/node.exe` first (v24.20.0, has
`node:sqlite`), then the usual Node candidates. Both an explicit Config path
and auto-discovery are supported.

## Session mapping

`~/.dsh/dsh-autoclaw-native/auto-session-map.json`, written atomically via a
temp file plus rename. This is a **separate namespace** from ZCode's
`~/.dsh/dsh-zcode-native/app-server-sessions.json` — the two plugins must not
share session maps. A corrupt map is backed up as `.corrupt` before being
replaced. On each dispatch a mapped session is verified with `session/list`
before being resumed; a failed verification never silently creates a new
session (that would overwrite the mapping and lose history).

## Timeout ladder

1. Normal: wait for `turn.completed` (event path). A quiet-but-finished turn is
   recovered through `session/read`'s `projection.status`.
2. Graceful: at `askTimeoutMs`, queue the fixed summary prompt
   (`请总结当前进度并暂停`) through `v4/command` with
   `payload.requestedDelivery: "queue"` (plain `session/send` is rejected with
   `-32010` while a turn runs).
3. Hard backstop: if no summary arrives within `summaryBackstopMs`, send
   `session/stop`, wait for the turn to actually go idle, then re-send the
   summary (a stop discards queued inputs).

## Status route

`GET /plugins/dsh-autoclaw-native/status` reports `root`, `entry`, `node`,
`builtin`, `personal` (with existence flags), `appVersion`, and the singleton
backend's state (`idle` / `starting` / `running` / `dead`). It reads the
existing singleton without creating one, so it cannot accidentally lock in an
empty option set before the first real dispatch.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Backend will not start | Is AutoClaw GUI running (single-instance lock)? Is `autoClawRoot` still correct after an app update? Does the chosen Node have `node:sqlite`? |
| "Provider Registry 中不存在 Model" | Both provider tables must be present; override `builtinProviderFile` / `personalProviderFile` if AutoClaw moved them. |
| Gateway rejects the request | `ZCODE_APP_VERSION` must match the installed app (default `2.6.0`). |
| No events arrive | `session/subscribe` must be sent; the transport does this once per session. |
| Turn hangs | Confirm the `interaction/*` auto-answers are being written back (see `AppServer.answerServerRequest`). |
| `-32010` on send | A turn is still running; wait for `turn.completed` before sending again. |
