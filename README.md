# IdentityHub

IdentityHub is a web application for reporting **non-human identity (NHI) findings**, such as stale service accounts, leaked API keys or over-privileged tokens, as issues in an organization's Jira Cloud project. Security users sign in, connect their organization's Jira through Atlassian OAuth, choose the target project, and report findings from the UI. Scanners and CI pipelines report through a REST API with API keys. Each organization's users, Jira connection, findings and keys are kept separate from every other organization's.

> **Status:** a take-home assignment, not a production deployment. This README describes what is implemented; the original assignment brief is not part of this repository. An optional NHI blog digest was not implemented. Known limitations are listed [below](#known-limitations).

## Features

| Area | What is implemented |
|---|---|
| **Authentication** | Email and password sign-in with server-side sessions in an `HttpOnly`, `SameSite=Lax` cookie (2 h idle and 12 h absolute lifetime by default). Passwords hashed with scrypt. Rate-limited login. CSRF protection for state-changing requests. |
| **Multi-tenancy** | Every user belongs to one organization. The organization always comes from the server-side session or the API key, never from request input. Every tenant query is scoped by organization, and composite foreign keys stop a row from pointing at a user of another organization. |
| **Jira integration** | Atlassian OAuth 2.0 (3LO). One connection per organization. Tokens encrypted at rest with AES-256-GCM and refreshed with rotation-safe handling. Site and project selection, validated against Jira. |
| **Findings** | A title, description and optional severity become a Jira issue (labels `identityhub` and `severity-<level>`, description in Atlassian Document Format). The finding is stored only after Jira confirms the issue. Lost or ambiguous Jira responses are reported as "outcome unknown" and never retried automatically. |
| **Recent tickets** | The organization's 10 newest findings in the currently selected project, read from IdentityHub's own database. |
| **API keys** | Created and revoked in the UI. The whole key is shown once; only its SHA-256 hash is stored. A key acts as its creator, in the creator's organization. |
| **External API** | `POST /api/v1/findings` with a Bearer API key, an optional `Idempotency-Key`, and a rate limit of 30 requests per minute per key. |

## Architecture

A single NestJS process serves the REST API under `/api` and the built Angular app, so the browser talks to one origin. In development, the Angular dev server proxies `/api` to the backend.

```mermaid
flowchart LR
    Browser["Angular SPA"] -- "same-origin /api, session cookie" --> API
    Client["Scanner / CI"] -- "Bearer API key" --> API
    subgraph Server["NestJS backend"]
        API["Auth, Jira, Findings, API keys, Health modules"]
        Static["Static Angular build"]
    end
    Browser -- "page load" --> Static
    API -- "Prisma (libsql adapter)" --> DB[("SQLite")]
    API -- "OAuth, token refresh" --> AtlAuth["auth.atlassian.com"]
    API -- "Jira REST v3" --> AtlApi["api.atlassian.com"]
```

| Layer | Technology |
|---|---|
| Frontend | Angular 22 (standalone components, signals), TypeScript |
| Backend | NestJS 12, `@nestjs/authentication` (sessions, API keys), `@nestjs/throttler`, Zod validation |
| Database | SQLite through Prisma 7 with the libsql driver adapter |
| Tests | Jest and Supertest (backend unit and end-to-end), Vitest through the Angular CLI (frontend unit) |

## Prerequisites

- **Node.js** 22.22.3+, 24.15+ or 26+ (`.nvmrc` pins 26), and npm.
- **For Jira (optional):** your own Atlassian Cloud site with Jira, a project in it where you can create issues, and an OAuth 2.0 (3LO) app that you create in the Atlassian developer console (see [Connecting Jira](#connecting-jira)). A free Jira Cloud plan is sufficient. IdentityHub is not tied to any particular site: each reviewer uses their own. The rest of the app runs without Jira.
- Port **3000** free (and **4200** for development mode).

## Quick start

```bash
git clone https://github.com/veroinkazolobov/identityhub
cd identityhub
npm run setup   # install all dependencies, build frontend and backend, create and migrate the SQLite database, seed demo users
npm start       # serves the API and the built UI at http://localhost:3000
```

Run all commands in this README from the repository root (the `identityhub` folder).

Open http://localhost:3000 and sign in with a [demo user](#demo-users). No `backend/.env` is needed for this: without one, the app runs on defaults and without Jira. To enable Jira, add the settings described in [Connecting Jira](#connecting-jira) and restart; no rebuild is needed.

The **Findings** page (the start page) shows the report form and **Recent tickets** only when Jira is ready to use:

- **Jira not configured on the server:** only a message that an administrator must set the Jira OAuth variables. The **Jira** page shows the same message.
- **Jira configured, but the organization is not ready:** only a message naming the missing step (connect Jira, choose a site or a project, or reconnect Jira), with a link to the **Jira** page.
- **Jira status could not be loaded:** the form and Recent tickets are shown anyway, and the server refuses a finding it cannot send to Jira.

This only hides the list: stored findings are not changed or deleted, and Recent tickets shows them again once Jira is ready with the same project.

For a full check: sign in, connect Jira ([Connecting Jira](#connecting-jira)), report a finding, then create an API key and send one through the API ([Using the API](#using-the-api)).

npm may print warnings about packages with install scripts during setup; the setup still completes. `npm start` serves the last build, so run `npm run build` after changing code.

### Development mode

```bash
npm run dev     # backend with watch mode on :3000, Angular dev server on :4200
```

Run `npm run setup` once first: development mode does not create or seed the database. Open http://localhost:4200. After the Jira OAuth consent, the backend sends the browser back to port 4200, because `backend/.env.development` sets `FRONTEND_URL=http://localhost:4200`.

### Useful scripts

| Command | What it does |
|---|---|
| `npm run setup` | `npm install`, then `npm ci` for backend and frontend, build, `db:migrate`, `db:seed` |
| `npm start` | Runs the built backend (`node dist/main`), which also serves the built UI |
| `npm run dev` | Backend (`nest start --watch`) and frontend (`ng serve`) together |
| `npm run build` | Builds the frontend, then the backend (including `prisma generate`) |
| `npm run db:migrate` | Applies the Prisma migrations (`prisma migrate deploy`) |
| `npm run db:seed` | Creates or updates the demo organizations and users (needs a backend build) |
| `npm test` | Backend unit tests, backend end-to-end tests, frontend unit tests |
| `npm run lint` | Backend lint (oxlint) and type check (`tsc`) |
| `npm --prefix backend run db:reset` | **Deletes all data**, re-applies the migrations and re-seeds |

## Configuration

The backend reads `backend/.env`, which is git-ignored. Copy the template to create it:

```bash
cp backend/.env.example backend/.env
```

Every variable is optional except as noted. Without the file, the app runs on the defaults below and without Jira. Variables already set in the shell take precedence over the file. Startup fails with a clear message, without printing the rejected values, if a variable is invalid.

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test` or `production`. The seed script refuses to run in `production`. |
| `PORT` | `3000` | HTTP port for the API and the built UI. If you change it, set `APP_URL` to the same port (for example `PORT=3100` with `APP_URL=http://localhost:3100`), and use the matching callback URL in the Atlassian app ([Connecting Jira](#connecting-jira)). With `npm start`, the UI and API are both served on `PORT`. In development mode (`npm run dev`), the Angular dev server's `/api` proxy (`frontend/proxy.conf.json`) always targets port 3000, so keep `PORT` at 3000 there. |
| `APP_URL` | `http://localhost:3000` | Public origin of the app. Determines the OAuth callback URL, and over `https` turns on `Secure` and `__Host-` session cookies and HSTS. |
| `DATABASE_URL` | `file:./prisma/dev.db` | SQLite file; must start with `file:`. Relative paths are resolved against `backend/`. |
| `SESSION_ABSOLUTE_TTL` | `12h` | Maximum session lifetime (`30m`, `2h`, `1d` format). |
| `SESSION_IDLE_TTL` | `2h` | Idle timeout. |
| `FRONTEND_URL` | origin of `APP_URL` | Where the browser lands after the Jira OAuth callback; an origin only. Development mode sets it to `http://localhost:4200`. |
| `JIRA_CLIENT_ID` | — | OAuth client ID. **Set all three Jira variables or none**; a partial set stops startup. |
| `JIRA_CLIENT_SECRET` | — | OAuth client secret. Server-side only; never sent to the browser. |
| `JIRA_TOKEN_ENCRYPTION_KEY` | — | 32 random bytes, base64-encoded: `openssl rand -base64 32`. Encrypts the stored Jira tokens. Changing it makes existing connections unreadable, and they must be reconnected. |
| `SEED_DEMO_PASSWORD` | documented demo password | Password for all seeded demo users; at least 12 characters. |

`backend/.env.development` is committed on purpose. It holds only the development `FRONTEND_URL` and no secrets.

## Database

- SQLite database at `backend/prisma/dev.db` by default, created by `npm run db:migrate` (part of `npm run setup`).
- The schema is in `backend/prisma/schema.prisma`, and the migrations are in `backend/prisma/migrations/`. They are applied with `prisma migrate deploy`. There is no automatic migration at startup.
- `npm run db:seed` is idempotent: it upserts by organization slug and user email.

### Demo users

**Development and demo use only.** These accounts are created by the seed script (`backend/src/database/seed.ts`), which refuses to run when `NODE_ENV=production`. All share the default demo password `IdentityHub-demo-2026`. If `SEED_DEMO_PASSWORD` was set (in the shell or `backend/.env`) when seeding, that value is the password instead.

| Organization | Users |
|---|---|
| Acme Corp | `alice@acme.test`, `bob@acme.test` |
| Globex Inc | `carol@globex.test`, `dave@globex.test` |

Signing in as users of both organizations, for example in two browsers, shows that their data stays separate.

## Connecting Jira

**Required by the code** (`backend/src/jira/jira-oauth.config.ts` and `atlassian-oauth.client.ts`):

- **Callback URL:** `<APP_URL origin>/api/jira/oauth/callback`. With the default `APP_URL`, that is `http://localhost:3000/api/jira/oauth/callback`, also in development mode.
- **Scopes:** IdentityHub requests `read:jira-work`, `write:jira-work`, `read:jira-user` and `offline_access`. If the granted scopes lack any of them, the connection is refused ("missing scope"), and only Jira sites granted both `read:jira-work` and `write:jira-work` can be used.
- **Credentials:** set all three `JIRA_*` variables, or none.

**Atlassian console steps** (from Atlassian's developer console; not verifiable from this repository):

1. **Create the Atlassian OAuth app (once).** In https://developer.atlassian.com/console/myapps/, create an **OAuth 2.0 integration**.
   - **Permissions → Jira API:** add `read:jira-work`, `write:jira-work` and `read:jira-user`. `offline_access` is not added here: IdentityHub requests it when connecting, to receive a refresh token.
   - **Authorization → OAuth 2.0 (3LO):** set the callback URL above. It must match exactly.
   - **Credentials:** the console provides the app's **Client ID** and **Client Secret**. Copy both; they become `JIRA_CLIENT_ID` and `JIRA_CLIENT_SECRET` in the next step.
   - **Distribution:** accounts other than the app owner can authorize the app only after sharing is enabled.

   The Client ID and Client Secret identify the IdentityHub *server* to Atlassian. They go only into `backend/.env` and are never entered in the UI. They are not IdentityHub API keys (see [Using the API](#using-the-api)).
2. **Configure the backend.** Create `backend/.env` from the template if you haven't (`cp backend/.env.example backend/.env`), and set:

   ```bash
   JIRA_CLIENT_ID=<Client ID from the Atlassian console>
   JIRA_CLIENT_SECRET=<Client Secret from the Atlassian console>
   JIRA_TOKEN_ENCRYPTION_KEY=<output of: openssl rand -base64 32>
   ```

   Without `openssl`: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.

   Restart the backend: stop `npm start` (or `npm run dev`) with Ctrl+C and start it again. No rebuild is needed. If a variable is invalid or only some of the three are set, startup stops and names the variable.
3. **Connect.** Sign in, open **Jira** in the top navigation (`/settings/jira`) and choose **Connect Jira**. If the page still says Jira is not configured, the backend did not pick up the variables. After consenting at Atlassian you return to this page. If the account can access several Jira sites, choose one.

   One Atlassian account can be connected to only one IdentityHub organization. To try both demo organizations with Jira, use a different Atlassian account for the second.
4. **Choose the project.** Search by name or key, or type a key. The backend saves the project only if the connected account can create issues in it. Its issue type ("Task" if available) must have Summary, Description and Labels on its create screen. That is checked before each issue is created, and missing fields are named in the error.

Any user of the organization can connect, choose the site and project, or disconnect. Disconnecting deletes the stored tokens. To revoke access at Atlassian too, remove the app under the account's "Connected apps".

## Using the API

An IdentityHub API key lets a scanner or pipeline call IdentityHub. It is created in IdentityHub and is unrelated to the Jira Client ID and Client Secret. The key acts as the user who created it, in that user's organization, so that organization must have Jira connected and a project chosen:

- If Jira is not configured on the server, the request returns 503 (`jira_not_configured`).
- If Jira is configured but the key's organization has not connected Jira or selected a project, it returns 409 (`jira_not_connected` or `jira_project_required`).

1. Sign in, open **API keys** (`/settings/api-keys`), create a key and copy it when it is shown: it is never shown again. It starts with `ihub_`.
2. Make it available to the example below:

   ```bash
   export IDENTITYHUB_API_KEY='<the key you copied>'
   ```

3. Send a finding using the `curl` example below. On success (201), the issue is created in the organization's Jira project and appears under **Recent tickets** for every user of that organization.

```bash
curl -i -X POST http://localhost:3000/api/v1/findings \
  -H "Authorization: Bearer $IDENTITYHUB_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: scan-2026-12-03-svc-deploy-prod" \
  -d '{"title":"Stale Service Account: svc-deploy-prod","description":"No sign-in for 180 days.","severity":"high"}'
```

- **Body:**
  - `title`: required; one line, at most 255 characters.
  - `description`: required; at most 10,000 characters.
  - `severity`: optional; `low`, `medium`, `high` or `critical`.

  Any other field, including an organization, is rejected with 400.
- **201 Created:** `{ "finding": { "id", "title", "severity", "createdAt", "jiraIssue": { "key", "url", "project": { "key", "name" } } } }`.
- **Errors:** JSON `{ "statusCode", "message", "errorCode" }`. Body validation errors are 400 with the problems listed in `message` and no `errorCode`.
  - Only `jira_issue_outcome_unknown` (502, the issue *may* exist; includes a `checkUrl` to search Jira) and `finding_not_saved` (500, the issue exists but was not stored) can mean an issue was created.
  - Every other error means nothing was created in Jira.
- **Idempotency-Key** (optional, `[A-Za-z0-9._:-]{1,255}`, per API key, kept for 24 h):
  - A retry with the same key and body replays the stored response with `Idempotent-Replayed: true`, and nothing is sent to Jira.
  - The same key with a different body gives 422.
  - A request still in progress gives 409.
  - An error that created nothing frees the key for another attempt.
  - This is not exactly-once: after an unknown outcome, check Jira and retry with a *new* key.
- **Rate limit:** 30 requests per minute per key (429 with `Retry-After`).
- **Revocation** takes effect on the next request. Keys work only on this endpoint, and key management requires a browser session.

The full error table is in the [technical guide](docs/IDENTITYHUB_TECHNICAL_GUIDE.md#9-external-findings-api).

## Tests

```bash
npm test       # backend unit + backend e2e + frontend unit
npm run lint   # backend oxlint + tsc type check
```

- **Backend unit tests** (`backend/src/**/*.spec.ts`) cover crypto, configuration validation, the Atlassian and Jira clients, issue mapping and the services.
- **Backend end-to-end tests** (`backend/test/*.e2e-spec.ts`) start the real application against a fresh, migrated SQLite database per test file. Atlassian and Jira are replaced by in-process fakes, so **no test contacts Atlassian** and no credentials are needed. They cover authentication, tenant isolation, OAuth, token refresh, projects, findings, API keys, idempotency and rate limits.
- **Frontend unit tests** (`frontend/src/**/*.spec.ts`) cover services, guards, the HTTP interceptor and components.

## Design decisions and scope

**Architecture**

- **One origin, server-side sessions.** The backend serves the built UI, so the browser uses an `HttpOnly` session cookie and no tokens are held in JavaScript. Sessions can be revoked immediately and the user's organization is reloaded on every request; the cost is a database read per request.
- **The organization is the tenant boundary.** It always comes from the session or the API key. Queries are scoped by it, and composite foreign keys tie every user-owned row to its user's organization.
- **One Jira connection and one project per organization.** Any member connects Jira and chooses the project; every finding, from the UI or the API, goes to that project. The project is chosen on the settings page rather than per finding.
- **Recent tickets come from IdentityHub's own records.** They list only issues this app created, with no Jira call per page load.
- **API keys act as their creator** and work only on `POST /api/v1/findings`. Keys are managed only from a browser session, so a leaked key cannot create or revoke keys.
- **Jira first, then the database.** A finding is stored only after Jira confirms the issue. No database transaction is held open during Jira calls; concurrent updates rely on conditional single-statement writes instead.
- **Unknown outcomes are surfaced, not retried.** A timeout, 5xx or malformed success from Jira when creating an issue may hide a created issue. The UI then requires the user to confirm they checked Jira before resubmitting. The API stores the outcome under the `Idempotency-Key`. The only automatic retry is after a 401, which Jira returns before doing anything.
- **Token refresh is rotation-safe.** Each refresh is recorded in the database before it is sent. A refresh with an unknown outcome is retried at most once, 30 s to 5 min later. Otherwise the connection is marked "reconnect needed" rather than reusing a possibly rotated refresh token.
- **Secrets stay server-side.** The browser never receives Jira tokens, the client secret or API key hashes. Logs contain no tokens, keys or finding text; the e2e tests check this.

**Scope**

- Out of scope by decision: the optional NHI blog digest bonus, roles within an organization, syncing ticket status from Jira, and dedicated mobile layouts.
- SQLite and a single process keep setup to one command; moving to PostgreSQL and shared rate-limit storage is the path to running several instances.

## Known limitations

- **Single instance.** Login and API rate limits and the in-process refresh de-duplication are kept in memory. SQLite is a single-file database.
- **No roles.** Every user of an organization can manage the Jira connection and all API keys.
- **API keys** have no expiry, scopes or "last used" time. They act as their creator and keep working until revoked, also after that user stops signing in.
- **Duplicates are possible** after an unknown Jira outcome if the user resubmits without checking, and from two browser tabs, since the UI has no idempotency key.
- **Created but not saved.** If the database write fails after Jira created the issue, the issue remains in Jira without a local record. The response and the error log name its key.
- **Recent tickets** show IdentityHub's record, not Jira's current state: there is no status column and no sync.
- **Unsupported Jira projects.** Projects whose issue type requires additional custom fields cannot be used.
- **Disconnect** does not revoke the grant at Atlassian.
- **No browser end-to-end tests.** The UI is covered by component unit tests and the backend by HTTP-level e2e tests; nothing drives a real browser or a real Atlassian site.
- **Login rate limit** counts every attempt, successful ones included: 5 per 15 minutes per email and IP, and 10 per minute per IP. Repeated test sign-ins can hit it (429). The counters are held only in the backend process's memory, so restarting the backend resets them.
- **`npm audit`** in `backend/` reports advisories in development-only tooling (Jest dependencies) and in the Prisma CLI's configuration loader (`effect`). The running server does not load either. The suggested `npm audit fix --force` would downgrade Prisma to an incompatible major version, so it is not applied.

## Repository layout

```
backend/    NestJS API: src/ (modules), prisma/ (schema, migrations), test/ (e2e and fakes)
frontend/   Angular UI: src/app/core (services, guards), features (pages), layout, shared
docs/       IDENTITYHUB_TECHNICAL_GUIDE.md
```

## Further reading

[`docs/IDENTITYHUB_TECHNICAL_GUIDE.md`](docs/IDENTITYHUB_TECHNICAL_GUIDE.md) is the detailed technical guide (in English). It covers the architecture, the implementation of each feature, security per mechanism, the main data flows, the design decisions and their trade-offs, and the known limitations with recommended improvements.
