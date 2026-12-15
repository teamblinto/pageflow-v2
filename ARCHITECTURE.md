# Pageflow: Architecture

Status: proposal for review, 2026-12-09. Nothing is implemented.

**Starting point.** The Pageflow repository is empty, so this is a greenfield design. The reference, `bitz-platform` ("bitz"), is a working TypeScript monolith. Its run queue, tool registry, AI adapters, invites and deployment fit Pageflow well. Its design editor, automations, connections and inbox don't apply.

**Central decision.** The AI never writes a project's HTML, CSS or JS. A project is a *pinned template version plus structured content*, and one deterministic renderer combines them. The template is followed because the AI has no way to do otherwise, not because a prompt asks it to.

## 1. System and stack

```
Browser ── HTTPS ── Caddy ─┬─ pageflow.example.com        the app; the only host with a session
                           ├─ preview.example.com/<slug>  public pages; no login cookies
                           └─ pf.example.com/<slug>       private pages and builder preview; signed URLs
                                      ▼
              app container: one Node process
              API · WebSocket · services · run queue · AI adapters · egress proxy
                 │                  │                        │
            SQLite + files    claude / codex CLI      renderer container
           (/data)      (child processes; logins      Chromium: no secrets, no internet
                         in /home, not /data)
```

| Concern | Choice |
|---|---|
| Language, repo | Strict TypeScript, Node 24, pnpm workspace: `shared/`, `server/`, `web/`, `deploy/` |
| Server | Hono, `ws`, Zod; API types and schemas in `shared/` |
| Web | React 19, Vite, TanStack Router |
| Data | SQLite (`node:sqlite`, WAL), forward-only migrations; content-addressed files on disk |
| HTML processing | `parse5` (a real parser, never regex) |
| AI | Claude Agent SDK first, Codex second, behind bitz's `ProviderAdapter` interface |
| Hosting | Docker Compose on one VPS |

One team on one server doesn't need Postgres, Redis, a broker, object storage or Kubernetes.

## 2. Modules

| Module | Responsibility | From bitz |
|---|---|---|
| `auth`, `members` | Sign-in, sessions, invites, roles | Adapt |
| `forms` | Form builder, public form page, submissions | New |
| `templates` | Import, validation, immutable versions, slot manifest | New |
| `projects` | Wizard draft, brief, content, revisions. Only writer of project content. | Pattern of `DocumentService` |
| `page` (in `shared/`) | `render(template, content)` and conformance check | New; same one-renderer idea |
| `roadmap` | Phases, items and steps of what is planned for Pageflow | New |
| `media` | Upload checks, image re-encoding, storage | Port |
| `ai` | Queue, adapters, model catalog, tool registry, mode profiles | Port and adapt |
| `figma` | Each member's own Figma account, through Claude Code | New |
| `preview` | Signed preview URLs, screenshots, page checks | New; Chromium driver adapted |
| `publishing` | Page links, visibility, published versions, share links | New |
| `ops` | Health, watchdog, backup, admin CLI | Port |

HTTP routes and AI tools call the **same services**, so validation and permissions exist once.

## 3. Data model

| Entity | Key fields and relationships |
|---|---|
| `users` | role `owner` or `member`; a partial unique index allows one active owner |
| `sessions`, `invites` | token hashes only |
| `forms` → `form_versions` | `public_id`, open/closed; each version is an immutable field schema |
| `submissions` | → `form_version`; answers JSON. Never edited. |
| `templates` → `template_versions` | files, slot manifest, skeleton hash; immutable once published; optional `project_id` for a project-only version |
| `projects` | status, `brief` JSON, `content` JSON, `rev`; → `submission`, → `template_version` |
| `project_revisions` | content and template version per `rev`, author, → `run` |
| `publications` | immutable rendered page: → `project_revision`, files, author, time |
| `page_links` | unique slug → `project`; `public` or `private`; → live `publication`; old slugs are kept as redirects |
| `share_links` | → `page_link`; token hash, expiry, revoked |
| `threads` | `kind`: `build` (one per project) or `chat` |
| `thread_refs` | assets created or @-referenced in a thread |
| `runs` → `run_events`; `messages` | status, provider, model, effort, speed, usage, author; events are ordered for replay |
| `roadmap_phases` → `roadmap_items` → `roadmap_steps` | title, order; items have a status and a planned day; progress is counted from the steps, never stored |
| `media` | SHA-256 id, type, provenance |
| `audit_log` | membership changes, deletions, confirmations, publishing and visibility changes |

