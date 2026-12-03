# IdentityHub

Report non-human identity (NHI) findings to Jira. Angular 22 frontend, NestJS 12
backend, SQLite through Prisma 7, TypeScript throughout.

> **Status.** All required features are implemented: sign-in with server-side
> sessions for several organizations, connecting an organization's Jira through
> Atlassian OAuth 2.0 (3LO), choosing its Jira project, reporting findings as
> Jira issues from the home page, the recent-tickets list, and the external
> REST API with API keys and idempotency. The optional bonus, the NHI blog
> digest, is not implemented.

## Requirements

- Node.js 26 (see `.nvmrc`; 22.22.3+ and 24.15+ also work) and npm
- For Jira: an Atlassian Cloud site and an OAuth 2.0 (3LO) app (below)

## Setup

```bash
npm run setup   # installs, builds, creates backend/prisma/dev.db, seeds demo users
npm start       # http://localhost:3000 (API and built UI)
```

For development with live reload, run `npm run dev`. The UI is at
http://localhost:4200 and proxies `/api` to the API on port 3000.

Settings live in `backend/.env`. Copy `backend/.env.example` to create it; every
variable is described there. Without it the app runs with defaults, and without
Jira.

### Demo users

All demo users have the password `IdentityHub-demo-2026` (set `SEED_DEMO_PASSWORD`
before seeding to change it).

| Organization | Users |
| --- | --- |
| Acme Corp | `alice@acme.test`, `bob@acme.test` |
| Globex Inc | `carol@globex.test`, `dave@globex.test` |

Users of one organization never see another organization's data.

## Connecting Jira

### 1. Create the Atlassian OAuth app (once)

1. Go to https://developer.atlassian.com/console/myapps/ and create an
   **OAuth 2.0 integration**.
2. **Permissions** → **Jira API** → add the scopes `read:jira-work`,
   `write:jira-work` and `read:jira-user`.
3. **Authorization** → **OAuth 2.0 (3LO)** → set the callback URL to
   `http://localhost:3000/api/jira/oauth/callback`. It must match exactly, so
   keep `APP_URL=http://localhost:3000` (the default) when running locally.
4. **Settings** shows the client ID and secret. Accounts other than the app's
   owner can only authorize the app once **Distribution** sharing is enabled.

### 2. Configure the backend

Add the following to `backend/.env`. Set all three or none: a partial set stops
the app at startup.

```bash
JIRA_CLIENT_ID=...
JIRA_CLIENT_SECRET=...
JIRA_TOKEN_ENCRYPTION_KEY=...   # openssl rand -base64 32
```

The client secret and the Jira tokens stay on the server. The tokens are stored
encrypted (AES-256-GCM) and never reach the browser. If you change the
encryption key, existing connections can no longer be read and must be
reconnected.

### 3. Connect

Sign in, open **Jira connection settings** (`/settings/jira`), choose **Connect
Jira** and accept the consent screen at Atlassian. If the Atlassian account can
access several Jira sites, choose one afterwards. Any user of the organization
can choose the site, reconnect or disconnect.

### 4. Choose the Jira project

