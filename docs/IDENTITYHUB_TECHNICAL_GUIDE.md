# IdentityHub – Technical Guide

> This document describes the actual implementation of IdentityHub as it exists in this repository: backend, frontend, Prisma schema and migrations.
> Every claim is based on code, schema, migrations or tests that were read. Where something cannot be verified from the code, this is stated explicitly.
>
> Conventions:
> - **Implemented** – behavior that exists in the code (and usually in the tests as well).
> - **Limitation** – a known gap or trade-off in the current implementation.
> - **Recommendation** – a suggested improvement; not implemented.
> - **Not verified** – cannot be confirmed from the code alone.

## Table of contents

1. [Product overview](#1-product-overview)
2. [Technology stack](#2-technology-stack)
3. [Repository structure](#3-repository-structure)
4. [Authentication and session management](#4-authentication-and-session-management)
5. [Multi-tenancy and data isolation](#5-multi-tenancy-and-data-isolation)
6. [Jira integration](#6-jira-integration)
7. [Findings management](#7-findings-management)
8. [API keys](#8-api-keys)
9. [External Findings API](#9-external-findings-api)
10. [Database design](#10-database-design)
11. [Frontend architecture](#11-frontend-architecture)
12. [End-to-end user flows](#12-end-to-end-user-flows)
13. [Security architecture](#13-security-architecture)
14. [Testing strategy](#14-testing-strategy)
15. [Configuration and running](#15-configuration-and-running)
16. [Limitations and future improvements](#16-limitations-and-future-improvements)
17. [Design Rationale and FAQ](#17-design-rationale-and-faq)

---

## 1. Product overview

IdentityHub is a web application for reporting security findings about **non-human identities (NHI)** – service accounts, API keys, tokens and the like – as issues in Jira Cloud.

Implemented capabilities:

| Capability | Short description | Details |
|---|---|---|
| Sign-in | Email + password, server-side session, `HttpOnly` cookie | [Section 4](#4-authentication-and-session-management) |
| Multi-tenancy | Every user belongs to exactly one `Organization`; all data is separated by organization | [Section 5](#5-multi-tenancy-and-data-isolation) |
| Jira connection | Atlassian OAuth 2.0 (3LO), one connection per organization, encrypted tokens | [Section 6](#6-jira-integration) |
| Site and project selection | The organization chooses a site from the grant and a project in which the connected account can create issues | [Section 6](#6-jira-integration) |
| Reporting a finding | UI form → Jira issue → local `Finding` record | [Section 7](#7-findings-management) |
| Recent tickets | The organization's 10 most recent findings in the selected project, read from the local database | [Section 7](#7-findings-management) |
| API keys | Creation, one-time display, revocation; only a hash is stored | [Section 8](#8-api-keys) |
| External API | `POST /api/v1/findings` with a Bearer API key and an optional `Idempotency-Key` | [Section 9](#9-external-findings-api) |

**Not implemented:** the optional bonus (NHI blog digest), as stated in [README.md](../README.md).

### Architecture

A single Node.js (NestJS) process serves both the API under `/api` and the static Angular build. In development, the Angular dev server (port 4200) forwards `/api` to the backend through a proxy ([proxy.conf.json](../frontend/proxy.conf.json)). The browser therefore always talks to a single origin, which is what allows a `SameSite=Lax` cookie without CORS.

```mermaid
flowchart LR
    subgraph Clients
        SPA["Angular 22 SPA (browser)"]
        EXT["External client (CI, scanner)"]
    end

    subgraph Server["NestJS 12 process (PORT, default 3000)"]
        STATIC["ServeStaticModule: frontend/dist/frontend/browser"]
        GUARD["Global authentication guard: SessionAuth / ApiKeyAuth"]
        AUTH["AuthModule: /api/auth/*"]
        JIRA["JiraModule: /api/jira/*"]
        FIND["FindingsModule: /api/findings, /api/v1/findings"]
        KEYS["ApiKeysModule: /api/api-keys"]
        HEALTH["HealthModule: /api/health"]
        PRISMA["PrismaService (PrismaLibSql adapter)"]
    end

    DB[("SQLite file: backend/prisma/dev.db")]
    ATLAUTH["auth.atlassian.com (OAuth)"]
    ATLAPI["api.atlassian.com (Jira REST v3)"]

    SPA -- "same-origin /api + sid cookie" --> GUARD
    SPA -- "GET / (static files)" --> STATIC
    EXT -- "Authorization: Bearer ihub_..." --> GUARD
    GUARD --> AUTH
    GUARD --> JIRA
    GUARD --> FIND
    GUARD --> KEYS
    AUTH --> PRISMA
    JIRA --> PRISMA
    FIND --> PRISMA
    KEYS --> PRISMA
    HEALTH --> PRISMA
    PRISMA --> DB
    JIRA -- "token exchange / refresh" --> ATLAUTH
    JIRA -- "sites, projects, issues" --> ATLAPI
    FIND -. "via JiraIssuesService" .-> JIRA
```

Guiding principles that recur throughout the code:

1. **The server is the source of truth for identity and organization.** The client never sends an `organizationId`, a Jira URL or a token. All request body schemas are `z.strictObject` ([login.schema.ts](../backend/src/auth/login.schema.ts), [finding.schema.ts](../backend/src/findings/finding.schema.ts), [api-keys.schema.ts](../backend/src/api-keys/api-keys.schema.ts), and `selectSiteSchema` and `selectProjectSchema` in [jira.controller.ts](../backend/src/jira/jira.controller.ts)), so any extra field is rejected with 400.
2. **No transaction is held open during a call to Atlassian.** Instead of transactions, the code uses single-statement conditional writes (`updateMany`/`deleteMany` that check `count`). Details in [Section 10](#10-database-design).
3. **A clear distinction between a definite failure and an unknown outcome.** Every call to Jira or Atlassian is classified: is it known for certain that nothing happened? Operations with an unknown outcome (timeout, 5xx) are never resent automatically.
4. **Secrets stay on the server.** The client secret lives in the environment; tokens are encrypted with AES-256-GCM; API keys are stored only as SHA-256 hashes; logs contain no tokens and no finding text (tests verify this).

---

## 2. Technology stack

| Layer | Technology | Version (from `package.json`) | Rationale / notes |
|---|---|---|---|
| Runtime | Node.js | `^22.22.3 \|\| ^24.15.0 \|\| >=26`, `.nvmrc` = 26 | `process.loadEnvFile` and `require(esm)` of the Nest packages |
| Backend framework | NestJS | `@nestjs/core` `^12.0.1` | Includes `useSecurityHeaders` (built-in Helmet 8), `enableCsrfProtection`, `StandardSchemaValidationPipe` |
| Authentication | `@nestjs/authentication` | `0.1.8` (an early, pinned release) | Global guard, `@Public()`, `SessionCookieProvider`, `SignInService`, `ApiKeyProvider` |
| Rate limiting | `@nestjs/throttler` | `6.8.0` | In-memory counters; the guard is applied per route, not globally |
| Static | `@nestjs/serve-static` | `^12.1.1` | Serves the Angular build, excludes `/api{/*path}` |
| Validation | Zod | `^4.6.7` | Through Standard Schema: `@Body({ schema })` |
| ORM | Prisma | `7.10.1` with `@prisma/adapter-libsql` | The client is generated into `backend/src/generated/` (in `.gitignore`) |
| DB | SQLite via `@prisma/adapter-libsql` 7.10.1 → `@libsql/client` 0.17.4 → `libsql` (native) 0.5.29 | – | A local file. Foreign key enforcement comes from the binary's default (`DEFAULT_FOREIGN_KEYS`), not from configuration in the code – see [5.4](#54-layer-3-database-constraints--composite-foreign-keys) |
| Crypto | `node:crypto` | – | scrypt for passwords, AES-256-GCM for tokens, SHA-256 for session tokens and API keys |
| Frontend | Angular | `^22.3.0` | Standalone components, signals, functional guards and interceptors, Reactive Forms |
| Backend tests | Jest 30 + ts-jest + Supertest | – | Unit (`*.spec.ts`) and e2e (`test/*.e2e-spec.ts`) |
| Frontend tests | Vitest (`^5.0.0`) through `ng test` | – | Unit specs for components and services |
| Lint | oxlint + `tsc` (typecheck) | – | `npm run lint` |
| Dev orchestration | `concurrently` | `^10.1.0` | `npm run dev` runs the backend and frontend together |

**Why SQLite?** This is a take-home: zero infrastructure, and `npm run setup` creates everything. The cost: file-level write locking and a single process. Moving to PostgreSQL is mostly a change of adapter and provider in Prisma (**Recommendation**, [Section 16](#16-limitations-and-future-improvements)).

**Why the official Nest packages rather than Passport/JWT?** `@nestjs/authentication` provides a "deny by default" global guard, timing-safe comparisons, protection against session fixation and login CSRF, and a ready-made API key format. This avoids hand-written security code.

---

## 3. Repository structure

```
cyera-identityhub/
├── package.json                 # root scripts: setup, dev, build, start, test, lint
├── README.md                    # run instructions, API description, design notes, known limitations
├── backend/
│   ├── .env.example             # documented template (no real values)
│   ├── .env.development         # dev defaults (FRONTEND_URL only), committed
│   ├── prisma.config.ts         # loads backend/.env, defines schema and migrations
│   ├── prisma/
│   │   ├── schema.prisma
│   │   └── migrations/          # 7 migrations
│   ├── src/
│   │   ├── main.ts              # bootstrap, listen(PORT)
│   │   ├── setup-app.ts         # HTTP setup shared by main and the e2e tests
│   │   ├── app.module.ts        # Config, Database, Authentication, Throttler, feature modules, ServeStatic
│   │   ├── config/              # env.schema.ts, app-url.ts, paths.ts
│   │   ├── database/            # PrismaService, DatabaseModule, seed.ts
│   │   ├── common/              # clock.ts, crypto/password.ts, crypto/token-cipher.ts
│   │   ├── auth/                # login/logout/me, PrismaSessionStore, SessionAuth, throttling
│   │   ├── jira/                # OAuth, tokens, connection, projects, issues, Atlassian clients
│   │   ├── findings/            # UI + external controllers, service, repository, idempotency
│   │   ├── api-keys/            # ApiKeyAuth, ApiKeyOnly, throttler, controller, service
│   │   └── health/              # GET /api/health
│   └── test/                    # e2e specs + helpers (fake-atlassian, test-app, test-database)
└── frontend/
    ├── proxy.conf.json          # /api → http://localhost:3000 (dev only)
    └── src/
        ├── styles.scss, styles/ # design tokens, base, components
        └── app/
            ├── app.config.ts, app.routes.ts
            ├── core/            # auth, findings, jira, api-keys: services, models, guards, interceptor
            ├── features/        # login, home, jira-settings, api-keys
            ├── layout/          # app-shell (header, nav, logout)
            └── shared/          # short-date.pipe
```

Conventions:
- Each backend feature module has a controller (HTTP only), a service (logic) and, where needed, a repository (Prisma). `organizationId` reaches the repository as an explicit parameter, not through a global context.
- Unit tests sit next to the code; e2e tests are in [backend/test/](../backend/test/).
- The generated Prisma client (`backend/src/generated/`) is not in Git; `npm run db:generate` creates it.

---

## 4. Authentication and session management

### 4.1 Components

| Component | File | Role |
|---|---|---|
| `AuthenticationModule.forRootAsync` | [app.module.ts](../backend/src/app.module.ts) | Sessions: `absoluteTtl` = `SESSION_ABSOLUTE_TTL` (12h), `idleTtl` = `SESSION_IDLE_TTL` (2h), `touchInterval` = `'1m'`, `cookie.secure` = `isHttps(APP_URL)` |
| `AuthController` | [auth.controller.ts](../backend/src/auth/auth.controller.ts) | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` |
| `loginSchema` | [login.schema.ts](../backend/src/auth/login.schema.ts) | `z.strictObject`: email (trim, lowercase, ≤254, `z.email()`), password (1–1024) |
| `AuthService.verifyCredentials` | [auth.service.ts](../backend/src/auth/auth.service.ts) | Looks up by email and **always** checks a password (a dummy hash for a non-existent user) |
| `hashPassword` / `verifyPassword` | [password.ts](../backend/src/common/crypto/password.ts) | scrypt with N=2^17, r=8, p=1, `maxmem` 256 MiB, 16-byte salt, 64-byte key, NFC normalization; format `scrypt$17$8$1$<salt>$<key>` |
| `PrismaSessionStore` | [prisma-session.store.ts](../backend/src/auth/prisma-session.store.ts) | Stores sessions in the `Session` table; `getSession` joins the user + organization |
| `SessionAuth` | [session-auth.provider.ts](../backend/src/auth/session-auth.provider.ts) | `extends SessionCookieProvider`; `validate()` returns `session.extra.user` |
| `AuthUser` | [auth-user.ts](../backend/src/auth/auth-user.ts) | `{ id, email, displayName, organizationId, organization: { id, name, slug } }` |
| Login throttling | [login-throttle.ts](../backend/src/auth/login-throttle.ts) | `ip`: 10 per minute; `email-ip`: 5 per 15 minutes |

### 4.2 Endpoints

| Method | Path | Auth | Input | Response | Notes |
|---|---|---|---|---|---|
| POST | `/api/auth/login` | `@Public()` | `{ email, password }` | 200 `{ user: { id, email, displayName }, organization: { id, name, slug } }` + `Set-Cookie` | `Cache-Control: no-store`; 400 for an invalid body; a generic 401 "Invalid email or password"; 403 for a cross-origin request; 429 from the throttler |
| POST | `/api/auth/logout` | `@Public()` | – | 204 | Deletes the session if one exists; always clears the cookie. A cross-origin request is rejected with 403 (CSRF) |
| GET | `/api/auth/me` | session | – | 200, same as login | `Cache-Control: no-store`; 401 without a session |

### 4.3 The session itself (library behavior, verified in `node_modules/@nestjs/authentication`)

- **Token:** 32 random bytes in base64url (43 characters). Only `sha256(token)` is stored in the database, as `Session.id`. A leak of the `Session` table does not allow impersonation (tested: *"stores only the SHA-256 of the token"* in [auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts)).
- **Cookie:** named `sid`, or `__Host-sid` when `Secure`. Attributes: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` only when `APP_URL` is https, and `Max-Age` = the time remaining until `expiresAt` at the moment of issuance (that is, the absolute TTL). No `Domain`. Tested in [auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts) (http: `sid`, `Max-Age=43200`, no `Secure`) and in [auth-https.e2e-spec.ts](../backend/test/auth-https.e2e-spec.ts) (`__Host-sid`, `Secure`).
- **Expiry:** `SessionService.validate` (in the library) rejects a session past its `expiresAt` **and deletes it**, and rejects a session past its idle timeout (`lastActiveAt + idleTtl`) **without deleting it**: according to a comment in the library code, another request may already have updated it. Such a row stays in the database until its `expiresAt` has also passed and it is removed by the cleanup (see below). A token that is not in the expected format is treated as "no cookie" and never reaches the database.
- **Missing user:** if `SessionAuth.validate` returns `null` (the user was deleted), `SessionCookieProvider` performs a `discard` on the session.
- **Cookie on a cross-origin request:** `SessionService.tokenFrom` ignores the cookie on a POST, PUT, PATCH or DELETE request from another origin (`isCrossOriginWrite`, the same algorithm as `enableCsrfProtection`). This is an additional layer beyond `SameSite=Lax`.
- **Touch:** `lastActiveAt` is updated at most once a minute (`touchInterval`). `touchSession` in the store is a conditional `updateMany` that only moves forward, so concurrent requests never move the time backwards.
- **Fixation:** `signIn` deletes the browser's previous session (`replacing`, only if the previous cookie is well-formed) and issues a new token (tested: *"replaces the session on login (fixation)"*).
- **Login CSRF:** in practice, a cross-origin login request is already rejected with 403 by `enableCsrfProtection` (the hook runs before routing). `signIn` contains an identical check (`refuseCrossOrigin`) as a second layer. Tested: *"refuses a cross-site login"*. The test does not distinguish which layer rejected the request.
- **Cleanup:** `PrismaSessionStore.createSession` INSERTs the new session, then runs a `deleteMany` for all sessions (of all users) whose `expiresAt` has passed. This is a "lazy" cleanup that runs only on login; there is no scheduled job, and without logins the table is never cleaned.

### 4.4 Why the organization is reloaded on every request

`PrismaSessionStore.getSession` joins `User` and `Organization` (`authUserSelect`, without `passwordHash`), and the result is passed on as `extra.user`. `SessionAuth.validate` returns it. This means:
- A deleted user's session ends immediately (and is also deleted by cascade: `Session.userId` with `onDelete: Cascade`). Tested: *"ends the session of a deleted user"*.
- A change to a user's organization (for example through the seed) takes effect on the next request; the `organizationId` is not "frozen" in the cookie or in the session.
- `Session` itself does **not** hold an `organizationId`. The link to the organization always goes through `User`.

### 4.5 Login rate limiting

- `LOGIN_THROTTLERS` are defined in `ThrottlerModule.forRoot` in [app.module.ts](../backend/src/app.module.ts). `ThrottlerGuard` is applied **only** to `login` (and to the external API – [Section 8](#8-api-keys)), with `@SkipThrottle({ default: true })` so that the API key throttler is not counted there.
- The `email-ip` key normalizes the email the same way the schema does, so different spellings of the same email are counted together (tested in [login-throttle.spec.ts](../backend/src/auth/login-throttle.spec.ts) and [login-throttle.e2e-spec.ts](../backend/test/login-throttle.e2e-spec.ts)). An email is not locked for a different IP, to avoid a global lockout of a user.
- **Every** login request is counted – successful ones and invalid bodies alike – because `ThrottlerGuard` runs before the validation pipe and before the password check. A user who signs in 6 times within 15 minutes from the same IP gets a 429.
- **Limitation:** the counters are kept in process memory. `trust proxy` is off, so behind a reverse proxy all requests appear to come from the same IP. There is no per-email limit across different IPs, so distributed credential stuffing is limited only to 10 per minute per IP.

### 4.6 Sequence: login and an authenticated request

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (Angular)
    participant G as Global auth guard
    participant T as ThrottlerGuard
    participant C as AuthController
    participant S as AuthService
    participant SI as SignInService
    participant ST as PrismaSessionStore
    participant DB as SQLite

    B->>T: POST /api/auth/login {email, password}
    Note over B,T: Nest CrossOriginProtection runs first (Sec-Fetch-Site / Origin)
    T->>T: ip (10/min) and email-ip (5/15min) counters
    T->>C: allowed
    C->>C: loginSchema (strictObject, trim, lowercase)
    C->>S: verifyCredentials(email, password)
    S->>DB: user.findUnique(email)
    S->>S: verifyPassword (scrypt), dummy hash if no user
    alt invalid
        S-->>C: null
        C-->>B: 401 Invalid email or password
    else valid
        C->>SI: signIn(user.id, {method: password})
        SI->>ST: deleteSession(previous sid) and createSession(sha256(token))
        ST->>DB: INSERT Session (and delete expired)
        SI-->>B: Set-Cookie sid=token, HttpOnly, SameSite=Lax
        C-->>B: 200 {user, organization}
    end

    B->>G: GET /api/auth/me (cookie sid)
    G->>ST: getSession(sha256(token)) with user and organization joined
    ST->>DB: SELECT Session JOIN User JOIN Organization
    G->>G: check absolute and idle expiry, touch at most once a minute
    G->>C: request.user = AuthUser
    C-->>B: 200 {user, organization}
```

### 4.7 Logout

`POST /api/auth/logout` is `@Public()` and always returns 204: with a valid session, with a stale cookie, or with no cookie at all (three tests in [auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts)). If `signOut()` returns `false` (no session), the controller still adds `clearCookie()`. Deleting the `Session` also deletes, by cascade, the `JiraOAuthAttempt` rows of that session (tested: *"logging out removes the attempt"*).

### 4.8 Frontend

- [auth.service.ts](../frontend/src/app/core/auth/auth.service.ts): `ensureLoaded()` queries `/api/auth/me` once (the promise is cached). A failure is treated as "not signed in", and the query is repeated on the next navigation.
- [auth.guards.ts](../frontend/src/app/core/auth/auth.guards.ts): `authGuard` (on the shell's `canActivateChild`) and `guestGuard` (on `/login`). `safeReturnUrl` prevents open redirects: only a path that starts with `/`, and not `//`, `/\` or `/login`.
- [unauthorized.interceptor.ts](../frontend/src/app/core/auth/unauthorized.interceptor.ts): a 401 from any `/api/*` (except `login`, `me` and `logout`) clears the local state and navigates to `/login?returnUrl=...`.
- The frontend never reads the cookie (it is `HttpOnly`); `AuthService.session` only mirrors `/me`.

---

## 5. Multi-tenancy and data isolation

> This section does not settle for "the system is secure". It spells out **where** exactly separation is enforced, **what** is tested, and **what** is not covered.

### 5.1 The model

- `Organization` is the tenant. Every `User` has a single `organizationId` (FK, `onDelete: Restrict`). `email` is globally unique, so the same person cannot belong to two organizations with the same email.
- There are no roles: every user in an organization can connect or disconnect Jira, choose a site and project, and manage API keys (**Limitation**, documented in the README).
- Organization data: `JiraConnection` (one per organization), `JiraOAuthAttempt`, `Finding`, `ApiKey`, and indirectly `IdempotencyKey` (through `ApiKey`) and `Session` (through `User`).

### 5.2 Where the `organizationId` comes from – Layer 1: identity

| Channel | Source of the `organizationId` | Where in the code |
|---|---|---|
| Browser session | `Session` → `User.organizationId`, loaded through a join on every request | [prisma-session.store.ts](../backend/src/auth/prisma-session.store.ts), [session-auth.provider.ts](../backend/src/auth/session-auth.provider.ts) |
| API key | `ApiKey.organizationId`, plus a check that `createdBy.organizationId === key.organizationId` | [api-key.auth.ts](../backend/src/api-keys/api-key.auth.ts) (`findKey`) |
| OAuth callback | The consumed `JiraOAuthAttempt` must match the current session's `organizationId`, `userId` and `sessionId` | [jira-oauth.service.ts](../backend/src/jira/jira-oauth.service.ts) |

**No input schema includes `organizationId`.** All body schemas are `z.strictObject` (the OAuth callback query is a plain `z.object`, because Atlassian may add parameters), so `{"organizationId": "..."}` in a body is rejected with 400. Undeclared query parameters are simply not read. Tested: *"an organization in the query is ignored; another organization's project isn't used"* in [findings-recent.e2e-spec.ts](../backend/test/findings-recent.e2e-spec.ts).

### 5.3 Layer 2: every query is filtered by organization

Every repository and service receives `organizationId` as an explicit parameter and includes it in the `where` clause:

| Location | Example of the mechanism |
|---|---|
| [jira-connection.repository.ts](../backend/src/jira/jira-connection.repository.ts) | `findUnique({ where: { organizationId } })`; every `updateMany` (`selectSite`, `selectProject`, `claimRefresh`, `saveRefreshed`, `markNeedsReconnect` ...) includes `organizationId` in its `where` |
| [findings.repository.ts](../backend/src/findings/findings.repository.ts) | `findRecent` filters by `organizationId`, `jiraCloudId`, `jiraProjectId` |
| [api-keys.service.ts](../backend/src/api-keys/api-keys.service.ts) | `list` by `organizationId`; `revoke` = `updateMany({ id, organizationId, revokedAt: null })`, and `count === 0` returns 404 `api_key_not_found` |
| [idempotency.service.ts](../backend/src/findings/idempotency.service.ts) | **Not** filtered by `organizationId` but by `apiKeyId` (unique `(apiKeyId, key)`). The `apiKeyId` comes from the authenticated key, so the scope is indirect: a key belongs to exactly one organization |
| [prisma-session.store.ts](../backend/src/auth/prisma-session.store.ts) | By `Session.id` (the token hash) or `userId`; the table has no `organizationId` |

**Why `updateMany` rather than `update`?** Prisma's `update` requires a unique key and cannot add `organizationId` as an extra condition without a composite unique. `updateMany`/`deleteMany` with `{ id, organizationId }` return a `count`, and another organization's resource is simply "not found" (404), without revealing that it exists.

### 5.4 Layer 3: database constraints – composite foreign keys

`User` defines `@@unique([id, organizationId])`. Every table that references a user **and** an organization uses a composite FK `(userId, organizationId) → User(id, organizationId)`:

| Table | Composite FK |
|---|---|
| `JiraOAuthAttempt` | `(userId, organizationId)` |
| `JiraConnection` | `(connectedByUserId, organizationId)` |
| `Finding` | `(createdByUserId, organizationId)` |
| `ApiKey` | `(createdByUserId, organizationId)` |

The database itself therefore prevents a row that "belongs" to organization A from being created by a user of organization B, even if there is a bug in the code. Tested directly:
- *"rejects an attempt whose user is not in the attempt's organization"* and *"rejects a connecting user from another organization"* ([jira-schema.e2e-spec.ts](../backend/test/jira-schema.e2e-spec.ts)): these verify that the error is **`P2003`** (FK violation).
- *"the database refuses a finding whose creator is in another organization"* ([findings.e2e-spec.ts](../backend/test/findings.e2e-spec.ts)) and *"the database refuses a key whose creator is in another organization"* ([api-keys.e2e-spec.ts](../backend/test/api-keys.e2e-spec.ts)): these run through the application's own `PrismaService`, but only check `rejects.toThrow()`, not the `P2003` code. They prove that the INSERT fails, not necessarily that it fails because of the FK.

#### Are the FKs really enforced at runtime? (investigated in depth)

**The actual driver chain:** `PrismaService` ([prisma.service.ts](../backend/src/database/prisma.service.ts)) creates only `new PrismaLibSql({ url })`, with no other options. The adapter (`@prisma/adapter-libsql` 7.10.1) calls `createClient` from `@libsql/client` 0.17.4, which opens a file through the native `libsql` 0.5.29 package.

**What turns FKs on:** not the application code, not the adapter and not `@libsql/client`. The latter mentions `PRAGMA foreign_keys` only inside `migrate()`, which turns FKs off and on temporarily, and the application does not use it. Enforcement comes from the `libsql` binary being compiled with `SQLITE_DEFAULT_FOREIGN_KEYS`. I verified this directly against the installed binary (a one-off script, not part of the repository):
- `PRAGMA compile_options` includes `DEFAULT_FOREIGN_KEYS`;
- three new connections each opened with `foreign_keys = 1`;
- an INSERT with a non-matching composite FK was rejected with `SQLITE_CONSTRAINT_FOREIGNKEY`.

Because this is a compile-time default, it applies to **every** connection the binary opens, including a new connection that `@libsql/client` opens lazily after `transaction()`.

**What the tests prove:**
- [database.e2e-spec.ts](../backend/test/database.e2e-spec.ts) creates its own `PrismaClient` with the **same** adapter (`PrismaLibSql`) and the same kind of URL – not `PrismaService` – and checks `PRAGMA foreign_keys = 1`, an INSERT with a non-existent `organizationId` (`P2003`), and a delete blocked by `Restrict` (`P2003`). All of these are simple FKs.
- Composite FKs: tested with `P2003` in jira-schema (which also creates its own `PrismaClient`), and through `PrismaService` itself (without checking the error code) in findings and api-keys.

**What the tests do not prove:**
- There is no check at application startup that FKs are active. If the binary is replaced (a different `libsql` version, a different adapter such as `better-sqlite3`, or plain SQLite, whose default is `foreign_keys = 0`), enforcement would disappear **silently**, and no part of the code would fail until the e2e tests run.
- The tests run against a fresh temporary database. They do not check the existing `backend/prisma/dev.db`. Since `foreign_keys` is a per-connection setting and is not stored in the file, this should make no difference, but it is not tested.
- **Recommendation:** check `PRAGMA foreign_keys` in `PrismaService.onModuleInit` (fail startup if it is 0), or run an explicit `PRAGMA foreign_keys = ON` after connecting.

### 5.5 Layer 4: cryptographic binding and Atlassian

- **AES-GCM AAD:** Jira tokens are encrypted with AAD = `jira-connection:<organizationId>` ([jira-token.codec.ts](../backend/src/jira/jira-token.codec.ts)). Even if `tokensEnc` is copied to another organization's row, decryption fails (`TokenDecryptionError`) and the connection is marked `NEEDS_RECONNECT`. Tested: *"rejects a payload bound to another context"* in [token-cipher.spec.ts](../backend/src/common/crypto/token-cipher.spec.ts).
- **One Atlassian account per organization:** `JiraConnection.atlassianAccountId` is `@unique`. An attempt to connect the same account to another organization returns `account-in-use` ([jira-oauth.e2e-spec.ts](../backend/test/jira-oauth.e2e-spec.ts)). **Why:** the design assumption is that Atlassian keeps a single grant per app per account, and refresh tokens rotate. Two organizations on the same grant could affect each other's tokens. **Not verified** against Atlassian. **Note:** the check happens in `saveConnected`, **after** `exchangeCode`. In other words, Atlassian has already issued new tokens on the shared grant before the rejection, and they are discarded. The effect on the first organization's tokens is not documented by Atlassian, and it may need to reconnect.
- **Jira URLs never come from the client:** the chosen `cloudId` must be in the grant's `sites` (`unknown_jira_site` 400). The URL base is fixed: `https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/`, with path segment checks in [jira-api.client.ts](../backend/src/jira/jira-api.client.ts) (tested against `../../oauth/token`, `%2E%2E` and more).

### 5.6 Layer 5: the Jira context is derived from the organization

Every call to Jira starts with `JiraConnectionService.requireUsable(organizationId)`, which loads the `JiraConnection` by `organizationId`. The `cloudId`, token, project and `issueTypeId` are all derived from it. There is no way to pass a project or site in a request to create a finding. Tested:
- *"each organization's finding goes to its own site, project and token"*;
- *"an organization without Jira can't use another organization's connection"*.

### 5.7 Enforcement diagram

```mermaid
flowchart TD
    REQ["Incoming request"] --> CSRF["CrossOriginProtection (state-changing methods)"]
    CSRF --> GUARD{"Global auth guard"}
    GUARD -- "cookie sid" --> SESS["PrismaSessionStore.getSession: Session JOIN User JOIN Organization"]
    GUARD -- "Bearer ihub_ (only routes with API_KEY_ROUTE)" --> KEY["ApiKeyAuth.findKey: not revoked and creator.organizationId equals key.organizationId"]
    SESS --> USER["request.user: AuthUser with organizationId"]
    KEY --> USER
    USER --> CTRL["Controller: reads user.organizationId, never from body or query"]
    CTRL --> ZOD["Zod strictObject: unknown fields rejected"]
    ZOD --> SVC["Service: passes organizationId explicitly"]
    SVC --> REPO["Repository: where includes organizationId, updateMany/deleteMany with count check"]
    SVC --> JIRA["JiraConnectionService.requireUsable(organizationId)"]
    JIRA --> DEC["Token decrypt with AAD jira-connection:organizationId"]
    REPO --> DB[("SQLite: composite FK (userId, organizationId) to User(id, organizationId), unique atlassianAccountId")]
    DEC --> ATL["api.atlassian.com/ex/jira/cloudId from the stored grant"]
```

### 5.8 Existing isolation tests

| File | Isolation tests |
|---|---|
| [auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts) | *keeps concurrent users of two organizations apart* |
| [jira-oauth.e2e-spec.ts](../backend/test/jira-oauth.e2e-spec.ts) | A state from another session or user is rejected; *another organization can't see, change or delete it*; *account-in-use* |
| [jira-projects.e2e-spec.ts](../backend/test/jira-projects.e2e-spec.ts) | *another organization can't list or change Acme's projects*; each organization has its own site, token and selection |
| [findings.e2e-spec.ts](../backend/test/findings.e2e-spec.ts) | Site, project and token routing per organization; composite FK |
| [findings-recent.e2e-spec.ts](../backend/test/findings-recent.e2e-spec.ts) | *two organizations on the same site and project see only their own*; an organization in the query is ignored |
| [api-keys.e2e-spec.ts](../backend/test/api-keys.e2e-spec.ts) | Each organization's key creates issues in its own project; no cross-organization revoke; the same `Idempotency-Key` in two organizations is independent; composite FK |
| [jira-token.e2e-spec.ts](../backend/test/jira-token.e2e-spec.ts) | *is scoped to the organization* |
| [database.e2e-spec.ts](../backend/test/database.e2e-spec.ts) | *finds a user by (id, organizationId) only within its own tenant* |

### 5.9 What is **not** covered

- **No Row-Level Security** (SQLite has no RLS). Filtering by organization depends on every new query including `organizationId`. There is no layer (a Prisma extension or middleware) that adds it automatically. **Recommendation:** a Prisma client extension that requires `organizationId` on tenant-scoped models, or a move to PostgreSQL with RLS.
- **`IdempotencyKey` and `Session` have no `organizationId`.** Their isolation is indirect (through `apiKeyId` and `userId`), which is sound as long as the FK and all access go through those entities.
- **No roles within an organization.** Any user can disconnect Jira or revoke other users' keys.
- **Throttling is not per tenant:** 30 requests per minute per key, with no cap for the organization as a whole.

---

## 6. Jira integration

### 6.1 Components

| Component | File | Role |
|---|---|---|
| `jiraOAuthConfig` | [jira-oauth.config.ts](../backend/src/jira/jira-oauth.config.ts) | `JIRA_CALLBACK_PATH` = `/api/jira/oauth/callback`; `JIRA_SCOPES` = `read:jira-work`, `write:jira-work`, `read:jira-user`, `offline_access`; `callbackUrl` = the origin of `APP_URL` plus the path. Returns `null` when Jira is not configured |
| `JiraController` | [jira.controller.ts](../backend/src/jira/jira.controller.ts) | All routes; `organizationId` always comes from `user` |
| `JiraOAuthService` | [jira-oauth.service.ts](../backend/src/jira/jira-oauth.service.ts) | `start`, `callback` |
| `AtlassianOAuthClient` | [atlassian-oauth.client.ts](../backend/src/jira/atlassian-oauth.client.ts) | `authorizeUrl`, `exchangeCode`, `refresh`, `jiraSites`, `accountId`; fixed hosts, a 10-second timeout, `redirect: 'error'` |
| `JiraTokenCodec` + `TokenCipher` | [jira-token.codec.ts](../backend/src/jira/jira-token.codec.ts), [token-cipher.ts](../backend/src/common/crypto/token-cipher.ts) | AES-256-GCM, format `v1.<iv>.<ct>.<tag>`, per-organization AAD |
| `JiraConnectionRepository` | [jira-connection.repository.ts](../backend/src/jira/jira-connection.repository.ts) | All writes to `JiraConnection`, all of them conditional |
| `JiraConnectionService` | [jira-connection.service.ts](../backend/src/jira/jira-connection.service.ts) | `view`, `requireUsable`, `selectedProject`, `selectSite`, `disconnect` |
| `JiraTokenService` | [jira-token.service.ts](../backend/src/jira/jira-token.service.ts) | A valid access token, refresh with rotation, `withAccessToken` |
| `JiraApiClient` | [jira-api.client.ts](../backend/src/jira/jira-api.client.ts) | Jira REST v3: `searchProjects`, `getProject`, `creatableIssueTypes`, `issueTypeFields`, `createIssue` |
| `JiraProjectsService` | [jira-projects.service.ts](../backend/src/jira/jira-projects.service.ts) | Project search and selection, `pickIssueType` |
| `JiraIssuesService` | [jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts) | Issue creation ([Section 7](#7-findings-management)) |
| Errors | [jira.errors.ts](../backend/src/jira/jira.errors.ts) | Fixed `errorCode`s and messages; never a Jira response body |

### 6.2 Endpoints

All routes return `Cache-Control: no-store` (except `DELETE`). All of them require a session, except the callback (`@Authenticate({ optional: true })`, which checks the session itself).

| Method | Path | Input | Response | Main errors |
|---|---|---|---|---|
| GET | `/api/jira/connection` | – | `JiraConnection` view (see 6.3) | – |
| POST | `/api/jira/oauth/start` | – | 200 `{ authorizeUrl }` | 401 without a session; 503 `jira_not_configured`. Does not check whether a connection already exists (reconnecting uses the same route) |
| GET | `/api/jira/oauth/callback` | `code`, `state` or `error` (query) | Always a 302 to `<frontend>/settings/jira?result=<result>` | – (never throws) |
| PUT | `/api/jira/connection/site` | `{ cloudId }` (trim, 1–128) | view | 503 `jira_not_configured`; 404 `jira_not_connected` (404 here, not 409); 409 `jira_reconnect_required`; 400 `unknown_jira_site` |
| GET | `/api/jira/projects?query=` | `query` up to 100 characters | `{ projects: [{id,key,name}], hasMore }` | 409 `jira_*`, 403 `jira_forbidden`, 503 `jira_unavailable`, 502 `jira_request_failed` |
| PUT | `/api/jira/connection/project` | `{ projectKey }` | view | 400 `jira_project_not_found` / `jira_project_not_creatable`; 409 `jira_connection_changed` and the `requireUsable` errors; 403 `jira_forbidden`; 503 `jira_unavailable`; 502 `jira_request_failed` |
| DELETE | `/api/jira/connection` | – | 204 (also when there is no connection) | – |

### 6.3 Connection states (`view`)

`JiraConnectionService.view` returns one of the following (the shape is in [jira.models.ts](../frontend/src/app/core/jira/jira.models.ts)). The response **never** includes tokens, `atlassianAccountId` or an email:

| `status` | When |
|---|---|
| `NOT_CONFIGURED` | No `JIRA_*` variables on the server |
| `NOT_CONNECTED` | The organization has no `JiraConnection` |
| `SITE_REQUIRED` | Connected, but no `cloudId` chosen yet (the grant has several sites) |
| `ACTIVE` | Connected and a site is chosen (the project may still be `null`) |
| `NEEDS_RECONNECT` | A refresh failed permanently, the tokens cannot be decrypted, or a 401 was returned even for a freshly refreshed token. Takes precedence over `ACTIVE`/`SITE_REQUIRED`: the `site` and `project` are still shown |

`requireUsable(organizationId)` maps the states to errors: `jira_not_configured` 503, `jira_not_connected` 409, `jira_reconnect_required` 409, `jira_site_required` 409.

### 6.4 OAuth: start and callback

**`start`:**
1. Deletes the previous attempts of **the same session** and all expired attempts, so there is one pending attempt per session.
2. Creates `state` = 32 random bytes in base64url, and stores **only** the `stateHash` (SHA-256 in base64url) with `organizationId`, `userId`, `sessionId` and `expiresAt` = now plus 10 minutes (`OAUTH_ATTEMPT_TTL_MS`).
3. Returns an `authorizeUrl` to `https://auth.atlassian.com/authorize`, with `audience`, `client_id`, `scope`, `redirect_uri`, `state`, `response_type=code` and `prompt=consent`.

**`callback`** – never throws; every outcome becomes a redirect with a `result`:
1. **Requires a session.** Without a session – `session-expired`, and nothing is sent to Atlassian. (If Jira is not configured – `error`.)
2. The query is validated with Zod (`z.object` with `state` up to 512 characters, `code` up to 4096, `error` up to 256). An invalid query, or one without `state`, returns `error` **before** the attempt is consumed.
3. **The attempt is consumed atomically:** a `deleteMany` by `stateHash`, `sessionId`, `userId`, `organizationId` and `expiresAt > now`, which must return `count === 1`. The state is therefore single-use (a replay is rejected), bound to the browser, user and organization, and valid for 10 minutes. Otherwise – `expired`.
4. An `error` from Atlassian: `access_denied` returns `denied`, and any other value returns `error`. The attempt has already been consumed. A missing `code` also returns `error`.
5. `exchangeCode`, then a check that all scopes were granted (`missing-scope`), then `jiraSites` (only sites with read and write scopes, https, origin only; if there are none – `no-site`), and then the `accountId` from `/myself` of the first site.
6. `saveConnected` – **two statements**: a `findUnique` for the current `cloudId`, followed by an `upsert` by `organizationId`. If the grant has a single site, it is chosen (even if it differs from the previous one); otherwise the previous site is kept if it is still in the grant, and otherwise `null`. The project is kept only if the `cloudId` did not change. The refresh state is reset, `status` returns to `ACTIVE`, and the tokens are encrypted with the organization's AAD. P2002: the application checks who owns the `atlassianAccountId`; if it is another organization – `account-in-use`, and otherwise the error propagates and returns `error`.
7. The result: `connected` if there is a `cloudId`, otherwise `choose-site`. Any unexpected exception (database, Atlassian) returns `error` and is logged only with its type and code (`errorSummary`).

**No transaction is held open during the calls to Atlassian:** the attempt is consumed before the calls, and the upsert happens after them.

**Partial failures (not handled by a transaction):**
- The attempt is consumed, and then `exchangeCode`, `jiraSites`, `accountId` or the upsert fails: the `code` is lost (it is single-use anyway), and the user gets `error` and starts over. If the exchange succeeded and the failure came after it, Atlassian has already issued tokens that were not stored. **Not verified:** how this affects the stored refresh token of an existing connection of the same account.
- `missing-scope`, `no-site` and `account-in-use` are detected **after** the exchange; the grant remains at Atlassian.
- A race between the `findUnique` and the `upsert` (for example a concurrent `selectSite`) may leave the site and project inconsistent with what the user chose. Consequence: choosing again. Not tested.

**Why does the callback work despite CSRF protection?** It is a top-level `GET` request from Atlassian. `CrossOriginProtection` always allows safe methods, and a `SameSite=Lax` cookie is sent on top-level navigation. Tested: *"accepts the cross-site redirect from Atlassian (a top-level GET)"*.

```mermaid
sequenceDiagram
    autonumber
    participant U as User (browser)
    participant FE as JiraSettings (Angular)
    participant API as JiraController
    participant O as JiraOAuthService
    participant DB as SQLite
    participant A as auth.atlassian.com
    participant J as api.atlassian.com

    U->>FE: Connect Jira
    FE->>API: POST /api/jira/oauth/start (session cookie)
    API->>O: start(user, sessionId)
    O->>DB: delete this session's and expired attempts
    O->>DB: INSERT JiraOAuthAttempt(stateHash, org, user, session, expiresAt +10m)
    O-->>FE: 200 {authorizeUrl}
    FE->>FE: check prefix https://auth.atlassian.com/
    FE->>A: browser navigates to the consent screen (state)
    A-->>U: consent
    A->>API: 302 to GET /api/jira/oauth/callback?code&state (SameSite=Lax cookie sent)
    API->>O: callback(query, session)
    O->>DB: deleteMany attempt where stateHash, sessionId, userId, organizationId, not expired
    alt count is not 1
        O-->>API: expired
    else attempt consumed
        O->>A: POST /oauth/token (code exchange, client secret in body)
        A-->>O: access_token, refresh_token, scope
        O->>J: GET accessible-resources (sites)
        O->>J: GET /ex/jira/cloudId/rest/api/3/myself (accountId)
        O->>DB: upsert JiraConnection(tokensEnc AES-GCM, sites, accountId)
        O-->>API: connected or choose-site
    end
    API-->>U: 302 frontend/settings/jira?result=...
    U->>FE: page shows RESULT_NOTICES[result], strips the query
```

### 6.5 Site selection

`PUT /api/jira/connection/site` takes `{ cloudId }`. The server accepts only a `cloudId` that is in the stored grant's `sites`, otherwise 400 `unknown_jira_site`. `selectSite` in the repository is a conditional `updateMany`. Choosing a **different** site clears the project; choosing the same site keeps it (tested in [jira-projects.e2e-spec.ts](../backend/test/jira-projects.e2e-spec.ts)).

**Consistency boundary:** the check that the `cloudId` is in `sites` is done in the service, on a row that was read earlier. The `updateMany` does not re-check `sites` or `tokensEnc`. A reconnect that replaces the grant between the read and the write could store a site that is no longer in the new grant. The race window is small, and the consequence is Jira errors and choosing again. Not tested.

### 6.6 Project selection

- **Search:** `GET /api/jira/projects?query=` calls `project/search?action=create&orderBy=name&maxResults=50`, that is, only projects in which the connected account can create issues. `hasMore = isLast === false`.
- **Selection:** `projectKeySchema` trims, enforces a length of 1–100, letters, digits and `_`, and converts to uppercase. Then `getProject(key)` → `creatableIssueTypes(projectId)` → `pickIssueType`: prefers "Task" (case-insensitive), and otherwise the first type that is not a subtask. If there is none – 400 `jira_project_not_creatable`.
- **Conditional write:** `selectProject` updates only if the connection still has the same `cloudId` and is `ACTIVE`. If the site changed during validation, `count === 0` returns 409 `jira_connection_changed` (tested: *"a site change while validating"*).
- **Error mapping:** forbidden → 403 `jira_forbidden`; not found → 400 `jira_project_not_found` (in search: 409 `jira_site_unavailable`); rate limited or unknown → 503 `jira_unavailable`; anything else → 502 `jira_request_failed`.
- **Not checked at selection time:** the create screen fields. They are checked on every issue creation ([Section 7](#7-findings-management)).

```mermaid
sequenceDiagram
    autonumber
    participant FE as JiraSettings
    participant API as JiraController
    participant P as JiraProjectsService
    participant CS as JiraConnectionService
    participant T as JiraTokenService
    participant J as Jira REST v3
    participant DB as SQLite

    FE->>API: GET /api/jira/projects?query=
    API->>P: search(orgId, query)
    P->>CS: requireUsable(orgId)
    P->>T: withAccessToken(orgId, retryOnUnauthorized)
    T->>J: GET project/search?action=create&maxResults=50
    J-->>FE: {projects, hasMore}
    Note over FE: shows 10 at a time, filters locally, Search all of Jira only when hasMore
    FE->>API: PUT /api/jira/connection/project {projectKey}
    API->>P: select(orgId, projectKey)
    P->>J: GET project/KEY
    P->>J: GET issue/createmeta/projectId/issuetypes
    P->>P: pickIssueType (Task, else first non-subtask)
    P->>DB: updateMany where org, same cloudId, status ACTIVE
    alt count is 0
        P-->>FE: 409 jira_connection_changed
    else stored
        API-->>FE: 200 view with project
    end
```

### 6.7 Token management and refresh

**The problem:** Atlassian rotates refresh tokens. Reusing an old refresh token (outside the leeway) may revoke the entire grant. On the other hand, if a refresh response is lost (timeout), the token may already have been replaced.

**The implementation in [jira-token.service.ts](../backend/src/jira/jira-token.service.ts):**

| State | Behavior |
|---|---|
| The access token has more than 60 seconds left | Use it |
| Less than 60 seconds | Refresh |
| A refresh is pending (`refreshStartedAt`) and the token has more than 10 seconds left | Keep using the token |
| Before the refresh | `claimRefresh`: a conditional `updateMany` that matches an unchanged id, org, `tokensEnc` and `refreshAttempts` and `status = ACTIVE`, and records `refreshStartedAt` (only if not already recorded) and `refreshAttempts + 1` **before** sending. If the claim fails (another process won, a reconnect or a disconnect) – 503 without contacting Atlassian |
| A refresh is pending, less than 30 seconds since the first attempt | 503 without contacting Atlassian |
| A refresh is pending, 5 minutes or more, or already 2 attempts (`MAX_REFRESH_ATTEMPTS`) | `NEEDS_RECONNECT` without contacting Atlassian |
| Success | `saveRefreshed` (again conditional on the old `tokensEnc`); if the connection was reconnected or disconnected in the meantime, the result is discarded |
| `unknown_outcome` (timeout, network, 408, 5xx) | 503, the tokens are kept. **One** retry is possible only in a later request, between 30 seconds and 5 minutes after the first attempt. After that, or after a second failure – `NEEDS_RECONNECT` |
| `rejected` (an explicit OAuth error such as `invalid_client`, or 429) | `releaseRefresh`: the attempt is not counted, the connection stays `ACTIVE`, and the response is 503 |
| `invalid_grant` or `invalid_response` (for example a response without a `refresh_token`) | `markNeedsReconnect` and 409 `jira_reconnect_required` |
| Tokens that cannot be decrypted (the key was changed) | `NEEDS_RECONNECT` |

**Concurrency:**
- Within a process: an `inFlight` map, so ten concurrent requests send a single refresh (tested).
- Across processes: the conditional claim in the database; only one process wins (tested: *"concurrent requests in two processes"*).

**`withAccessToken`:** on a 401 from Jira it performs `expireAccessToken` (only if the stored token is still the same token). With `retryOnUnauthorized` it refreshes and retries once. A second 401 leads to `NEEDS_RECONNECT` and 409 `jira_reconnect_required`. **All** production callers (`JiraProjectsService`, and the read and the create in `JiraIssuesService`) pass `retryOnUnauthorized: true`. The `false` branch (which returns 503) is tested only directly in [jira-projects.e2e-spec.ts](../backend/test/jira-projects.e2e-spec.ts), where the test is named *"without the read retry (as for creating issues)"* – a description that no longer matches the code, because issue creation does retry.

**Partial failure:** if the process crashes after Atlassian has rotated the token but before `saveRefreshed`, the stored refresh token is no longer valid. This case is handled by the retry window followed by `NEEDS_RECONNECT` (tested: *"a crash during the first attempt"*). If `saveRefreshed` returns `false` (a reconnect or disconnect in the meantime), the new tokens are discarded and the request gets a 503.

### 6.8 Disconnect

`DELETE /api/jira/connection` deletes the row (204 even if there is no connection). **Limitation:** the grant remains at Atlassian, because Atlassian does not document a revocation endpoint. The user has to remove the app under "Connected apps".

---

## 7. Findings management

### 7.1 Components and endpoints

| Component | File |
|---|---|
| `findingInputSchema` | [finding.schema.ts](../backend/src/findings/finding.schema.ts) |
| Mapping to Jira (summary, ADF, labels) | [finding-issue.ts](../backend/src/findings/finding-issue.ts) |
| `FindingsController` (UI) | [findings.controller.ts](../backend/src/findings/findings.controller.ts) |
| `ExternalFindingsController` | [external-findings.controller.ts](../backend/src/findings/external-findings.controller.ts) ([Section 9](#9-external-findings-api)) |
| `FindingsService` | [findings.service.ts](../backend/src/findings/findings.service.ts) |
| `FindingsRepository` | [findings.repository.ts](../backend/src/findings/findings.repository.ts) |
| `JiraIssuesService` | [jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts) |

| Method | Path | Auth | Input | Response |
|---|---|---|---|---|
| GET | `/api/findings` | session | – | 200 `{ findings: RecentFinding[] }` (up to 10) |
| POST | `/api/findings` | session | `{ title, description, severity? }` | 201 `{ finding }` |

**Validation (`findingInputSchema`, `strictObject`):**
- `title`: trim, 1–255, `SINGLE_LINE` (no control characters).
- `description`: trim, 1–10000, `TEXT` (only tab, CR and LF are allowed).
- `severity`: `low` | `medium` | `high` | `critical`, nullish.

**Mapping to Jira:**
- summary = title.
- labels = `identityhub`, plus `severity-<x>` when a severity is given. Jira's Priority field is not used.
- Description in ADF: a bold "Severity: …" paragraph, paragraphs split on blank lines, `hardBreak` for a single line break, and finally an italic "Reported via IdentityHub" footer.
- All content is text nodes, so the user's markup or HTML is displayed rather than interpreted (tested: *"keeps markup and HTML as plain text"*).

### 7.2 The creation flow and transaction boundaries

`FindingsService.create(actor, input)`:
1. `id = randomUUID()`, generated **before** the call to Jira.
2. `JiraIssuesService.create(organizationId, issue)`:
   - `requireUsable`; if any of `projectId`, `projectKey`, `projectName` or `issueTypeId` is missing – 409 `jira_project_required`.
   - `siteOrigin(siteUrl)` must be an https URL; otherwise 502 `jira_request_failed`, before any call.
   - **Metadata read** (`issueTypeFields`, up to 5 pages of 200 fields; a longer list is treated as `invalid_response`), with `retryOnUnauthorized`. Error mapping: 403 → `jira_forbidden`; 404 or another 4xx (`not_found`/`rejected`) → 409 `jira_issue_type_unavailable`; 429, timeout or 5xx → 503 `jira_unavailable` (this is a read, so the outcome is definite); anything else → 502 `jira_request_failed`.
   - Field check: summary, description and labels must be present and settable (`set`) (a field listed without an `operations` list is treated as settable). Otherwise 409 `jira_project_fields_unavailable` with `fields`. A required field without a default that is not in `FILLED_FIELDS` (`project`, `issuetype`, `summary`, `description`, `labels`, `reporter`) returns 409 `jira_project_requires_fields` with `fields`.
   - `createIssue` through `withAccessToken` with `retryOnUnauthorized`. **Why a retry is allowed only on 401:** Jira responds with 401 before processing anything, so it is definitely safe.
   - The URL is built as `<stored site>/browse/<KEY>` and is not taken from Jira's response.
3. `FindingsRepository.create`: a **single INSERT**, with no transaction.

**There is no atomicity between Jira and the database.** The order "Jira first, then the database" was chosen because a local finding without an issue would be misleading, and an SQLite transaction cannot be held open during a network call. What happens on each failure:

Error mapping for the POST itself (`creationError` in [jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts)):

| Case | Result | Issue in Jira? | `Finding` in the database? |
|---|---|---|---|
| Validation, precondition or metadata (above) | 400 / 409 / 403 / 502 / 503 | No | No |
| `HttpException` from token handling (refresh failed, reconnect required) | 503 `jira_unavailable` or 409 `jira_reconnect_required` | No (the POST was not sent, or was resent only after a 401) | No |
| 401 even after a refresh | 409 `jira_reconnect_required`, and the connection is marked `NEEDS_RECONNECT` | No | No |
| 403 | 403 `jira_forbidden` | No | No |
| 404, or a 400 that mentions the `issuetype` or `project` field | 409 `jira_issue_type_unavailable` | No | No |
| Another 4xx (`rejected`) | 502 `jira_issue_rejected` | No | No |
| 429 | 503 `jira_unavailable` | No (assuming Jira does not process a request it answers with 429 – **not verified**) | No |
| Timeout, network, 408, 5xx, or a 2xx with a malformed body (`unknown_outcome`/`invalid_response`) | 502 `jira_issue_outcome_unknown` + `checkUrl` | **Maybe** | No |
| An unexpected exception that is not a `JiraApiError` (a bug) | 502 `jira_issue_outcome_unknown` | **Maybe** | No |
| The INSERT fails after Jira succeeded | 500 `finding_not_saved` + `jiraIssue: { key, url }`; logged | **Yes** | No |

`checkUrl` is a JQL link that searches the site's issues: `project = "<projectId>" AND labels = identityhub ORDER BY created DESC`.

**There is no automatic retry**, neither of `createIssue` (except after a 401) nor of the INSERT, and a created issue is never deleted.

**Notes:**
- `Finding.createdAt` gets `@default(now())` on INSERT, that is, the time IdentityHub stored the finding, after Jira confirmed it.
- `@@unique([jiraCloudId, jiraIssueId])` is globally unique (not per organization). Violating it (unlikely) would lead to `finding_not_saved`.
- The `id` is generated before the call to Jira, but it is **not** sent to Jira (neither as a label nor as a property). There is therefore no automatic way to link an "orphaned" issue to a finding.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Home (Angular)
    participant C as FindingsController
    participant S as FindingsService
    participant I as JiraIssuesService
    participant CS as JiraConnectionService
    participant T as JiraTokenService
    participant J as Jira REST v3
    participant R as FindingsRepository
    participant DB as SQLite

    FE->>C: POST /api/findings {title, description, severity}
    C->>C: CSRF check, session, findingInputSchema
    C->>S: create(user, input)
    S->>S: id = randomUUID()
    S->>I: create(orgId, findingIssue(input))
    I->>CS: requireUsable(orgId) and selectedProject
    I->>T: withAccessToken(retryOnUnauthorized)
    T->>J: GET createmeta issuetypes/issueTypeId fields (paged)
    I->>I: check summary, description, labels and required fields
    T->>J: POST issue {project, issuetype, summary, ADF, labels}
    alt 401
        T->>T: expire token, refresh, send once more
    end
    alt timeout or 5xx or bad 2xx
        I-->>FE: 502 jira_issue_outcome_unknown + checkUrl
    else definite error
        I-->>FE: 4xx/502/503 with errorCode (nothing created)
    else created
        J-->>I: {id, key}
        I-->>S: issue (url = site/browse/KEY)
        S->>R: create(Finding) single INSERT, no transaction
        R->>DB: INSERT Finding
        alt insert fails
            S-->>FE: 500 finding_not_saved + jiraIssue
        else saved
            C-->>FE: 201 {finding}
        end
    end
```

### 7.3 Recent tickets

- `listRecent(organizationId)` returns `[]` if no project is selected. Otherwise: `findRecent(org, cloudId, projectId)`, sorted by `createdAt desc` and then `id`, `take 10` (`RECENT_LIMIT`).
- **It does not call Jira** (tested: *"never calls Jira"*), so there is no status column. An issue deleted in Jira is still shown.
- Only findings of the **current** project are shown. Findings of previous projects remain in the database but are not shown. The same project id on another site is treated as a different project.
- The `(organizationId, createdAt)` index serves the query only partially: the query also filters by `jiraCloudId` and `jiraProjectId`, and no index includes them. At take-home scale this is negligible.

### 7.4 The UI

See [Section 11](#11-frontend-architecture) and [flow 12.5](#125-creating-a-finding-in-the-ui). `classifyFailure` in [finding-outcome.ts](../frontend/src/app/features/home/finding-outcome.ts) classifies only the server's own error codes as "definite". Anything else – status 0, or a 5xx without an `errorCode` (for example from a proxy) – is treated as an **unknown outcome**. This is a deliberately conservative assumption.

---

## 8. API keys

### 8.1 Format and storage

- The format: `ihub_<id>_<secret>`. `id` = `randomBytes(8)` in hex (16 characters, `ApiKey.id` in the database, public). `secret` = a random 43-character token (32 bytes in base64url).
- The database stores `hash` = SHA-256 (base64url) of the **entire key**. The full key is returned only once, in the `POST` response.
- The preview in lists is `ihub_<id>_…`.
- **Why SHA-256 rather than scrypt?** The key has 256 bits of entropy, so brute force is irrelevant and a fast hash is sufficient. Running scrypt on every API request would be expensive for no benefit.

### 8.2 Endpoints (management – session only)

| Method | Path | Input | Response | Errors |
|---|---|---|---|---|
| GET | `/api/api-keys` | – | `{ apiKeys: ApiKey[] }` (`createdAt desc`, then `id desc`); all of the organization's keys, including revoked ones, with no server-side paging | 401 |
| POST | `/api/api-keys` | `{ name }` (trim, 1–100, a single line) | 201 `{ apiKey, key }` | 400, 401, 403 (CSRF) |
| DELETE | `/api/api-keys/:id` | `id` = 16 hex | 204 | 404 `api_key_not_found` (also for a malformed id, an already revoked key, or another organization's key) |

An `ApiKey` in the list contains: `{ id, name, preview, createdAt, createdBy: { displayName }, revokedAt }`. No `hash` and no `key`.

**Why management only through a session?** So that a leaked key cannot create more keys or revoke other keys.

### 8.3 Authenticating with a key

- [api-key.auth.ts](../backend/src/api-keys/api-key.auth.ts): `ApiKeyAuth extends ApiKeyProvider`, with prefix `ihub` and realm `identityhub-api`, and is registered **after** the session provider. It authenticates **only** on routes that carry the `API_KEY_ROUTE` metadata.
- [api-key-route.ts](../backend/src/api-keys/api-key-route.ts): `ApiKeyOnly()` = `SetMetadata` + `Authenticate({ providers: [ApiKeyAuth] })`. These routes **refuse the session cookie** (tested: *"the external endpoint refuses a session cookie"*), and keys do not work on any other route (*"ignores keys entirely on unmarked routes"*).
- `ApiKeyProvider.authenticate` (in the library): parses `Authorization: Bearer`, `findKey(id)`, `safeEqual(sha256(token), record.hash ?? NO_KEY)`. An unknown or revoked id does the same hashing and comparison work. **Not measured:** timing differences of the database query itself (existing row versus missing row). The id is a public part of the key anyway.
- 401 responses:
  - A malformed header, a key in an invalid format, or an invalid/revoked key: `WWW-Authenticate: Bearer realm="identityhub-api", error="invalid_token", error_description="..."` (for example `invalid api key`).
  - No header, or a token that does not start with `ihub_`: the request is treated as "no credentials" and the response is 401 with `Bearer realm="identityhub-api"`.
  - The application does not set an `expiresAt` for keys, although the library supports it.
- `findKey` returns `null` if `revokedAt` is set, or if `createdBy.organizationId !== key.organizationId`. The user and organization are reloaded on every request, so a revocation takes effect immediately.
- The actor is the **key's creator**; this determines the finding's `createdByUserId` and `organizationId`.

### 8.4 Rate limit

[api-key-throttle.ts](../backend/src/api-keys/api-key-throttle.ts): 30 requests per minute per key. The throttler is named `default` so that the standard `Retry-After` header is sent. The tracker is `key:<id>` (never the secret), with `ip:` as a fallback. Invalid keys are rejected before counting, because the authentication guard runs before the `ThrottlerGuard`.

### 8.5 Sequence: creation and use

```mermaid
sequenceDiagram
    autonumber
    participant FE as ApiKeys page
    participant C as ApiKeysController
    participant S as ApiKeysService
    participant DB as SQLite
    participant X as External client
    participant G as Auth guard (ApiKeyAuth)

    FE->>C: POST /api/api-keys {name} (session, same-origin)
    C->>S: create(user, name)
    S->>S: generate(): id = 8 random bytes hex, key = ihub_id_secret, hash = sha256(key)
    S->>DB: INSERT ApiKey(id, org, createdBy, name, hash)
    C-->>FE: 201 {apiKey (preview only), key (shown once)}
    FE->>FE: secret kept only in component memory until "I've saved this key"

    X->>G: POST /api/v1/findings, Authorization: Bearer ihub_id_secret
    G->>DB: findKey(id): ApiKey with createdBy user and organization
    G->>G: safeEqual(sha256(token), hash), not revoked, creator org equals key org
    alt invalid
        G-->>X: 401 WWW-Authenticate Bearer error=invalid_token
    else valid
        G->>G: request.user = creator (AuthUser), session method api-key
    end

    FE->>C: DELETE /api/api-keys/id
    C->>S: revoke(orgId, id)
    S->>DB: updateMany where id, organizationId, revokedAt null set revokedAt
    alt count 0
        C-->>FE: 404 api_key_not_found
    else
        C-->>FE: 204
    end
```

---

## 9. External Findings API

### 9.1 The contract

```
POST /api/v1/findings
Authorization: Bearer ihub_<id>_<secret>
Content-Type: application/json
Idempotency-Key: <optional: ^[A-Za-z0-9._:-]{1,255}$>
```

- Body: identical to the UI (`findingInputSchema`). Any extra field, including `organizationId`, is rejected with 400.
- The organization, project, site and actor are derived **solely** from the key.
- The request calls the same `FindingsService.create` that the UI uses, so all the errors in [Section 7](#7-findings-management) apply here as well.
- Processing order: CSRF hook (a request without browser headers passes) → the global authentication guard (`ApiKeyAuth` only, 401) → the controller-level `ThrottlerGuard` (429) → Zod on the body (400) → the `Idempotency-Key` check inside the handler (400 `invalid_idempotency_key`) → claim → create. An invalid body is therefore rejected before the header is checked, and neither is recorded for idempotency.
- The response includes `Cache-Control: no-store`.

### 9.2 Example

```bash
curl -i -X POST http://localhost:3000/api/v1/findings \
  -H "Authorization: Bearer $IDENTITYHUB_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: scan-2026-12-03-svc-deploy-prod" \
  -d '{"title":"Stale Service Account: svc-deploy-prod","description":"No sign-in for 180 days.","severity":"high"}'
```

**201 Created** (illustrative values):

```json
{
  "finding": {
    "id": "6f1c2a4e-0000-4000-8000-000000000000",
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

**Replay** (same key and same body within 24 hours): the same status and the same body, plus `Idempotent-Replayed: true`. Nothing is sent to Jira.

**Error example** (unknown outcome):

```json
{
  "statusCode": 502,
  "message": "Jira did not confirm whether the issue was created",
  "errorCode": "jira_issue_outcome_unknown",
  "checkUrl": "https://your-site.atlassian.net/issues/?jql=project+%3D+%2210010%22+AND+labels+%3D+identityhub+ORDER+BY+created+DESC"
}
```

> The `checkUrl` is built in `checkUrl(site, projectId)` in [jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts) with `URLSearchParams`, so spaces are encoded as `+`. The project id in the example is illustrative. The frontend builds an identical link as a fallback (`checkUrlFor` in [home.ts](../frontend/src/app/features/home/home.ts)).

### 9.3 Error table

Application errors have the format `{ statusCode, message, errorCode, ... }`. Validation errors from `StandardSchemaValidationPipe` are 400 in Nest's default format (`{ statusCode, message: [...], error: 'Bad Request' }`), **without** an `errorCode`.

| Status | `errorCode` | Meaning | Issue created? |
|---|---|---|---|
| 400 | (validation) | Invalid body | No |
| 400 | `invalid_idempotency_key` | Invalid header | No |
| 401 | – | Key missing, malformed, unknown or revoked | No |
| 403 | `jira_forbidden` | The Atlassian account lacks permission | No |
| 409 | `jira_not_connected`, `jira_site_required`, `jira_project_required`, `jira_reconnect_required`, `jira_issue_type_unavailable`, `jira_project_fields_unavailable`, `jira_project_requires_fields` | The organization's Jira setup needs attention | No |
| 409 | `idempotency_request_in_progress` | A request with the same key is still running | No (not yet) |
| 422 | `idempotency_key_reused` | The same `Idempotency-Key` with a different body | No |
| 429 | – | More than 30 requests per minute per key (`Retry-After`) | No |
| 500 | `finding_not_saved` (+ `jiraIssue`) | Created in Jira, not stored locally | **Yes** |
| 502 | `jira_request_failed` | Unexpected response in the metadata check | No |
| 502 | `jira_issue_rejected` | Jira rejected the issue | No |
| 502 | `jira_issue_outcome_unknown` (+ `checkUrl`) | May have been created | **Maybe** |
| 503 | `jira_not_configured`, `jira_unavailable` | Not configured, or Jira is overloaded or unavailable | No |

### 9.4 Idempotency – the implementation

[idempotency.service.ts](../backend/src/findings/idempotency.service.ts), the `IdempotencyKey` table, unique on `(apiKeyId, key)`:

- `requestHash` = SHA-256 (hex) of `JSON.stringify([title, description, severity ?? null])` after Zod's trim. Encoding the fields as an array prevents text from "shifting" between fields (tested). As a result, a change in the whitespace around the text is not treated as a different body.
- **claim** (up to 3 rounds, then 409): a `deleteMany` of the expired records **of the same `apiKeyId` only** (lazy cleanup; records of keys that are no longer used are never cleaned up, and are deleted by cascade only if the `ApiKey` itself is deleted – and revocation does not delete it), followed by an **INSERT**. The unique constraint is the lock: among concurrent requests, only one succeeds (tested: *"many parallel requests with one key: exactly one reaches Jira"*).
- **On P2002 (the record exists):**
  - a different hash → 422 `idempotency_key_reused`;
  - a stored response exists → replay;
  - in progress and less than two minutes old → 409 `idempotency_request_in_progress`;
  - in progress and **stale** (the process probably died) → the outcome `jira_issue_outcome_unknown` is stored and returned. Nothing is sent to Jira, because the first request may have reached it.
- **After running:**
  - success, `jira_issue_outcome_unknown` and `finding_not_saved` → `finish` (stored for replay);
  - any other `HttpException` (a definite failure) → `release` (deletion), so the key is free for a new attempt;
  - a non-HTTP error → the record stays "in progress" and becomes unknown after two minutes.
- A TTL of 24 hours; after that the key is free again.
- **Replaying an error:** a stored response (even a 502 or 500) is returned with the stored status and body and with `Idempotent-Replayed: true`, rather than being thrown as an exception.
- **Partial failures (there is no transaction between the steps):**
  - `finish` fails after a success: the client receives 201, but the record stays "in progress". After two minutes, a retry gets `jira_issue_outcome_unknown`, even though the issue and the `Finding` exist. Conservative (no duplicate) but misleading.
  - `release` fails after a definite failure: the record stays "in progress" and becomes unknown after two minutes, even though nothing was created. The client will need a new key.
  - Both failures are only logged.
  - The `IdempotencyKey` and the `Finding` are written separately, so the database cannot tell which finding a given request ended in, other than through the stored body.
- **Not exactly-once:** after an unknown outcome, the client must check Jira and send with a **new** key.
- **Why not `@nestjs/idempotency`?** **Not verified** from the code why the official package was not chosen. The required behavior (the unknown outcome as a stored result, stale → unknown, release only for a definite failure) is specific to this domain.

```mermaid
sequenceDiagram
    autonumber
    participant X as External client
    participant C as ExternalFindingsController
    participant ID as IdempotencyService
    participant S as FindingsService
    participant DB as SQLite
    participant J as Jira

    X->>C: POST /api/v1/findings + Idempotency-Key K
    C->>ID: claim(apiKeyId, K, requestHash)
    ID->>DB: delete expired rows, INSERT IdempotencyKey(apiKeyId, K)
    alt unique violation (P2002)
        ID->>DB: read existing row
        alt different requestHash
            ID-->>X: 422 idempotency_key_reused
        else response stored
            ID-->>X: stored status + body, Idempotent-Replayed: true
        else in progress, younger than 2 min
            ID-->>X: 409 idempotency_request_in_progress
        else in progress, stale
            ID->>DB: store jira_issue_outcome_unknown
            ID-->>X: 502 jira_issue_outcome_unknown (replayed)
        end
    else claimed
        C->>S: create(apiKey creator, input)
        S->>J: create issue (see section 7)
        alt success, outcome unknown or finding_not_saved
            ID->>DB: finish: store status and body
            C-->>X: the response
        else other HttpException (nothing created)
            ID->>DB: release: delete row
            C-->>X: the error
        end
    end
```

---

## 10. Database design

### 10.1 ER diagram

The composite FKs `(userId, organizationId) → User(id, organizationId)` cannot be fully expressed in Mermaid. They are shown here as two FKs, and listed in the table after the diagram.

```mermaid
erDiagram
    Organization ||--o{ User : "has"
    Organization ||--o| JiraConnection : "has at most one"
    Organization ||--o{ Finding : "owns"
    Organization ||--o{ ApiKey : "owns"
    User ||--o{ Session : "has"
    User ||--o{ JiraOAuthAttempt : "starts"
    Session ||--o{ JiraOAuthAttempt : "binds"
    User ||--o{ JiraConnection : "connected by"
    User ||--o{ Finding : "created by"
    User ||--o{ ApiKey : "created by"
    ApiKey ||--o{ IdempotencyKey : "scopes"

    Organization {
        string id PK "uuid"
        string name
        string slug UK
        datetime createdAt
        datetime updatedAt
    }
    User {
        string id PK "uuid, unique with organizationId"
        string organizationId FK "Restrict"
        string email UK "lowercase"
        string displayName
        string passwordHash "scrypt"
        datetime createdAt
        datetime updatedAt
    }
    Session {
        string id PK "sha256 of cookie token"
        string userId FK "Cascade"
        datetime createdAt
        datetime expiresAt
        datetime lastActiveAt
        string mfa "optional"
        json metadata "optional"
    }
    JiraOAuthAttempt {
        string id PK
        string stateHash UK
        string organizationId FK "composite with userId"
        string userId FK "Cascade"
        string sessionId FK "Cascade"
        datetime expiresAt
        datetime createdAt
    }
    JiraConnection {
        string id PK
        string organizationId FK "unique, Restrict"
        string connectedByUserId FK "composite, Restrict"
        string atlassianAccountId UK
        string tokensEnc "AES-256-GCM"
        datetime accessTokenExpiresAt
        datetime refreshStartedAt "optional"
        int refreshAttempts
        string scopes
        json sites
        string cloudId "optional"
        string siteName "optional"
        string siteUrl "optional"
        string projectId "optional"
        string projectKey "optional"
        string projectName "optional"
        string issueTypeId "optional"
        string status "ACTIVE or NEEDS_RECONNECT"
        datetime connectedAt
        datetime createdAt
        datetime updatedAt
    }
    Finding {
        string id PK "app-generated uuid"
        string organizationId FK "Restrict"
        string createdByUserId FK "composite, Restrict"
        string title
        string description
        string severity "optional enum"
        string jiraCloudId "unique with jiraIssueId"
        string jiraIssueId
        string jiraIssueKey
        string jiraIssueUrl
        string jiraProjectId
        string jiraProjectKey
        string jiraProjectName
        datetime createdAt
    }
    ApiKey {
        string id PK "16 hex, public"
        string organizationId FK "Restrict"
        string createdByUserId FK "composite, Restrict"
        string name
        string hash "sha256 base64url"
        datetime createdAt
        datetime revokedAt "optional"
    }
    IdempotencyKey {
        string id PK
        string apiKeyId FK "Cascade, unique with key"
        string key
        string requestHash
        int responseStatus "optional"
        json responseBody "optional"
        datetime createdAt
        datetime expiresAt
    }
```

### 10.2 Models, constraints and indexes

Source: [schema.prisma](../backend/prisma/schema.prisma).

| Model | Unique | Indexes | FKs and `onDelete` | Notes |
|---|---|---|---|---|
| `Organization` | `slug` | – | – | The tenant |
| `User` | `email`; `(id, organizationId)` | `organizationId` | `organizationId → Organization` Restrict | The composite unique is the target of all composite FKs |
| `Session` | `id` (hash) | `userId`, `expiresAt` | `userId → User` Cascade | No `organizationId` |
| `JiraOAuthAttempt` | `stateHash` | `sessionId`, `expiresAt`, `(userId, organizationId)` | `(userId, organizationId) → User` Cascade; `sessionId → Session` Cascade | Logout deletes the attempts |
| `JiraConnection` | `organizationId`; `atlassianAccountId` | `(connectedByUserId, organizationId)` | `organizationId` Restrict; `(connectedByUserId, organizationId)` Restrict | One connection per organization; one Atlassian account per organization |
| `Finding` | `(jiraCloudId, jiraIssueId)` | `(organizationId, createdAt)`, `(createdByUserId, organizationId)` | `organizationId` Restrict; `(createdByUserId, organizationId)` Restrict | A snapshot of the project details and the link at creation time |
| `ApiKey` | `id` | `(organizationId, createdAt)`, `(createdByUserId, organizationId)` | `organizationId` Restrict; `(createdByUserId, organizationId)` Restrict | Revocation is soft (`revokedAt`) |
| `IdempotencyKey` | `(apiKeyId, key)` | `(apiKeyId, expiresAt)` | `apiKeyId → ApiKey` Cascade | The unique constraint serves as the lock |

**Why `Restrict` in these places?** So that deleting an organization or a user does not silently delete findings, keys or a connection. Tested: *"refuses to delete an organization that still has users"* and *"blocks deleting the organization or the connecting user"*. **Consequence:** a user with API keys or findings cannot be deleted without manual handling; there is no workflow for removing users (**Limitation**).

**Why does `Finding` store a snapshot of the project?** So that recent tickets do not need to call Jira, and so that the list stays stable even if the organization's selection changes. The cost: if a Jira site is renamed, old links point to the old address.

### 10.3 Migrations

| Migration | Contents |
|---|---|
| `20261202204728_init` | `Organization`, `User` |
| `20261203072903_sessions` | `Session` |
| `20261203083515_jira_oauth` | `JiraOAuthAttempt`, `JiraConnection` |
| `20261203084051_jira_refresh_state` | Adds `refreshAttempts` (default 0) and `connectedAt` to `JiraConnection` (`refreshStartedAt` already existed). Redefines the table (SQLite), with `PRAGMA foreign_keys=OFF/ON` and `defer_foreign_keys` as generated by Prisma |
| `20261203093146_jira_project` | `projectId`, `projectKey`, `projectName` and `issueTypeId` on `JiraConnection` (the site fields – `cloudId`, `siteName`, `siteUrl` – exist since `jira_oauth`) |
| `20261203095252_finding` | `Finding` |
| `20261203103553_api_keys` | `ApiKey`, `IdempotencyKey` |

They are applied with `prisma migrate deploy` (`npm run db:migrate`), and in the tests to a temporary database for each e2e file ([test-database.ts](../backend/test/helpers/test-database.ts)).

### 10.4 Concurrency and transactions

**Fact:** the application code (`backend/src`) **does not call `$transaction` anywhere** (verified with grep). `$executeRaw` is not used either, and the only raw query is `SELECT 1` in the health check. **Not verified:** whether Prisma's query engine wraps a single operation (for example an `upsert`, or a `create` with a relation `select`) in an internal transaction. This does not change the analysis below, because each such operation is a single logical statement from the application's point of view.

`PrismaService` is a single client with a single libsql connection per process, so the statements of concurrent requests are executed one after another. **However**, another request can run between two `await`s of the same request, so a sequence of several statements is **not** atomic.

#### Patterns that replace transactions

| Pattern | Where | What it guarantees |
|---|---|---|
| Conditional `deleteMany` with `count === 1` | Consuming a `JiraOAuthAttempt` | Single-use state, atomic |
| `updateMany` conditional on `id`, `organizationId` and `tokensEnc` (optimistic) | `claimRefresh` (also `refreshAttempts` and `status`), `releaseRefresh`, `saveRefreshed`, `expireAccessToken`, `markNeedsReconnect` | A concurrent refresh or a reconnect in between does not overwrite a newer token |
| `updateMany` conditional on `cloudId` and `status` | `selectProject` | A site that was replaced during validation against Jira |
| `updateMany` conditional on `revokedAt: null` | `ApiKeysService.revoke` | A double revoke returns 404 |
| `updateMany` conditional on `responseStatus: null` | `IdempotencyService.finish` and the stale handling | Only one writer stores a response |
| Unique constraint with P2002 handling | `IdempotencyKey` (lock), `atlassianAccountId` (`account-in-use`) | Duplicate detection without check-then-insert |
| Unique constraint without P2002 handling | `User.email`, `Finding(jiraCloudId, jiraIssueId)` | Protection at the database level only; the application has no route for creating users, and a violation on `Finding` becomes `finding_not_saved` |

#### Multi-step flows: what is safe and what can fail partially

| Flow | Steps (each a separate statement or call) | Possible partial failure | Consequence |
|---|---|---|---|
| Login (`signIn`) | Delete the previous session → INSERT session → `deleteMany` of expired sessions | The previous one is deleted and the new one is not created; or the INSERT succeeded and the cleanup failed | In the first case, the user is simply not signed in. In the second, the request fails (500) **and a session row remains without the cookie having been sent**: orphaned and unusable, removed by a future cleanup. Safe |
| OAuth start | `deleteMany` attempts → INSERT attempt | The delete succeeded and the INSERT failed | No attempt; the user tries again. Safe |
| OAuth callback | Consume attempt → Atlassian (2–3 calls) → `findUnique` → `upsert` | Failure after consumption | `error`, and the issued tokens are lost ([6.4](#64-oauth-start-and-callback)). A race between `findUnique` and `upsert` may disrupt the site and project selection |
| Site selection | `findUnique` → check against `sites` → `updateMany` | A reconnect in between | A site that is no longer in the grant ([6.5](#65-site-selection)) |
| Project selection | `requireUsable` → Jira (2 calls) → conditional `updateMany` | A site or status change in between | 409 `jira_connection_changed`, no write. Safe |
| Refresh | `claimRefresh` → Atlassian → `saveRefreshed` | A crash or a lost response after the rotation | Invalid refresh token; handled by the retry window and then `NEEDS_RECONNECT` ([6.7](#67-token-management-and-refresh)) |
| Finding creation | `requireUsable` → Jira metadata → Jira POST → INSERT `Finding` | The INSERT fails after a successful POST | An issue in Jira without a `Finding` (`finding_not_saved`) |
| External API with `Idempotency-Key` | `deleteMany` (expired) → INSERT claim → finding creation (as above) → `finish` or `release` | `finish` or `release` fails | The real response is not stored, and after two minutes an unknown outcome is replayed ([9.4](#94-idempotency--the-implementation)) |
| Revoke, create API key, disconnect, logout | A single statement (logout: a delete with a database-level cascade to the attempts) | – | Atomic |
| Seed | Separate upserts | Stopping midway | A partial state; re-running is idempotent |

**Why there are no transactions:** most business operations involve a network call to Atlassian. In SQLite, a write transaction locks the entire file, and holding one for a call of up to 10 seconds would block the whole system. The conditional writes protect **the shared state** (tokens, site, project, idempotency) against lost updates. They do **not** provide atomicity for a sequence of steps. Where the sequence crosses a network boundary (Jira → database), this is a fundamental limitation. Elsewhere (login, OAuth start), the consequence of a partial failure is small, and a database-only transaction would have been possible. **Recommendation:** a transaction for `saveConnected` (`findUnique` + `upsert`) and for site selection, to close the races described above.

### 10.5 Seed

[seed.ts](../backend/src/database/seed.ts): two organizations (`acme`, `globex`) with two users each. The seed upserts by slug and email (idempotent, tested), and the shared password is `SEED_DEMO_PASSWORD`, whose documented default is a demo password in the README. It refuses to run when `NODE_ENV=production`.

---

## 11. Frontend architecture

### 11.1 Structure and routes

[app.config.ts](../frontend/src/app/app.config.ts): `provideRouter(routes)`, `provideHttpClient(withInterceptors([unauthorizedInterceptor]))`, `provideBrowserGlobalErrorListeners()`. There is no state management library; state is held in signals inside services and components.

| Path | Component | Title | Guards |
|---|---|---|---|
| `/login` | `Login` | Sign in · IdentityHub | `guestGuard` |
| `''` (shell) | `AppShell` | – | `canActivateChild: [authGuard]` |
| `/` | `Home` | Findings · IdentityHub | (from the shell) |
| `/settings/jira` | `JiraSettings` | Jira connection · IdentityHub | (from the shell) |
| `/settings/api-keys` | `ApiKeys` | API keys · IdentityHub | `canDeactivate: [confirmLeaveUnsavedKey]` |
| `**` | redirect to `''` | – | – |

### 11.2 Layers

| Layer | Files | Responsibility |
|---|---|---|
| `core/auth` | [auth.service.ts](../frontend/src/app/core/auth/auth.service.ts), [auth.guards.ts](../frontend/src/app/core/auth/auth.guards.ts), [unauthorized.interceptor.ts](../frontend/src/app/core/auth/unauthorized.interceptor.ts) | Mirroring the session, guards, global 401 handling |
| `core/findings` | [findings.service.ts](../frontend/src/app/core/findings/findings.service.ts) | `recent()`, `create()` (never retried) |
| `core/jira` | [jira.service.ts](../frontend/src/app/core/jira/jira.service.ts) | `startConnect()` verifies that the URL starts with `https://auth.atlassian.com/`; `EXTERNAL_NAVIGATION` (an InjectionToken that can be replaced in tests) |
| `core/api-keys` | [api-keys.service.ts](../frontend/src/app/core/api-keys/api-keys.service.ts), [unsaved-key.ts](../frontend/src/app/core/api-keys/unsaved-key.ts) | Key management; `UnsavedKey` holds **only the name** of a key whose saving has not yet been confirmed |
| `features/*` | `login`, `home`, `jira-settings`, `api-keys` | The pages |
| `layout` | [app-shell.ts](../frontend/src/app/layout/app-shell.ts) | Header, navigation with `aria-current`, logout (with `unsavedKey.confirmLeave()` first) |
| `shared` | `short-date.pipe.ts` | Date formatting |
| `styles/` | tokens, base, components | Design tokens as CSS variables; desktop-first with basic fluid behavior |

### 11.3 Key decisions

- **Same-origin only:** all calls go to relative `/api/...` URLs; the cookie is sent automatically. No tokens in JS and no `localStorage`.
- **Duplicated validation:** [login-email.ts](../frontend/src/app/features/login/login-email.ts) and [finding-fields.ts](../frontend/src/app/features/home/finding-fields.ts) copy the backend's patterns (`SINGLE_LINE`, `TEXT`, `BACKEND_EMAIL_PATTERN`) so that the form can explain errors before submission. The server remains the authority. **Risk:** duplication that may drift (**Recommendation:** a shared test or a shared package for the schemas).
- **External links over https only:** `httpsUrl()` in [finding-outcome.ts](../frontend/src/app/features/home/finding-outcome.ts) filters out any URL that is not https before display (`checkUrl`, `jiraIssue.url`).
- **Open redirect:** `safeReturnUrl()`.
- **OAuth messages:** `RESULT_NOTICES` in [jira-settings.ts](../frontend/src/app/features/jira-settings/jira-settings.ts) maps only known `result` values (`Object.hasOwn`), and removes the query from the URL (`replaceUrl`).
- **Project picker:** `PROJECT_BATCH` = 10, local filtering (`matchesProject`), and "Search all of Jira" only when `hasMore`. A key can also be typed manually.
- **One-time secret:** the full key is held only in a signal of the `ApiKeys` component until "I've saved this key". Protection against leaving: a route guard, `beforeunload`, and a confirmation before logout. `DestroyRef` performs `release()`.
- **Accessibility:** focus management after actions (`afterNextRender`), `aria-current`, status messages, and a skeleton while loading.

---

## 12. End-to-end user flows

Each flow refers to the section that details the mechanism.

### 12.1 Login
1. The user opens `/`; `authGuard` calls `ensureLoaded()` → `GET /api/auth/me` → 401 → redirect to `/login?returnUrl=/`.
2. `Login` validates the email and password on the client (`loginEmailValidator`, up to 1024 characters).
3. `POST /api/auth/login`. On the server: CSRF, throttle, Zod, `verifyCredentials` (scrypt), `signIn` (a new session, the old one deleted), `Set-Cookie` ([4.6](#46-sequence-login-and-an-authenticated-request)).
4. Success: `AuthService.state` is updated, and the app navigates to `safeReturnUrl(returnUrl)`.
5. Failure: `loginErrorMessage` – 401 "Invalid email or password", 429 "Too many sign-in attempts", 400, or a generic error.
- **Side effects:** a new `Session` row, and deletion of sessions past their absolute expiry.

### 12.2 Logout
1. "Log out" in `AppShell` → `unsavedKey.confirmLeave()` (if there is an unsaved secret – `window.confirm`).
2. `POST /api/auth/logout` → 204; the session and its `JiraOAuthAttempt` rows are deleted (cascade); the cookie is cleared.
3. `AuthService.clear()` runs even if the request failed, and the app navigates to `/login`.

### 12.3 Connecting Jira
1. `/settings/jira` → `GET /api/jira/connection` → `NOT_CONNECTED` (or `NOT_CONFIGURED`, in which case only a message that the server is not configured is shown, without a connect button).
2. "Connect Jira" → `POST /api/jira/oauth/start` → `authorizeUrl` → prefix check → `EXTERNAL_NAVIGATION(url)`.
3. Consent at Atlassian → callback → attempt consumption, token exchange, sites, accountId, upsert → 302 to `/settings/jira?result=connected|choose-site|...` ([6.4](#64-oauth-start-and-callback)).
4. The page shows `RESULT_NOTICES[result]`, clears the query and loads the connection.
5. If `choose-site`: a choice from `sites` → `PUT /api/jira/connection/site`.
- **Side effects:** a `JiraConnection` (encrypted tokens), and the attempt is deleted. No transaction.

### 12.4 Choosing a project
1. Opening the picker → `GET /api/jira/projects` (up to 50, only projects in which issues can be created).
2. Local filtering and showing 10 at a time; "Search all of Jira" → `GET /api/jira/projects?query=...`.
3. Choosing or typing a key → `PUT /api/jira/connection/project` → `getProject`, `creatableIssueTypes`, `pickIssueType`, and a conditional update ([6.6](#66-project-selection)).
4. Success: an updated view with `project`. Errors through `actionErrorMessage`.
- **Side effects:** `projectId`, `projectKey`, `projectName` and `issueTypeId` on the `JiraConnection`. The selection is shared by the whole organization.

### 12.5 Creating a finding in the UI
1. `Home` loads the connection (`GET /api/jira/connection`) and the recent tickets in parallel. The `view` signal decides what the page shows:
   - **Loading:** until the connection status arrives, neither the form nor Recent tickets is shown, so nothing appears and then disappears.
   - **`NOT_CONFIGURED`** (server level: no `JIRA_*` variables): only the administrator message, the same as on the Jira page, without a settings link, since no user can fix this in the UI.
   - **Organization level, not ready:** only a message naming the missing step, with a link to `/settings/jira`. `NOT_CONNECTED`: connect Jira and choose a project. `SITE_REQUIRED`: choose a site and a project. `ACTIVE` without a project: choose a project. `NEEDS_RECONNECT`: Jira must be reconnected, because Atlassian no longer accepts the stored authorization.
   - **Ready** (`ACTIVE` with a site and a project): the form, with the target project and site, and Recent tickets.
   - **Status request failed:** the form and Recent tickets are shown as when ready. The server decides on submit and answers with an error code if Jira cannot be used ([9](#9-external-findings-api)).

   Stored findings are not changed or deleted; the list is only hidden. Once Jira is ready, it shows the selected project's findings again ([7.3](#73-recent-tickets)).
2. Filling in the form → `POST /api/findings` ([7.2](#72-the-creation-flow-and-transaction-boundaries)).
3. Outcomes:
   - **created:** a link to the issue, the form is reset, recent tickets are refreshed.
   - **failed** (definite): a message; the input is kept for another attempt.
   - **unknown:** a `checkUrl` link. The input is kept, and resubmitting requires ticking "I checked Jira, and the issue was not created" ([12.12](#1212-unknown-jira-outcome)).
   - **not-saved:** the issue key and link, and a message not to submit again. The form is reset.

### 12.6 Viewing recent tickets
1. `GET /api/findings` → up to 10 of the organization's findings in the selected project, from the database only ([7.3](#73-recent-tickets)).
2. "Refresh" reloads. A failure keeps the previous list, marked as stale (`opacity`).
3. The list is shown only when Jira is ready, or when the connection status could not be loaded ([12.5](#125-creating-a-finding-in-the-ui)). In the latter case, an empty list shows a link to the settings.

### 12.7 Creating an API key
1. `/settings/api-keys` → `GET /api/api-keys` (pages of 10, `PAGE_SIZE`).
2. A name → `POST /api/api-keys` → 201 `{ apiKey, key }` ([8.5](#85-sequence-creation-and-use)).
3. `newKey` is shown in a "one-time secret" panel; `unsavedKey.hold(name)`; focus moves to the heading. During this time, another key cannot be created.

### 12.8 Copying and confirming the secret
1. "Copy" → `navigator.clipboard.writeText` → "Copied", or a failure message (in which case the key is copied manually from the input).
2. "I've saved this key" → `newKey = null`, `unsavedKey.release()`, and focus returns to the name field. The secret cannot be recovered – neither on the server nor on the client.
3. An attempt to leave before confirming: a route guard or a confirmation on logout (`window.confirm`), and `beforeunload` on reload or when closing the tab.

### 12.9 Revoke
1. "Revoke" → an inline confirmation (focus on "Cancel").
2. `DELETE /api/api-keys/:id` → a conditional `updateMany` → 204, or 404 if already revoked or not found.
3. A message, and the list reloads; the key stays in the list with `revokedAt`. Takes effect on the next request ([8.3](#83-authenticating-with-a-key)).

### 12.10 A finding through the External API
1. The client sends `POST /api/v1/findings` with a Bearer key (and an `Idempotency-Key`, recommended).
2. CSRF passes (no browser headers) → `ApiKeyAuth` → throttle (30 per minute) → Zod → header → claim → `FindingsService.create` on behalf of the key's creator ([9](#9-external-findings-api)).
3. 201 `{ finding }`; the finding appears first in the UI's recent tickets (tested).

### 12.11 Idempotent replay
1. A first request with `Idempotency-Key: K` → claim → Jira → `finish` stores the status and body.
2. The client did not receive the response and resends the same body with K → P2002 → same hash → replay with `Idempotent-Replayed: true`. No call to Jira, and a single issue is created (tested).
3. A different body with K → 422. A concurrent request → 409. After 24 hours, K is free.

### 12.12 Unknown Jira outcome
1. `createIssue` gets a timeout, 5xx, 408 or a malformed 2xx → `JiraApiError('unknown_outcome')` → 502 `jira_issue_outcome_unknown` with `checkUrl`. No retry and no `Finding`.
2. **UI:** a message with a link that searches the project's IdentityHub issues. The input is kept, and resubmitting requires explicit confirmation. This is a **reminder**, not duplicate prevention.
3. **API with K:** the outcome is stored; every retry with K gets it again and is not sent to Jira. The client checks Jira, and if the issue was not created, sends with a **new** K.
4. **API without K:** every retry is a new attempt and may create a duplicate.
5. **A process that died midway:** an "in progress" record older than two minutes becomes unknown ([9.4](#94-idempotency--the-implementation)).

---

## 13. Security architecture

For each mechanism: the threat, how it is handled, where in the code, which tests cover it, and what the limitations are.

### 13.1 Passwords
- **Threat:** database theft and offline cracking; user enumeration through timing.
- **How:** scrypt with N=2^17, r=8, p=1 (OWASP parameters), a random salt, `timingSafeEqual` and NFC normalization. A non-existent user is checked against a dummy hash, and the 401 response is identical.
- **Where:** [password.ts](../backend/src/common/crypto/password.ts), [auth.service.ts](../backend/src/auth/auth.service.ts).
- **Tests:** [password.spec.ts](../backend/src/common/crypto/password.spec.ts), [auth.service.spec.ts](../backend/src/auth/auth.service.spec.ts) (*"still runs a full scrypt check for an unknown email"*), [auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts) (*"answers a wrong password and an unknown email identically"*).
- **Limitations:** no password policy, no MFA, no reset. Each hash uses about 128 MiB of memory (`maxmem` is set to 256 MiB), so many concurrent logins consume significant resources (the throttle limits this only per IP).

### 13.2 Sessions
- **Threat:** cookie theft, fixation, a session that never expires.
- **How:** a random 256-bit token, only its hash in the database, `HttpOnly`, `SameSite=Lax`, `__Host-` and `Secure` over https, a 2-hour idle timeout and a 12-hour absolute expiry, and rotation on login.
- **Where:** [app.module.ts](../backend/src/app.module.ts), [prisma-session.store.ts](../backend/src/auth/prisma-session.store.ts), the `@nestjs/authentication` library.
- **Tests:** [auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts), [auth-https.e2e-spec.ts](../backend/test/auth-https.e2e-spec.ts), [session-store.e2e-spec.ts](../backend/test/session-store.e2e-spec.ts) (the library's store contract).
- **Limitations:**
  - `Secure` and `__Host-` depend **only** on `APP_URL`. An https deployment with `APP_URL` mistakenly set to http would send the cookie without `Secure` and without HSTS. Nothing prevents this in production.
  - Sessions that expired through idleness stay in the database until their `expiresAt` (12 hours) and until another login cleans them up.
  - There is no "log out of all devices" in the UI, although the store implements `deleteUserSessions`. Password changes do not exist, so there is no session revocation after one either.
  - **Not verified:** the library's `NODE_ENV=production` check for stores – not relevant here, because there is a database-backed store.

### 13.3 CSRF
- **Threat:** a third-party site performing an action on behalf of a signed-in user (including login CSRF).
- **How:** `app.enableCsrfProtection()`, Nest 12's `CrossOriginProtection`, which reproduces Go's `net/http.CrossOriginProtection`:
  - `GET`, `HEAD` and `OPTIONS` are always allowed;
  - with `Sec-Fetch-Site`, only `same-origin` or `none` pass;
  - without `Sec-Fetch-Site` and without `Origin` – the request passes (non-browser clients);
  - otherwise `Origin` must match the Host.

  In addition: `SameSite=Lax`, `SessionCookieProvider` ignoring the cookie on a cross-origin state-changing request, and `signIn` rejecting a cross-origin login.
- **Where:** [setup-app.ts](../backend/src/setup-app.ts); `node_modules/@nestjs/core/security/cross-origin-protection.js`.
- **Tests:** CSRF in auth, jira-oauth (*"403 from another site"*, *"a cross-site DELETE is refused"*), findings (*"403 for a cross-site request"*), api-keys.
- **Second layer (in the library):** `SessionService.tokenFrom` ignores the cookie on every cross-origin write, and `SignInService.refuseCrossOrigin` rejects a cross-origin login. Both use `isCrossOriginWrite`, which implements the same algorithm. No `trustedOrigins` are configured (neither in Nest nor in the library), so in development the UI on port 4200 works only through the proxy: from the browser's point of view, the requests to `/api` are same-origin (`Sec-Fetch-Site: same-origin`). Any additional origin (for example a frontend on a different domain) would be blocked on every write.
- **Limitations:** a request without browser headers passes (by design); it is protected by the need for a cookie or a Bearer token. The protection assumes browsers that send `Sec-Fetch-Site` or `Origin`. **Keep in mind:** state-changing routes must be non-GET. The callback is a GET, so it is protected by the state, not by the CSRF check.

### 13.4 Rate limiting
- **Threat:** password guessing; load on Jira through API keys.
- **How:** login – 10 per minute per IP and 5 per 15 minutes per email+IP; API key – 30 per minute per key.
- **Where:** [login-throttle.ts](../backend/src/auth/login-throttle.ts), [api-key-throttle.ts](../backend/src/api-keys/api-key-throttle.ts), `@UseGuards(ThrottlerGuard)` on the routes.
- **Tests:** [login-throttle.e2e-spec.ts](../backend/test/login-throttle.e2e-spec.ts), *rate limit* in [api-keys.e2e-spec.ts](../backend/test/api-keys.e2e-spec.ts).
- **Limitations:**
  - In-memory and per process.
  - Successful logins are counted too ([4.5](#45-login-rate-limiting)).
  - No rate limit on any other route: `oauth/start`, project search (each call goes to Jira), API key creation, and `POST /api/findings` from the UI (each call creates an issue).
  - `trust proxy` is off.
  - No per-organization cap.

### 13.5 Multi-tenancy
See [Section 5](#5-multi-tenancy-and-data-isolation).

### 13.6 OAuth
- **Threat:** CSRF on the callback, code injection, replay, connecting a grant to the wrong organization, open redirect.
- **How:** a random state, stored as a hash, single-use (`deleteMany`, `count === 1`), bound to the session, user and organization, and valid for 10 minutes. The callback requires a session. `redirect_uri` is derived from `APP_URL`, not from the request. The final redirect always goes to `frontendOrigin` (`FRONTEND_URL` or `APP_URL`). The client secret is sent only in the body of the request to `auth.atlassian.com`. `redirect: 'error'` in fetch.
- **Where:** [jira-oauth.service.ts](../backend/src/jira/jira-oauth.service.ts), [atlassian-oauth.client.ts](../backend/src/jira/atlassian-oauth.client.ts), [jira-oauth.config.ts](../backend/src/jira/jira-oauth.config.ts).
- **Tests:** [jira-oauth.e2e-spec.ts](../backend/test/jira-oauth.e2e-spec.ts), [atlassian-oauth.client.spec.ts](../backend/src/jira/atlassian-oauth.client.spec.ts).
- **Limitations:** no PKCE. **Not verified** whether Atlassian 3LO supports it for confidential clients. The protection here is the session-bound state.

### 13.7 Jira tokens at rest
- **Threat:** a database or backup leak; moving tokens between organizations.
- **How:** AES-256-GCM with a random 12-byte IV, a 16-byte tag, and per-organization AAD. A 32-byte key from `JIRA_TOKEN_ENCRYPTION_KEY`, whose length is checked in the env schema. Any failure leads to a `TokenDecryptionError` without details.
- **Where:** [token-cipher.ts](../backend/src/common/crypto/token-cipher.ts), [jira-token.codec.ts](../backend/src/jira/jira-token.codec.ts).
- **Tests:** [token-cipher.spec.ts](../backend/src/common/crypto/token-cipher.spec.ts); *"unreadable stored tokens"* in [jira-token.e2e-spec.ts](../backend/test/jira-token.e2e-spec.ts).
- **Limitations:** no key rotation. Changing the key requires every organization to reconnect. The key is in the environment, not in a KMS.

### 13.8 SSRF and URL injection
- **Threat:** causing the server to send a token to a foreign host, or path traversal in the Jira API.
- **How:**
  - hosts fixed in the code (`auth.atlassian.com`, `api.atlassian.com`);
  - `cloudId` only from the grant;
  - path segment checks (`.`, `..`, `/`, `?`, `#`, `%2E%2E` are rejected) and encoding the key as a single segment;
  - site URLs normalized to an https origin;
  - the issue link is built from the stored site.
- **Where:** [jira-api.client.ts](../backend/src/jira/jira-api.client.ts), [atlassian-oauth.client.ts](../backend/src/jira/atlassian-oauth.client.ts), [jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts).
- **Tests:** [jira-api.client.spec.ts](../backend/src/jira/jira-api.client.spec.ts) (*"refuses unusable stored ids without a request"* and more).

### 13.9 API keys
See [Section 8](#8-api-keys). Security highlights:
- only a hash is stored, 256 bits of entropy;
- timing-safe comparison, and an unknown id does the same work;
- immediate revocation;
- keys work on one route only;
- management only through a session;
- the tracker does not include the secret.

**Limitations:** no expiry, no scopes and no "last used".

### 13.10 Injection and output encoding
- **SQL:** all access goes through Prisma (parameterized). The only raw query is `SELECT 1` in the health check.
- **Jira:** content is sent as ADF text nodes, not as wiki markup.
- **Frontend:** Angular's default escaping; `httpsUrl` filters links.
- **Validation:** strict Zod, and no control characters in the title.

### 13.11 Security headers and static files
`useSecurityHeaders` (Helmet 8 defaults, including CSP). HSTS and `upgrade-insecure-requests` only over https. Tested in [auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts) and [auth-https.e2e-spec.ts](../backend/test/auth-https.e2e-spec.ts). An unknown route under `/api` returns a JSON 404, not the SPA ([app.e2e-spec.ts](../backend/test/app.e2e-spec.ts)).

### 13.12 Secrets and logging
- `.env` is in `.gitignore`; `.env.example` contains no secret values.
- The env schema does not print rejected values (tested: *"never puts a rejected secret into the startup error"*).
- Error messages in [jira.errors.ts](../backend/src/jira/jira.errors.ts) are fixed; `errorSummary` reduces errors for the log.
- Every relevant e2e suite has a "logs no tokens, secrets or finding text (runs last)" test.
- The health check returns a generic body.
- **Limitation:** no structured logging and no audit log (who connected, who revoked a key).

---

## 14. Testing strategy

### 14.1 Structure

| Level | Location | Runner | What is tested |
|---|---|---|---|
| Backend unit | `backend/src/**/*.spec.ts` (15 files) | Jest + ts-jest | crypto, env schema, paths, the Atlassian and Jira clients (with a mocked `fetch`), `finding-issue`, `FindingsService`, `requestHash`, throttle keys, `ApiKeyAuth`, health |
| Backend e2e | `backend/test/*.e2e-spec.ts` (14 files) | Jest + Supertest | The full application (`AppModule` + `setupApp`) against a real SQLite database with real migrations |
| Frontend unit | `frontend/src/**/*.spec.ts` (17 files) | Vitest through `ng test` | services, guards, interceptor, components, `classifyFailure`, validators, `UnsavedKey` |

### 14.2 The e2e infrastructure
- [test-database.ts](../backend/test/helpers/test-database.ts): a temporary database per file (`mkdtemp`) with a real `prisma migrate deploy`. Jest runs files in parallel, so there is no shared database.
- [test-app.ts](../backend/test/helpers/test-app.ts) (`createTestApp`):
  - sets the environment **before** importing `AppModule`;
  - always resets the `JIRA_*` variables, so a developer's real `backend/.env` does not leak into a test;
  - replaces `ThrottlerStorage` with a storage that can be reset;
  - runs `setupApp` (like `main.ts`) and the seed;
  - allows providers to be overridden (`override`) (Atlassian clients, `Clock`).
- [fake-atlassian.ts](../backend/test/helpers/fake-atlassian.ts): fakes for `AtlassianOAuthClient` and `JiraApiClient` with programmable behaviors (`ok`, `timeout`, `server-error`, `invalid_grant` ...). **No test contacts Atlassian.**
- The injectable `Clock` ([clock.ts](../backend/src/common/clock.ts)) makes it possible to test the idle timeout, the 10-minute TTL, the 30-second-to-5-minute retry window, the two-minute staleness and the 24-hour TTL, without `sleep`.

### 14.3 Coverage by topic

| Topic | Notable tests |
|---|---|
| Tenant isolation | See [5.8](#58-existing-isolation-tests) |
| Concurrency | 10 concurrent refreshes → one; two "processes" → one retry; concurrent idempotency claims → one issue; a concurrent email insert → one wins |
| Crash recovery | *"a crash during the first attempt"*, *"a crash during the retry"*, *"a claim left in progress"* |
| Error classification | `it.each([408, 500, 502, 503, 504])` in jira-token; OAuth classification in atlassian-oauth.client.spec |
| No secret leakage | The "logs no ..." tests at the end of every relevant suite |
| Frontend | `classifyFailure` for every `errorCode`; `safeReturnUrl`; the prefix check in `startConnect`; the one-time secret flow |

### 14.4 Gaps
- No browser e2e tests (Playwright or Cypress) for the full UI. Visual checks were done manually or with temporary scripts during development, and are not part of the repository.
- No integration test against a real Atlassian. Atlassian's behavior (rotation, leeway, `/myself` with multiple sites) is based on documentation, not on an automated test.
- No load tests, and no test of several instances sharing a database, beyond the two-process simulation in jira-token.
- Code coverage was not measured. **Not verified** whether a coverage threshold exists.
- The tests were **not run** as part of writing this document. They were run afterwards, as part of the final project verification: 264 backend unit tests, 305 backend e2e tests and 291 frontend unit tests, all passing.

Running: `npm test` from the root (backend unit, backend e2e, frontend). `npm run lint` runs oxlint and the backend typecheck.

---

## 15. Configuration and running

### 15.1 Environment variables

Source: [env.schema.ts](../backend/src/config/env.schema.ts), [.env.example](../backend/.env.example). The backend always reads `backend/.env` (an absolute path, [paths.ts](../backend/src/config/paths.ts)); shell environment variables take precedence. An empty value (`KEY=`) is treated as unset.

| Variable | Default | Required | Description |
|---|---|---|---|
| `NODE_ENV` | `development` | No | `development` / `test` / `production`; the seed refuses to run in production. The code does not change security behavior based on `NODE_ENV`; `Secure` and HSTS are determined only by `APP_URL` |
| `PORT` | `3000` | No | Port of the API and the built UI |
| `APP_URL` | `http://localhost:3000` | No | The public origin; determines `Secure`, HSTS and the OAuth callback |
| `DATABASE_URL` | `file:./prisma/dev.db` | No | Must start with `file:`; a relative path is resolved relative to `backend/` |
| `SESSION_ABSOLUTE_TTL` | `12h` | No | Format `30m` / `2h` / `1d` |
| `SESSION_IDLE_TTL` | `2h` | No | Same as above |
| `FRONTEND_URL` | The origin of `APP_URL` | No | Origin only; where the callback redirects to. `.env.development` sets `http://localhost:4200` |
| `JIRA_CLIENT_ID` | – | All three or none | The Atlassian OAuth app |
| `JIRA_CLIENT_SECRET` | – | Same as above | **Secret**: only in `backend/.env` |
| `JIRA_TOKEN_ENCRYPTION_KEY` | – | Same as above | 32 bytes in base64 (`openssl rand -base64 32`). **Secret**; changing it requires a reconnect |
| `SEED_DEMO_PASSWORD` | The default documented in the README | No | For the seed only, at least 12 characters |

A partial `JIRA_*` configuration stops the application at startup, with a list of the missing variables and no values.

### 15.2 Running

```bash
npm run setup   # install (root, backend, frontend), build, db:migrate, db:seed
npm start       # http://localhost:3000 – API + built UI
npm run dev     # backend (watch) + Angular dev server http://localhost:4200 (proxy /api → 3000)
npm test        # backend unit + e2e + frontend unit
npm run lint    # oxlint + typecheck (backend)
```

- Without `backend/.env`, the application runs with defaults and without Jira (`NOT_CONFIGURED`). [jira-not-configured.e2e-spec.ts](../backend/test/jira-not-configured.e2e-spec.ts) checks that everything behaves correctly.
- Jira requires an OAuth 2.0 (3LO) app in the Atlassian developer console, with the callback `http://localhost:3000/api/jira/oauth/callback` and the scopes listed in [6.1](#61-components) (details in [README.md](../README.md)).
- Demo users: `alice@acme.test`, `bob@acme.test` (Acme Corp); `carol@globex.test`, `dave@globex.test` (Globex Inc). The password is documented in the README.
- Health: `GET /api/health` returns 200 `{ status: 'ok', database: 'up' }`, or 503 with a generic body. `@Public()`.
- If the frontend build is missing, `main.ts` logs a warning and serves only the API.

---

## 16. Limitations and future improvements

### 16.1 Security
| Limitation | Recommendation |
|---|---|
| No roles; every user manages Jira and keys | `@nestjs/authorization` with policies (admin or member) |
| API keys without expiry, scopes or last-used | `expiresAt`, scopes, `lastUsedAt`, and rotation reminders |
| A key keeps working after its creator leaves; no user deletion | A user deactivation workflow that revokes the user's keys |
| No MFA, password reset or password policy | TOTP (available in the library), reset by email |
| The encryption key is in the environment, without rotation | KMS or envelope encryption with a key id in the format (`v1` already allows versioning) |
| No audit log | An audit table for sensitive actions |
| No RLS; isolation depends on the code | A Prisma extension that requires `organizationId`, or PostgreSQL with RLS |
| FK enforcement in SQLite depends on the `libsql` binary's default | Check `PRAGMA foreign_keys` at startup, or enable it explicitly |
| `Secure` and HSTS are derived only from `APP_URL` | Fail at startup when `NODE_ENV=production` and `APP_URL` is not https |
| No rate limit outside login and the external API | A basic global per-user throttler for session routes |
| Disconnect does not revoke the grant at Atlassian | Guidance in the UI; follow up on a revocation API if one is added |

### 16.2 Scalability and operations
| Limitation | Recommendation |
|---|---|
| SQLite and a single writer | PostgreSQL (a change of provider and adapter in Prisma) |
| In-memory throttling and `inFlight` | Redis storage for `@nestjs/throttler`; the database claim already protects refresh across instances |
| `trust proxy` is off | Explicit configuration behind a load balancer |
| Lazy cleanup of sessions, attempts and idempotency records | A scheduled job (`@nestjs/schedule` with `@nestjs/locks`) |
| No structured logs, metrics or tracing | `@nestjs/observe` or OpenTelemetry |
| No backoff on a repeated `invalid_client` | A circuit breaker (`@nestjs/resilience`) |

### 16.3 Data consistency and reliability
| Limitation | Recommendation |
|---|---|
| Jira and the database are not atomic (`finding_not_saved`) | An outbox or a "pending" record before the Jira call, and reconciliation by label or property |
| An unknown outcome requires a manual check | Automatic reconciliation: a JQL search by a unique identifier (for example an issue property or a label with the pre-generated `Finding.id`) |
| No idempotency in the UI (two tabs → two issues) | An `Idempotency-Key` in the UI too (generated on the client per form) |
| A failure of `finish` or `release` in idempotency turns a known response into "unknown" after two minutes | A short internal retry for the write, or recording the `Finding.id` in the idempotency record |
| A race in `saveConnected` and `selectSite` (a read followed by a write) | A database-only transaction (no network) around the two statements |
| Lazy cleanup only: `Session` (only on login), `JiraOAuthAttempt` (only on start), `IdempotencyKey` (only for the same key) | A scheduled job |
| Recent tickets do not reflect status or deletion in Jira | Periodic sync or Jira webhooks |
| A site rename breaks old links | Build the link from the current site at display time |

### 16.4 Product and UX
- Required custom fields are not supported. **Recommendation:** per-project field mapping.
- The picker shows up to 50 projects per search.
- No paging in recent tickets, and no view of the history of previous projects.
- The bonus (NHI blog digest) was not implemented.
- Desktop-first: no dedicated mobile UI.

### 16.5 Testing
- Add browser e2e tests (Playwright) for flows 12.1–12.9.
- Contract tests against an Atlassian sandbox.
- A test that automatically compares the patterns duplicated between the frontend and the backend.

---

## 17. Design Rationale and FAQ

### 17.1 Ten architectural decisions and their trade-offs

1. **Server-side sessions rather than JWT.** Immediate revocation, real logout, and user or organization changes take effect immediately. The cost: a database read on every request (a join to User and Organization) and server-side state. For a same-origin SPA, this is the right choice.
2. **Same-origin (the server serves the SPA, a proxy in development).** Allows `SameSite=Lax` and `HttpOnly` without CORS and without tokens in JS. The cost: deployment coupling between frontend and backend.
3. **Tenant isolation in the code, and composite FKs in the database.** SQLite has no RLS, so the database at least enforces that the creator belongs to the same organization. The cost: discipline in every new query.
4. **No transactions; single-statement conditional writes.** No lock is held during a network call, and lost updates on shared state (tokens, project, idempotency) are detected through `count`. The cost: the code is harder to read, and there is no atomicity for a sequence of steps. This includes `finding_not_saved` (which crosses the network, so a transaction would not have helped), as well as small races in `saveConnected` and `selectSite`, where a database transaction **would** have been possible ([10.4](#104-concurrency-and-transactions)).
5. **Jira first, then the database.** No "ghost" findings without an issue. The cost: an issue in Jira without a local record in a rare case, handled openly (500 with the key).
6. **An explicit distinction between "definite" and "unknown", and no automatic retries.** At-most-once towards Jira: better that the user checks than that duplicates are created silently. The cost: a less "smooth" user experience.
7. **Guarded refresh: claim before sending, one retry within a 30-second-to-5-minute window.** Protects against revocation of the grant because of refresh token rotation. The cost: in rare cases a manual reconnect is required.
8. **AES-GCM with per-organization AAD.** Cryptographic binding of the tokens to the organization, not just query filtering. The cost: no key rotation.
9. **API keys: SHA-256, a single route, management only through a session, and actor = the creator.** Simple, fast and safe for high-entropy secrets, and a leaked key is limited to creating findings. The cost: no scopes or expiry; a key stays "alive" after its creator leaves.
10. **Idempotency through a unique constraint, with unknown outcomes stored.** The database is the lock, and the behavior is correct even after a crash (stale → unknown). The cost: not exactly-once; the client has to understand the contract.

### 17.2 Frequently Asked Design Questions

**Q1: How do you make sure organization A cannot create an issue in organization B's Jira?**
A: The `organizationId` comes only from `request.user`: from the session (re-joined on every request) or from the API key's creator. `JiraIssuesService.create` starts with `requireUsable(organizationId)`, which loads the `JiraConnection` by `organizationId` (unique), and the cloudId, project and token are derived from it. The tokens are decrypted with that organization's AAD. No input can pass a site or a project. Tested in *"each organization's finding goes to its own site, project and token"*.

**Q2: What happens if Jira does not respond when creating an issue?**
A: A 10-second timeout → `unknown_outcome` → 502 `jira_issue_outcome_unknown` with `checkUrl`. No retry and no `Finding`. The UI requires an "I checked Jira" confirmation before resubmitting. In the API with an `Idempotency-Key`, the outcome is stored and returned for every retry.

**Q3: Why not retry issue creation?**
A: A POST to Jira is not idempotent. A timeout does not mean that the issue was not created. The only retry is after a 401, because Jira returns 401 before processing.

**Q4: What happens when two requests try to refresh a token concurrently?**
A: Within a process, `inFlight` merges them. Across processes, `claimRefresh` is an `updateMany` conditional on the current `tokensEnc`, and only one succeeds. The other continues with the old access token as long as it has more than 10 seconds left, or gets a 503. Tested: *"10 concurrent requests send one refresh"* and *"two processes"*.

**Q5: How does idempotency work, and what if the server crashed midway?**
A: An INSERT into `IdempotencyKey(apiKeyId, key)`, with the unique constraint as the lock. An "in progress" record older than two minutes is treated as a crash: it is stored as `jira_issue_outcome_unknown` and is not resent, because the first request may have reached Jira.

**Q6: Why SHA-256 for API keys and scrypt for passwords?**
A: Passwords are low-entropy and therefore need a slow KDF. API keys are 256 random bits, so brute force is impractical, and a fast hash is needed because it runs on every request. The comparison is timing-safe, and an unknown id does the same work.

**Q7: How is the OAuth callback protected?**
A: A random state stored as a hash, consumed atomically (`deleteMany` with `count === 1`) and only if the session, user, organization and expiry match. The callback requires an active session. The `redirect_uri` and the redirect target are derived from configuration only. At the end, a redirect with a `result` from a closed list is always returned.

**Q8: How do you protect against CSRF without CSRF tokens?**
A: Nest 12's `enableCsrfProtection` checks `Sec-Fetch-Site` or `Origin` against the Host on every non-safe method, in a hook that runs before routing (so login and logout are protected too). In addition, in the library: `SameSite=Lax`, ignoring the cookie on every cross-origin write, and a double check in `signIn`. API clients (without browser headers) pass, and they are protected by Bearer authentication.

**Q9: What is the biggest weakness of the current implementation?**
A: Three:
- no roles – any user can disconnect Jira or revoke keys;
- in-memory state (throttling) – not suitable for several instances;
- no automatic reconciliation for an unknown outcome or for `finding_not_saved`.

All of them are documented in the README and in Section 16, with recommendations.

**Q10: How do you know the composite FKs are really enforced in SQLite?**
A: The `libsql` binary is compiled with `SQLITE_DEFAULT_FOREIGN_KEYS`, so every connection opens with `foreign_keys = 1`. The code does not enable it explicitly. The e2e tests verify `PRAGMA foreign_keys = 1` and `P2003` on composite FKs. The weakness: there is no check at startup, and replacing the driver would silently disable enforcement ([5.4](#54-layer-3-database-constraints--composite-foreign-keys)).

**Q11: How would you move to production with several instances?**
A: PostgreSQL (and possibly RLS), Redis for the throttler, `trust proxy`, HTTPS (which automatically enables `__Host-`, `Secure` and HSTS based on `APP_URL`), secrets from a secret manager, cleanup jobs, structured logs and metrics. The refresh claim already works across instances, because it is in the database.