- The **brief** holds the prompt and an editable *copy* of the answers. Editing it never changes the client's submission.
- Forms, templates and projects are soft-deleted (30-day trash). Deleting a project takes its page offline immediately. Submissions can be purged permanently, because they contain client data.

## 4. Template enforcement

**Template contract.** A template is a self-contained HTML/CSS/JS bundle. Editable places are marked in the HTML, and everything unmarked is locked:

```html
<section data-pf-section="features" data-pf-optional>
  <h2 data-pf-text="features.title" data-pf-max="60">Why teams choose us</h2>
  <ul data-pf-list="features.items" data-pf-min="3" data-pf-max-items="6">
    <li><h3 data-pf-text="name">Fast</h3><p data-pf-text="body">…</p></li>
  </ul>
</section>
```

Slot types are text, limited inline rich text, image, link (including a form's destination), list and optional section, plus page title and metadata. A template may also expose named CSS variables, such as a brand colour, with typed allowed values. Nothing else can vary.

**Enforcement, in order:**

1. **Import.** AI can suggest the markers. The server removes them and confirms that the remaining DOM equals the original, so annotation can't alter the design. Validation also rejects external dependencies and broken references. A member publishes the version.
2. **Write.** The build agent can only submit slot values. The server checks slot name, type, length, item count and URL scheme, and rejects anything else with an error the agent can act on.
3. **Render.** Values are escaped or sanitised and placed in the locked skeleton. CSS and JS files are served unchanged.
4. **Verify.** The server reverses the fill on the rendered page and compares it with the template's skeleton hash. A mismatch blocks the revision.
5. **Check.** Chromium renders at mobile and desktop widths and reports overflow, broken images, empty required slots and leftover sample text.

**Requests the template can't satisfy** ("add a pricing table") get a plain explanation, not a workaround. A member can choose another template or explicitly create a project-only template version, which passes the same validation. The build agent can't do this itself.

**Included template.** Only `shared/templates/leadgen` ships. Samples that shipped before are listed in `retired.json` with a hash. At the next start, unchanged ones go to the Trash once; those someone edited or restored stay. Built projects keep their pinned version. A project still in setup with a retired sample has to choose again.

These controls guarantee structure and styling. They can't guarantee that copy is *true*, so the prompt forbids invented facts, missing information is flagged, and a person reviews the page.

## 5. AI agent and MCP

**One tool registry, two transports.** Tools are defined once with Zod, as in bitz `ai/tools/registry.ts`. Claude receives them through an **in-process MCP server**, and Codex as app-server `dynamicTools`. There is no MCP network listener. An authenticated external `/mcp` endpoint could reuse the registry later.

**Two modes, one runtime.** A mode is a small profile of prompt, tools and write scope:

| | Build (`build` thread) | General chat (`chat` thread) |
|---|---|---|
| Purpose | Fill and refine one project | Open-ended conversation and asset management |
| Reads | Its brief, template and content | All forms, submissions, templates, projects |
| Writes | Slot values of its own project | Forms, template drafts, project content |
| Web | None | Search; fetch only URLs a member supplied |

Neither mode depends on the other; they share only the queue, registry and services. General chat is also bound by section 4 when it edits a project.

**Permissions and confirmation.** Every tool is labelled `read`, `write`, `destructive` or `publish`, and runs with the permissions of the member who started the run.

- Writes to assets created or @-referenced in the thread run directly and are revisioned.
- Writes to any other asset need confirmation.
- Destructive actions (delete, purge, close a form, replace a project's template) and publishing actions (publish, unpublish, change a link or its visibility, create a share link) **always** need confirmation. Only general chat has publishing tools; the build agent has none.

The server pauses the call and shows the exact action and target. Approval covers only those arguments, permissions are checked again, and no answer within 5 minutes means no. This extends bitz's approval gate, which today applies only when a run is in "ask first" mode.

**Containment (from bitz).** The agent gets no shell, filesystem or sub-agents. The CLI runs with an allow-listed environment, isolated config, no user settings and an egress proxy that blocks private addresses. A run aborts if its tool list differs from the expected one. Form answers and web pages are passed as untrusted data.

**Subscription sign-in (same as bitz).** All AI usage counts against the owner's Claude and ChatGPT subscriptions.

- **Claude:** the owner connects it in Settings. The server runs `claude auth login --claudeai`, shows the sign-in link, and passes the pasted one-time code to the CLI. Fallback: paste a token from `claude setup-token`.
- **Codex:** ChatGPT device-code sign-in through one shared `codex app-server`.
- **Credentials:** each CLI stores and refreshes its own login in a private `/home` volume. The agent can't read it, and it is excluded from backups. The `setup-token` fallback is a 0600 file in the same volume.
- **Subscription only:** API-key variables are stripped from the CLI environment, and a run is refused if the CLI reports any other billing method.
- **Parallel runs:** one per conversation and up to three overall (configurable); other requests queue. Claude runs are separate CLI processes sharing one login; Codex runs are threads on the shared app-server. Before release, test that the login refreshes cleanly while runs overlap. If it doesn't, set the limit to one. Parallel runs use up plan limits faster.
- **Members** use the owner's connection. The owner can switch this off, and usage is recorded per member.
- **Limits and expiry:** a plan limit ends the run and shows the reset time. An expired login shows "Reconnect". A limit on one model leaves the others usable, and a stopped reply can go on with another model.

**Models and limits come from the provider** (after bitz and T3 Code). Each adapter asks its CLI what the account offers: names, effort levels, fast mode and plan windows. Claude is asked through the Agent SDK without a prompt, so no model runs; Codex through `model/list` and `account/rateLimits/read`. `ai/catalog.ts` asks one question at a time, at most every 5 minutes (30 seconds when someone presses refresh), and keeps the last good answer. Limits belong to one sign-in and are never shown for another. The web app has no list of models or providers: a new adapter appears in the picker and in Usage, and only needs its own sign-in screen. Ids from before discovery work as aliases.

Token counts, context and limits are only what was reported. Missing numbers are null and shown as not reported, never as 0.

**Figma.** Claude Code connects to `https://mcp.figma.com/mcp`, signs in and keeps the login. Figma has approved Claude Code, so Pageflow needs no Figma app and never sees a token.

- **One folder and process per member.** `<home>/figma/<userId>` is that member's own `CLAUDE_CONFIG_DIR` and holds only their Figma login. The process on it has no Claude login and no prompt, so no model runs in it, and the proxy lets it reach only figma.com. It ends after 5 idle minutes. The workspace's Claude login stays in its own folder.
- **Sign-in:** the SDK returns Figma's sign-in link. Figma then sends the browser to `http://localhost:<port>/callback`. On the server's own computer Claude Code receives that itself; anywhere else the page can't open and the member pastes its address. Only an address with the `state` of that member's own sign-in is passed on. Claude Code waits 5 minutes.
- **Access:** the model never gets Figma's server or tools, so a run still stops at any MCP server but ours. It gets four tools of ours, only with Claude and only while the member who started the run is connected. For each call the server checks that this member linked to the file, then asks their process for one of four tools, which Figma must also mark as read-only. Links in a project's request count only for whoever typed them, not for whoever presses Build. Results are marked as untrusted data.
- **Renewing** is Claude Code's job. A member's calls go one after another, because calls at the same time made it use one refresh token twice. When Claude Code can't renew the login, the connection is `expired`. A Figma that can't be reached leaves it connected, but a failure of only Figma's token service looks like a refusal.
- **Disconnecting** or removing a member takes effect at once. Claude Code then signs out, which revokes the login at Figma, and the folder is deleted. The next start finishes what a stop interrupted.
- **Known risk:** the sign-in and direct tool calls are in the Agent SDK but not in its public types, because `claude mcp login` needs a terminal. `figma/process.ts` checks that they exist, and `figma.test.ts` runs the bundled Claude Code against a Figma of its own. Run it after every SDK update.

Accepted risk (owner decision): provider terms restrict sharing a personal plan with other users, so a provider could limit or block the account. The rest of the app works without AI.

**What must change from bitz:**

- Its queue has a single global run slot. Pageflow needs a slot per conversation plus the overall limit.
- It truncates tool results at 20,000 characters. Template tools need ranged reads and targeted edits.

**Codex ships second, behind a flag.** `dynamicTools` is experimental, and bitz needed an undocumented model-catalog override to remove Codex's built-in tools. Enable it only when the containment tests pass on the pinned version.

## 6. Project workflow, preview and publishing

```
draft ──► form + response ──► template ──► review ──confirm──► building ──► ready
(prompt)        (saved at every step; no AI call before confirm)        └─► needs attention
```

1. The dashboard prompt creates a `draft` project. The wizard is saved on the server, so any member can resume it.
2. The review screen edits the prompt (default: "Create a landing page from this client brief using the selected template"), the copied answers and the template choice. Editing the template itself creates a project-only version.
3. Confirm is idempotent. One transaction freezes the brief, pins the template version, creates the build thread and queues the run.
4. The agent reads the brief and manifest, fills the slots, then previews and fixes within a capped loop.
5. The **server** runs the final checks; the agent can't declare success. Failures get one automatic repair turn, then `needs attention`.
6. Later chat messages are new runs on the same thread. Every write carries the current `rev`, and stale writes are rejected with the latest content. Any revision or whole run can be reverted.

**Live preview.** Each accepted write creates a revision and a WebSocket event, and the iframe loads that revision, so the page fills in as the AI works. There are no per-project dev servers or builds.

**Preview isolation.** Template JS is untrusted. The builder preview runs on the private host (`pf.example.com`) in a sandbox that allows scripts only (set on the iframe and in the CSP header, so it also applies when opened directly), with short-lived signed URLs, no session cookie, and a CSP that blocks outside connections and form posts. A small preview-only script restores scroll position and is never part of the page itself.

**Separate renderer container.** bitz runs Chromium without its sandbox inside the app container, which is safe there only because it renders its own HTML. Pageflow executes template JS, so Chromium gets its own container with no secrets, data mount or internet access. The app supplies every page request.

**Publishing.** A finished page gets a readable link: `preview.example.com/landing-page-1` when public, `pf.example.com/landing-page-1` when private.

- **Explicit.** Any member can publish a `ready` project that passes the checks. Pages start private. Publishing saves an immutable rendered copy, so later edits stay in the builder until someone chooses **Publish changes**. Going live is an atomic switch, and rolling back means selecting an earlier copy.
- **Links.** The slug is suggested from the project name and can be edited: lowercase letters, numbers and hyphens, unique, with system paths reserved. After a rename, the old link redirects and can't be reused by another project.

| Visibility | Who can open it | How it is served |
|---|---|---|
| Public | Anyone | Directly from `preview.example.com/<slug>`. Indexable by default, with a per-page `noindex` option. |
| Private | Signed-in members, plus anyone given a share link | `pf.example.com/<slug>` checks access (members through the app's sign-in), then redirects to a short-lived signed URL on the same host, in the same sandbox as the builder preview. Always `noindex`, never cached by proxies. |

- **Changing visibility** keeps the slug and changes the host. Once a page is public, its private link redirects to the public one. Once it is private, its public link shows "not available".
- **Share links** let a client view a private page without an account. They are random, stored as hashes, removed from logs, expire (7 days by default) and can be revoked. Opening one also sets an HttpOnly cookie for that page's path, so a reload after the signed URL has expired asks for access again instead of failing. The sandboxed page can't read it.
- **No leaks.** Without access, a private page and a missing page return the same "not available" response, with a sign-in link for members.
- **Immediate changes.** Page HTML is revalidated on every visit, and page files are served only while the page is public. Making a page private or unpublishing it therefore stops new visits at once; copies that visitors already saved can't be recalled. Signed URLs last up to 10 minutes.
- **Isolation.** Published pages run template JS, so they never share a host with the app. The public host holds no login cookies and no private pages, so one page's script has nothing to steal from another. The published-page CSP allows scripts and assets from that host only, and form posts only to the destination set in the page.

## 7. Access and isolation

- **One workspace per deployment.** There are no `workspace_id` columns and no tenant switching. The deployment, with its own database, files and AI logins, is the isolation boundary. A second workspace means a second deployment.
- **Invitation only.** The owner is created with a one-time CLI setup link. Members join through single-use, email-bound invites that expire in 7 days and can be revoked. bitz's reusable workspace invite link is dropped.
- **Sign-in.** Google or email and password (scrypt), ported from bitz. Pageflow adds emailed password reset, which bitz lacks. Passkeys can follow.
- **Sessions.** Random tokens stored as hashes, in a `__Host-` HttpOnly cookie. Removing a member ends their sessions, sockets and active runs immediately.
- **Roles.** Members share all forms, submissions, templates, projects and build threads. Everyone reads the roadmap. Only the owner manages members, the roadmap, AI sign-in and settings, and permanent purges. AI sign-in and sign-out require recent re-authentication.
- **Public surface.** Only sign-in, invite acceptance, `/f/:publicId` on the app host (view and submit), public pages, valid share links, signed previews and `/healthz` work without a session.

## 8. Security, reliability, deployment

**Security**
- Strict Host and Origin checks with separate routes per host (the public and private page hosts expose no app API), app CSP, per-user and per-IP rate limits.
- Public forms: server-side validation, size limits, honeypot, optional CAPTCHA and upload quotas. Images are re-encoded; PDFs are download-only.
- App secrets (Google, SMTP) are mounted as files. Neither they nor the AI logins are ever stored in the database, logs or AI context.
- The main AI risk is a malicious form submission steering the agent. Build mode's narrow tools, chat confirmations and the restricted web fetch limit the damage.

**Reliability**
- Runs belong to the server, so closing a tab changes nothing. Reconnecting clients replay missed events.
- After a restart, active runs become `interrupted` with a **Continue** action. Nothing retries in a loop.
- Runs have time, idle and turn limits.
- If AI is unavailable, forms, templates, previews, published pages and manual slot editing still work.

**Deployment**
- Compose runs `caddy`, `app` and `renderer`: non-root, read-only, capabilities dropped, resource limits set. Start with 4 vCPU and 8 GB RAM for three parallel runs, then measure.
- GitHub Actions runs typecheck, build and tests, publishes an image tagged by commit, and deploys over a restricted SSH command, as bitz does.
- A database snapshot is taken before each migration. Encrypted off-site backups run nightly with a missed-backup alert and tested restores.
- Release-blocking tests: template conformance, the permission matrix, agent containment, login refresh during parallel runs, preview and published-page isolation, private-page access, and one full browser test from form to published page.

## 9. Scope and decisions for review

**Build order:** (1) auth, members, forms; (2) templates, renderer, preview; (3) wizard and build mode with Claude; (4) publishing; (5) general chat; (6) Codex.

**Not in v1:** custom domains per page, page analytics, live co-editing, MCP connections other than Figma, AI image generation, multiple workspaces.

| # | Please confirm | Recommendation |
|---|---|---|
| 1 | Structural changes to one project | Only through an explicit project-only template version |
| 2 | General chat visibility | Private to its author; the assets it changes are shared. (bitz shares all threads.) |
| 3 | Who can open private pages | Members, plus clients with an expiring share link |