On the same page, pick the project that findings are reported to: search by
name or key, or type a project key. The backend checks the key with Jira and
saves the project only if the connected account can create issues in it. It
also stores the issue type to use ("Task" if the project has it, otherwise the
first type that isn't a sub-task). The project applies to the whole
organization; choosing another site, reconnecting to a different site or
disconnecting clears it.

## Reporting a finding

On the home page, enter a title (one line, at most 255 characters), a
description (at most 10,000 characters) and optionally a severity, then choose
**Create Jira issue**. The backend creates the issue in the organization's
project and stores the finding only after Jira confirmed it. The issue gets:

- the title as its summary;
- the description in Atlassian Document Format: blank lines separate
  paragraphs, other line breaks are kept, everything is plain text (Jira markup
  is not interpreted); a "Severity: …" line first when a severity is given, and
  "Reported via IdentityHub" last;
- the labels `identityhub` and, with a severity, `severity-low`,
  `-medium`, `-high` or `-critical` (Jira's Priority field is not used).

The project's issue type must have Summary, Description and Labels on its
create screen (they are on Jira's default screens). Before each issue is
created, the backend checks this with Jira's create metadata. If one is
missing, nothing is sent and the page names the fields to add to the create
screen in Jira (or choose another project).

What the page shows after submitting:

- **Created:** a link to the issue. The form is cleared.
- **Not created** (for example no project chosen, missing Jira permission, Jira
  refused the issue, Jira busy): the reason. Nothing was created in Jira; the
  input stays for another try.
- **Outcome unknown** (Jira timed out, answered with a 5xx, or the connection
  dropped): Jira may have created the issue. The page links to the project's
  `identityhub` issues in Jira and keeps the input; sending it again requires
  ticking "I checked Jira, and the issue was not created". This is a reminder
  for the user, not a guarantee against duplicates.
- **Created but not saved** (the database write failed after Jira created the
  issue): the issue's key and link, and a note not to submit again. The issue
  stays in Jira and the error is logged with its key.

## Recent tickets

Below the form, the home page lists the 10 most recently created findings of
the organization in its **currently selected** Jira project, newest first:
severity (or "—"), title (opens the Jira issue in a new tab) with the issue
key, and creation time. The list comes from IdentityHub's own database; it
makes no Jira call.

- The creation time is when Jira confirmed the issue to IdentityHub.
- Choosing another project shows that project's findings. Findings of earlier
  projects are kept, just not listed. Without a selected project the list is
  empty and links to the Jira settings.
- **Refresh** reloads the list; it also reloads after a finding is created. If
  loading fails, the last list stays visible, marked as possibly out of date.
- The mock-up's **Status** column and paging are not built: the status lives
  only in Jira, and showing it would need a Jira call on every load (or a
  sync). A deleted or no-longer-visible issue still appears; its link opens
  Jira's own "not found" page.

## API keys

Under **API keys** (`/settings/api-keys`), any signed-in user can create a key
for the organization (with a name, such as "CI scanner") and revoke keys.

- The whole key (`ihub_<id>_<secret>`) is shown **once**, right after it is
  created. IdentityHub stores only its SHA-256 hash; lists show only
  `ihub_<id>_…`.
- A key acts as the user who created it, in that user's organization. It
  works only for `POST /api/v1/findings`: every other endpoint, including key
  management, still requires a signed-in browser session.
- Revoking takes effect on the next request. Revoked keys stay listed.

## External API

```
POST /api/v1/findings
Authorization: Bearer <API key>
Content-Type: application/json
Idempotency-Key: <optional, 1-255 of A-Z a-z 0-9 . _ : ->
```

```bash
curl -i -X POST http://localhost:3000/api/v1/findings \
  -H "Authorization: Bearer $IDENTITYHUB_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: scan-2026-12-03-svc-deploy-prod" \
  -d '{"title":"Stale Service Account: svc-deploy-prod","description":"No sign-in for 180 days.","severity":"high"}'
```

The body is the same as in the UI: `title` (required, one line, at most 255
characters), `description` (required, at most 10,000 characters) and
`severity` (optional: `low`, `medium`, `high`, `critical`). Any other field,
such as an organization, is refused. The request creates a real Jira issue in
the organization's selected project, exactly like the form.

**201 Created**

```json
{
  "finding": {
    "id": "6f1c2a4e-…",
    "title": "Stale Service Account: svc-deploy-prod",
    "severity": "high",
    "createdAt": "2026-12-03T10:15:00.000Z",
    "jiraIssue": {
      "key": "SEC-42",
      "url": "https://your-site.atlassian.net/browse/SEC-42",
      "project": { "key": "SEC", "name": "Security" }
    }
  }
}
```

**Errors** are JSON: `{ "statusCode", "message", "errorCode" }`.

| Status | `errorCode` | Meaning |
|---|---|---|
| 400 | (validation) / `invalid_idempotency_key` | Invalid body or header. Nothing sent to Jira. |
| 401 | | Missing, malformed, unknown or revoked key (`WWW-Authenticate: Bearer`). |
| 403 | `jira_forbidden` | The connected Atlassian account may not create issues there. |
| 409 | `jira_not_connected`, `jira_site_required`, `jira_project_required`, `jira_reconnect_required`, `jira_issue_type_unavailable`, `jira_project_fields_unavailable` (+ `fields`), `jira_project_requires_fields` (+ `fields`) | The organization's Jira setup needs attention. |
| 409 | `idempotency_request_in_progress` | A request with this Idempotency-Key is still running; retry later. |
| 422 | `idempotency_key_reused` | The Idempotency-Key was used with a different body. |
| 429 | | More than 30 requests per minute with this key (`Retry-After`). |
| 502 | `jira_request_failed` | Jira gave an unexpected answer while the issue type was checked, before the issue was sent. Nothing was created; retry later. |
| 502 | `jira_issue_rejected` | Jira refused the issue. Nothing was created. |
| 502 | `jira_issue_outcome_unknown` (+ `checkUrl`) | **Jira may have created the issue.** See below. |
| 500 | `finding_not_saved` (+ `jiraIssue`) | The issue **was** created, but IdentityHub couldn't store the finding. Don't resend. |
| 503 | `jira_not_configured` | The server has no Jira OAuth settings. Nothing was created; retrying won't help until Jira is configured (see "Connecting Jira"). |
| 503 | `jira_unavailable` | Jira is busy or unreachable. Nothing was created; retry later. |

Every error except `jira_issue_outcome_unknown` and `finding_not_saved` means
no Jira issue was created.

### Retries and Idempotency-Key

- **Without `Idempotency-Key`, every request is a new attempt.** Retrying
  after a lost response or a `jira_issue_outcome_unknown` can create a
  duplicate Jira issue.
- **With it**, for the same API key and Idempotency-Key within 24 hours:
  - after a success, a `jira_issue_outcome_unknown` or a `finding_not_saved`,
    a retry gets the **stored response again** (with `Idempotent-Replayed:
    true`) and nothing is sent to Jira;
  - after an error that created nothing (such as 503 or 409), the key is free
    and a retry is a new attempt;
  - while the first request is still running, a retry gets 409;
  - a different body with the same key gets 422.
- This is **not exactly-once**. After `jira_issue_outcome_unknown`, IdentityHub
  doesn't know whether the issue exists and never sends it again under that
  key. Check Jira (`checkUrl` lists the project's `identityhub` issues); if it
  wasn't created, send the request with a **new** Idempotency-Key. A request
  whose server stopped mid-way is reported the same way after 2 minutes.
- Keys are scoped per API key: another key, or the same key after 24 hours,
  starts fresh.

## Tests and checks

```bash
npm test        # backend unit + e2e, frontend unit
npm run lint    # backend lint and type check
```

The backend e2e tests use a throwaway SQLite database per file and a fake
Atlassian client, so they never contact Atlassian.

## Design notes

- **Sessions:** HttpOnly `SameSite=Lax` cookie (`__Host-` prefixed and `Secure`
  over HTTPS), stored in the database; 2 h idle and 12 h absolute lifetime.
  State-changing requests from other sites are refused, and login is rate
  limited per IP and per email + IP.
- **OAuth:** each connect attempt is bound to the user, their organization and
  their browser session. `state` is single use, stored only as a hash, and
  valid for 10 minutes. The callback requires that same signed-in session.
- **Tenancy:** every Jira query is scoped to the signed-in user's organization
  on the server. The client never sends an organization, Jira URL or token.
- **Token refresh:** Atlassian rotates refresh tokens and revokes the whole
  grant if an old one is reused outside its 10-minute leeway. The backend
  records each refresh attempt in the database before sending it:
  - An answer that may hide a processed refresh (timeout, network error, 408,
    5xx, or a 4xx without an OAuth error code) is retried at most once, by a
    later request, between 30 s and 5 minutes after the first attempt.
    Otherwise the connection is marked "reconnect needed".
  - An explicit OAuth error (such as `invalid_client`) or a 429 means nothing
    was rotated. It doesn't count against that one retry.
- **Creating issues:** before sending, the backend reads the stored issue
  type's create metadata from Jira (every page of it). It refuses with the
  field names, rather than letting Jira reject the issue, when Summary,
  Description or Labels is not on the create screen (or can't be set), and
  when the issue type requires fields IdentityHub doesn't fill.
  The create request is sent once. Only a 401, which Jira returns before doing
  anything, leads to one refresh and one more attempt. A timeout, a dropped
  connection, a 408 or 5xx, or a success answer without an issue id and key is
  reported as "outcome unknown" and never retried, since the issue may exist.
  Every other error means no issue was created. The issue link is built from
  the stored site URL and the issue key, not taken from Jira's answer. No
  database transaction is open during a Jira call.
- **Jira API calls:** always to `api.atlassian.com/ex/jira/{cloudId}` with the
  stored site; a project key is URL-encoded as a single path segment. A 401
  from Jira marks the access token as expired (only if it is still the stored
  one), refreshes it and repeats a read once. Jira's 403 becomes our 403
  `jira_forbidden`; timeouts and 5xx become 503. No Jira response body is
  passed to the client or the logs.

## Known limitations

- **Single server instance.** Login rate limits and the "one refresh at a time"
  lock are kept in memory. Several instances would need shared storage for the
  rate limits. The database already stops two instances from sending the same
  refresh.
- **One Atlassian account per organization.** An Atlassian account connected to
  one organization is refused for another. Atlassian keeps one grant per app
  and account, so authorizing such an account from a second organization still
  issues new tokens on that shared grant. Atlassian doesn't document the effect
  on the first organization's tokens; it may have to reconnect.
- **Interrupted refreshes.** If a refresh's answer is lost and the one retry
  also fails, or more than 5 minutes pass first, the organization has to
  reconnect. This is deliberate: reusing a possibly rotated refresh token could
  revoke the grant.
- **Wrong client credentials.** With an invalid `JIRA_CLIENT_ID` or
  `JIRA_CLIENT_SECRET`, each request that needs a token refresh calls Atlassian
  again and fails with 503. There is no backoff. The connection itself is kept
  and works again once the credentials are fixed.
- **Disconnect doesn't revoke access at Atlassian.** Atlassian documents no
  revocation endpoint. Disconnecting deletes the stored tokens; remove the app
  under "Connected apps" in the Atlassian account to revoke it there too.
- **Account ID across several sites.** The connecting user's Atlassian account
  ID is read from Jira's `/myself` on the first site. Atlassian account IDs are
  global, but this was verified with a single-site account only.
- **No roles.** Every user of an organization can connect, choose the site and
  project, disconnect, and manage API keys.
- **Project list.** The picker shows at most 50 matching projects; searching
  narrows the list, and a key can always be typed. The list shows what the
  connecting Atlassian account can create issues in, not what each IdentityHub
  user can see in Jira.
- **A project deleted or restricted in Jira later** is noticed when the next
  finding is reported (it is refused with "choose the project again").
- **Duplicates after an unknown outcome.** IdentityHub can't tell whether Jira
  created an issue whose answer was lost. The user is asked to check Jira
  before resubmitting, but nothing stops a second issue if they don't. Two
  browser tabs submitting the same finding also create two issues.
- **Created but not saved.** If the database write fails after Jira created the
  issue, the issue exists in Jira without a finding in IdentityHub. It is not
  deleted, and it is recorded only in the error log and on the user's screen.
- **Recent tickets** show IdentityHub's record, not Jira's current state: no
  status, and an issue deleted or moved in Jira is still listed. Links were
  built from the site URL at creation; if the Atlassian site is renamed, older
  links point to the old address.
- **API keys** don't expire and have no scopes: a key can create findings for
  its organization until it is revoked. There is no "last used" time. Any user
  of the organization can create and revoke any of its keys.
- **API keys act as their creator.** A key keeps working while it isn't
  revoked, also when the user who created it no longer signs in. There is no
  workflow for removing users; revoke a departing user's keys by hand.
- **API rate limit and idempotency** are per server process for the rate limit
  (in memory) and per API key for idempotency. The limit of 30 requests per
  minute applies to each key; there is no cap for the organization as a
  whole, so several keys can send more together. Idempotency covers the external
  API only; the UI relies on the "I checked Jira" confirmation.
- **Required custom fields** are not supported: a project whose issue type
  requires fields other than summary, description and labels (without a
  default) can't be used.
- **`npm audit` in `backend/`** reports moderate advisories in `glob` and
  `minimatch`, used only by development tools such as Jest, and 3 high ones
  that are a single issue: GHSA-7589-6fvf-x4pw, a regular-expression denial
  of service in `effect`, which the Prisma CLI (`prisma`, through
  `@prisma/config`) uses to read its configuration. The running server doesn't load either package: it uses
  `@prisma/client` with the libsql adapter. The CLI only reads this
  repository's own `prisma.config.ts`, never untrusted input. The suggested
  fix (`npm audit fix --force`) installs Prisma 6.12, which doesn't support
  this Prisma 7 setup, so it isn't applied; the advisory goes away with a
  Prisma release that updates `effect`.
