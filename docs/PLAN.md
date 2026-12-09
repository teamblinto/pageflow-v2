# Backend plan

`ARCHITECTURE.md` says what and why. This says who builds what, in which order, and when it is done.

## Order

| # | Task | Needs | Status |
|---|---|---|---|
| 1 | Plan and contract (`shared/`) | | done |
| 2 | Foundation: config, database, HTTP, WebSocket, sessions, ports, test helpers | 1 | done |
| A | Auth, members, invites, reset, email | 2 | in progress |
| B | Forms, public submissions, media | 2 | in progress |
| C | Templates, projects, revisions, trash, search | 2 | in progress |
| D | Previews, renderer, page checks, publishing, share links | 2 | in progress |
| E | AI runtime: queue, streaming, Claude, Codex, sign-in, egress | 2 | in progress |
| F | HTTP and WebSocket client, web changes for the contract | 2 | in progress |
| 4 | Build and chat profiles: prompts, tools, confirmations | C, D, E | |
| 5 | Integration: real client, setup, command line, seeds, Compose, backup, README | all | |
| 6 | Fresh review of security, correctness and UX; fixes with regression tests | 5 | |
| 7 | Real Claude build and refinement with the owner's subscription | 6 | |

## Ownership

Only the lead edits `shared/`, root files, `docs/`, `deploy/`, `server/src/{db,http,ops}`, `server/src/*.ts`, `server/src/ai/contract.ts` and `server/test/helpers.ts`. Everyone else asks for a change there in their report.

| Task | Directories |
|---|---|
| A | `server/src/{auth,members,email}` |
| B | `server/src/{forms,media}` |
| C | `server/src/{templates,projects,library}` |
| D | `server/src/{preview,renderer,publishing}` |
| E | `server/src/{ai,egress}` except `ai/contract.ts` and `ai/profiles` |
| F | `web/` |
| 4 | `server/src/ai/profiles` |

Tests live next to the code as `*.test.ts`.

## Decisions

**Contract.** `POST /api/rpc/<group.method>` takes the arguments as a JSON array. `shared/src/rpc.ts` lists every method with its permission, argument schema and rate limit. It fails to compile when it differs from `ApiClient`, and the permission matrix is tested from it.

**Ports.** `server/src/services.ts` is the list of modules and what they offer each other. Service methods take the caller first and then the same arguments as `ApiClient`, so HTTP and AI tools share every rule. Modules use each other through that object, only when called. Any module may read any table; only the owner writes it.

**Errors.** Services throw `ApiError` with a message a person can read. Anything else is logged and shown as “Something went wrong on our side.”

**Events.** `bus.change(topic, id)` inside a transaction goes out after the commit. The UI refetches; it never patches from events.

**Three origins**, also locally: `pageflow.localhost:4300`, `preview.localhost:4310` and `pf.localhost:4310` in development; one port behind Caddy in Compose. Plain HTTP is accepted only for `.localhost`.

**Previews** are signed addresses on the private host, `/_v/<token>/`, for at most 10 minutes. Unsaved content waits in a bounded memory cache. The app never puts template code in its own origin, not even with `srcdoc`.

**Published pages** are stored with a placeholder where their file addresses start. The public host serves them under `/_p/<publication>/`, only while that publication is live and public; the private host under `/_v/<token>/`.

**Renderer.** A small separate process runs Chromium. In development the server starts it as a child with an allow-listed environment; in Compose it is a container without secrets, data or internet. The request carries every file the page may load.

**Checks.** `checkPage` (shared) runs on every write. Chromium's checks follow in the background and must be done for the current revision before publishing. Without a renderer, publishing is refused with a clear message.

**State** is in `.pageflow/data` (database, files; backed up) and `.pageflow/home` (AI logins, signing key; never backed up). Docker uses `/data` and `/home/pageflow`.

**Fake AI** exists only in test code and is passed to `start()`. It is not in the production bundle.

## Done when

- **All:** strict types, lint, tests next to the code, no stubs. `server/src/unbuilt.ts` is gone.
- **A:** One-time owner link; single-use, email-bound, 7-day invites that can be resent and revoked; sign-in that doesn't reveal accounts; reset ends other sessions; removal ends sessions, sockets and runs at once; Google only when configured; emails reach the local inbox or SMTP.
- **B:** The server validates every answer against the version the visitor saw; outdated versions conflict; uploads are identified by content, re-encoded and bound to their form; submissions never change; drafts conflict when stale.
- **C:** Versions are immutable; `writeContent` is the only content writer and proves conformance; confirm is idempotent; stale writes conflict; trash empties after 30 days; purge is owner-only.
- **D:** Template code never runs on the app host or near secrets; private and missing pages look the same; unpublishing, revoking and deleting work at once; old slugs redirect; overflow and broken images are found at both widths.
- **E:** One run per chat and three overall; runs outlive the tab and become `interrupted` after a restart; confirmations bind the exact arguments and expire; the CLI gets no shell, files, API keys or personal login; unexpected tools abort the run.
- **F:** Every `ApiClient` method over HTTP; reconnect without losing or repeating a message; sign-out reaches other tabs; the existing mock tests pass.
- **4:** The build agent can write only slots of its own project; chat covers forms, templates, projects and publishing; the server decides whether a build is ready.
- **5:** The commands in `README.md` work from a clean checkout in development and Compose; data survives a restart; a backup restores.
