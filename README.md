# Pageflow

Pageflow turns a client’s answers into a landing page. A client fills in a form, a member picks a template, and an AI writes the page. It can only fill the places the template marks as editable, so the design stays as it is. Members refine the page, then publish it publicly or share it privately.

One workspace per installation, by invitation only. AI runs on your own Claude subscription; there are no API keys. How it works is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

You need [Node](https://nodejs.org) 24 or newer, and Chrome, Edge or Chromium for screenshots and page checks. It works on Windows, macOS and Linux.

```
npm run setup
npm run dev
```

`npm run dev` prints a **one-time link that creates the owner**. Open it in Chrome, Edge or Firefox.

| | Address |
|---|---|
| Pageflow | http://pageflow.localhost:4300 |
| Public pages | http://preview.localhost:4310 |
| Private pages and previews | http://pf.localhost:4310 |
| Emails (nothing is really sent) | http://localhost:4325 |

One template, “Lead generation”, is included. For an example form, responses and two finished projects, run `npm run cli -- demo` once the owner exists.

### As in production, with Docker

You need Docker 28 or newer with Compose, such as Docker Desktop, and Node for the commands.

```
npm run stack
```

The first build takes several minutes. It then prints the addresses and the owner link. The app is at http://pageflow.localhost:8080, pages are at `preview.localhost:8080` and `pf.localhost:8080`, and emails at http://localhost:4325. Development and Docker keep separate data. Both use port 4325, so run one at a time or change `PAGEFLOW_INBOX_PORT`.

| Command | |
|---|---|
| `npm run stack:stop` | Stops it and keeps the data |
| `npm run stack:logs` | Follows the logs |
| `npm run stack:cli -- <command>` | `setup`, `doctor`, `demo`, `backup` or `restore` |

## Connect Claude

In Pageflow, open **Settings → AI** as the owner and choose **Connect** for Claude. Open the link, sign in, and paste the code you get back. Without AI, everything else works: forms, templates, editing pages by hand and publishing.

The login is stored in its own folder (`.pageflow/home`, or the `home` volume in Docker). Your personal `claude` and `codex` logins are never read. All members use this connection; the owner can switch that off.

The model list in the chat comes from the connected account, so new models appear without an update of Pageflow. **Usage**, next to it, shows how full the conversation is, the tokens used and what is left of the plan. These are only numbers the provider reported. What it doesn’t report is shown as not reported.

Codex is off by default. See [Known limits](#known-limits).

## Connect Figma (optional)

Each member can connect their own Figma account in **Settings → Connections**. The AI can then read designs they link to in a message. It can’t change anything in Figma. There is nothing to set up: Pageflow’s own Claude Code connects to Figma, so Figma’s page asks for access for “Claude Code”.

1. Choose **Connect**, open the link and allow access within 5 minutes.
2. The browser ends at an address that starts with `http://localhost`. If Pageflow runs on the same computer, you are done. Otherwise the page can’t open, which is expected: copy its whole address and paste it in Pageflow.

This works with Claude models only, not with Codex. Your personal Claude and Figma logins are never used.

## Settings

Nothing has to be set. For development, copy `.env.example` to `.env`; for Docker, copy `deploy/.env.example` to `deploy/.env`. Both files explain every setting. The most useful ones:

| Setting | |
|---|---|
| `PAGEFLOW_SMTP_HOST`, `_PORT`, `_USER`, `PAGEFLOW_MAIL_FROM` | Send real email instead of using the local inbox |
| `PAGEFLOW_GOOGLE_CLIENT_ID` | Google sign-in, which is hidden until it is set up. The redirect address is `<app address>/api/auth/google/callback` |
| `PAGEFLOW_MAX_RUNS` | AI runs at the same time (3) |
| `PAGEFLOW_APP_URL`, `PAGEFLOW_PUBLIC_URL`, `PAGEFLOW_PRIVATE_URL` | The three addresses. They must be three different hosts |

Secrets are files, never settings. In development, `PAGEFLOW_SMTP_PASSWORD_FILE` and `PAGEFLOW_GOOGLE_CLIENT_SECRET_FILE` hold their paths. In Docker, write them to `deploy/secrets/smtp-password` and `deploy/secrets/google-client-secret`.

## Back up and restore

```
npm run cli -- backup                      # writes ./backups/pageflow-….tar.gz, also while Pageflow runs
npm run cli -- restore <file> --force      # stop `npm run dev` first
```

With Docker, use `npm run stack:cli -- backup` and `npm run stack:cli -- restore <file> --force`. That restore stops and starts the app by itself.

- A backup holds the database and all uploaded files, so **keep it private**. It doesn’t hold AI logins: after restoring on another computer, connect Claude again.
- `--force` replaces existing data. The old data is moved to a `replaced-…` folder, not deleted.
- After a restore, everyone signs in again, and earlier invites and share links no longer work. Members removed and pages unpublished since the backup are back, so check both.

Data is in `.pageflow/data`, or in the `data` volume in Docker. `docker compose -f deploy/compose.yaml down -v` deletes everything in Docker, including the AI login.

## Production

https://pageflow.rightleftagency.com runs the Docker stack on one Ubuntu server. Public pages are on `pages.preview.pageflow.rightleftagency.com`, private ones on `private.preview.pageflow.rightleftagency.com`. Every push to `main` goes there once all checks have passed: GitHub Actions publishes the images it checked, then runs [deploy/deploy.sh](deploy/deploy.sh) on the server. A version that doesn’t become healthy turns the run red and the previous one starts again. If the database can no longer be used by the previous version, the new one stays.

Everything is in `/opt/pageflow` on the server. After changing `.env`, run the latest `deploy` job again. After changing only a file in `secrets`, `docker restart pageflow-app-1` is enough. The first deploy needs, once:

- Docker 28 or newer, and `kernel.apparmor_restrict_unprivileged_userns=0` in `/etc/sysctl.d` for Chromium’s sandbox
- `/opt/pageflow/.env` (see `deploy/.env.example`) and the three files in `/opt/pageflow/secrets`, a folder only root can open. The files themselves are readable (0644)
- `deploy.sh` as `/usr/local/bin/pageflow-deploy`, and a key in root’s `authorized_keys` that starts with `restrict,command="/usr/local/bin/pageflow-deploy"`
- in GitHub’s `production` environment, the secret `DEPLOY_SSH_KEY` and the variables `DEPLOY_HOST` and `DEPLOY_KNOWN_HOSTS`

Nothing makes backups by itself. Commands run as `docker exec pageflow-app-1 pageflow <command>`.

## If something doesn’t work

Start with `npm run cli -- doctor`, or `npm run stack:cli -- doctor`. It checks the settings, database, disk, Chromium, AI programs and email.

| | |
|---|---|
| The owner link has expired | `npm run cli -- setup` prints a new one |
| “Port … is in use” | Stop the other program, or change the port in `.env` |
| `pageflow.localhost` doesn’t open | Some browsers, such as older Safari versions, don’t know `.localhost` names. Use Chrome, Edge or Firefox |
| Publishing says that the page can’t be checked | Chromium wasn’t found. Set `PAGEFLOW_CHROMIUM_PATH` |
| AI says “Reconnect” | The login has expired. Connect again in Settings → AI |
| AI work was interrupted | Pageflow was restarted. Press **Continue** in the conversation |
| `renderer` stays unhealthy on Ubuntu | Ubuntu blocks what Chromium’s sandbox needs: `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` |
| Docker says that the network overlaps | Set another `PAGEFLOW_NET` in `deploy/.env` |

## Work on it

| Folder | |
|---|---|
| `shared/` | API contract, template rules and the one page renderer |
| `server/` | HTTP and WebSocket API, database, AI runtime, command line |
| `web/` | The app. [docs/DESIGN.md](docs/DESIGN.md) describes the interface |
| `deploy/` | Docker images, Compose and Caddy |

```
npm run e2e:install    # once: the browser for the tests
npm run check          # typecheck, lint, tests, build and browser tests
```

Tests use a scripted AI and never a real login. `web/e2e` tests the interface with mock data, and `web/e2e-real` the built app with the real server.

## Known limits

- **Codex** stays off until its containment has been proven with a real ChatGPT login. To try it anyway, set `PAGEFLOW_CODEX=on`. In development, also run `npm install --global @openai/codex@0.175.0`.
- **Claude’s terms** restrict sharing a personal plan with other people. Anthropic could limit the account.
- **Plan limits:** Claude’s come from an experimental part of its SDK. A login made with `claude setup-token` can’t ask for them, so they show only after a reply that brings them. Codex’s separate limits for single models aren’t shown.
- **Fast mode** can use paid extra usage. It is hidden for accounts that can’t use it.
- **Codex models** are read when Codex starts. New ones appear after a restart or a new sign-in.
- **Figma:** how much can be read depends on each member’s plan and seat. What the AI read for one member stays in the project’s conversation, which all members see. The connection uses parts of Claude’s SDK that aren’t in its public types, so an update could break it.
- **The included template** sends its form to an https address you enter. Until then it tells visitors that nothing was sent. Its tablet and phone layouts are derived, because the design only has a desktop one.
- One installation is one workspace on one server.
