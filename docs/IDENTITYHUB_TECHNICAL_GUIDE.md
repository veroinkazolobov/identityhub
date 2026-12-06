# IdentityHub – מדריך טכני

> מסמך זה מתאר את המימוש בפועל של IdentityHub כפי שהוא במאגר זה: backend, frontend, Prisma schema ו-migrations.
> כל טענה מבוססת על קוד, schema, migrations או בדיקות שנקראו. במקומות שבהם לא ניתן לאמת דבר מהקוד – הדבר מצוין במפורש.
>
> מוסכמות:
> - **ממומש** – התנהגות שקיימת בקוד (ובדרך כלל גם בבדיקות).
> - **מגבלה** – חוסר או פשרה ידועים במימוש הנוכחי.
> - **המלצה** – הצעה לשיפור; לא ממומשת.
> - **לא אומת** – לא ניתן לאשר מהקוד בלבד.

## תוכן עניינים

1. [סקירת המוצר](#1-סקירת-המוצר)
2. [מחסנית טכנולוגית](#2-מחסנית-טכנולוגית)
3. [מבנה המאגר](#3-מבנה-המאגר)
4. [אימות וניהול Sessions](#4-אימות-וניהול-sessions)
5. [Multi-Tenancy ובידוד נתונים](#5-multi-tenancy-ובידוד-נתונים)
6. [אינטגרציית Jira](#6-אינטגרציית-jira)
7. [ניהול Findings](#7-ניהול-findings)
8. [API Keys](#8-api-keys)
9. [External Findings API](#9-external-findings-api)
10. [תכנון מסד הנתונים](#10-תכנון-מסד-הנתונים)
11. [ארכיטקטורת Frontend](#11-ארכיטקטורת-frontend)
12. [זרימות משתמש מלאות](#12-זרימות-משתמש-מלאות)
13. [ארכיטקטורת אבטחה](#13-ארכיטקטורת-אבטחה)
14. [אסטרטגיית בדיקות](#14-אסטרטגיית-בדיקות)
15. [קונפיגורציה והרצה](#15-קונפיגורציה-והרצה)
16. [מגבלות ושיפורים עתידיים](#16-מגבלות-ושיפורים-עתידיים)
17. [הכנה לראיון](#17-הכנה-לראיון)

---

## 1. סקירת המוצר

IdentityHub היא אפליקציית web לדיווח על ממצאי אבטחה של **non-human identities (NHI)** – service accounts, API keys, tokens וכדומה – כ-issues ב-Jira Cloud.

היכולות הממומשות:

| יכולת | תיאור קצר | פירוט |
|---|---|---|
| התחברות | email + password, session בצד השרת, cookie מסוג HttpOnly | [סעיף 4](#4-אימות-וניהול-sessions) |
| Multi-tenancy | כל משתמש שייך ל-`Organization` אחד; כל הנתונים מופרדים לפי ארגון | [סעיף 5](#5-multi-tenancy-ובידוד-נתונים) |
| חיבור Jira | OAuth 2.0 (3LO) של Atlassian, חיבור אחד לכל ארגון, tokens מוצפנים | [סעיף 6](#6-אינטגרציית-jira) |
| בחירת site ו-project | הארגון בוחר site מתוך ה-grant ו-project שהחשבון המחובר יכול ליצור בו issues | [סעיף 6](#6-אינטגרציית-jira) |
| דיווח finding | טופס ב-UI → issue ב-Jira → שמירת `Finding` מקומית | [סעיף 7](#7-ניהול-findings) |
| Recent tickets | 10 ה-findings האחרונים של הארגון ב-project הנבחר, מהמסד המקומי | [סעיף 7](#7-ניהול-findings) |
| API keys | יצירה, הצגה חד-פעמית, revoke; שמירת hash בלבד | [סעיף 8](#8-api-keys) |
| External API | `POST /api/v1/findings` עם Bearer API key ו-`Idempotency-Key` אופציונלי | [סעיף 9](#9-external-findings-api) |

**לא ממומש:** ה-bonus האופציונלי (NHI blog digest) – כך מצוין ב-[README.md](../README.md).

### ארכיטקטורה

תהליך Node.js יחיד (NestJS) מגיש גם את ה-API תחת `/api` וגם את ה-build הסטטי של Angular. ב-development, ה-Angular dev server (פורט 4200) מעביר `/api` לשרת דרך proxy ([proxy.conf.json](../frontend/proxy.conf.json)). כך הדפדפן תמיד מדבר עם origin יחיד, והוא מה שמאפשר cookie מסוג `SameSite=Lax` בלי CORS.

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

עקרונות מנחים שחוזרים לאורך הקוד:

1. **השרת הוא מקור האמת לזהות ולארגון.** הלקוח אף פעם לא שולח `organizationId`, Jira URL או token. כל schemas של request bodies הם `z.strictObject` ([login.schema.ts](../backend/src/auth/login.schema.ts), [finding.schema.ts](../backend/src/findings/finding.schema.ts), [api-keys.schema.ts](../backend/src/api-keys/api-keys.schema.ts), `selectSiteSchema` ו-`selectProjectSchema` ב-[jira.controller.ts](../backend/src/jira/jira.controller.ts)), ולכן שדה עודף נדחה עם 400.
2. **אין transaction פתוח בזמן קריאה ל-Atlassian.** במקום transactions משתמשים בכתיבות מותנות במשפט אחד (`updateMany`/`deleteMany` שבודקים `count`). פירוט ב[סעיף 10](#10-תכנון-מסד-הנתונים).
3. **הבחנה בין כישלון ודאי לתוצאה לא ידועה.** כל קריאה ל-Jira או ל-Atlassian מסווגת: האם ידוע בוודאות ששום דבר לא קרה? פעולות שתוצאתן לא ידועה (timeout, 5xx) לא נשלחות שוב אוטומטית.
4. **סודות נשארים בשרת.** ה-client secret ב-env; tokens מוצפנים ב-AES-256-GCM; API keys נשמרים כ-SHA-256 בלבד; הלוגים לא מכילים tokens או טקסט של findings (יש בדיקות שמוודאות זאת).

---

## 2. מחסנית טכנולוגית

| שכבה | טכנולוגיה | גרסה (מ-`package.json`) | למה / הערות |
|---|---|---|---|
| Runtime | Node.js | `^22.22.3 \|\| ^24.15.0 \|\| >=26`, `.nvmrc` = 26 | `process.loadEnvFile` ו-`require(esm)` של חבילות Nest |
| Backend framework | NestJS | `@nestjs/core` `^12.0.1` | כולל `useSecurityHeaders` (Helmet 8 מובנה), `enableCsrfProtection`, `StandardSchemaValidationPipe` |
| אימות | `@nestjs/authentication` | `0.1.8` (גרסה מקובעת) | global guard, `@Public()`, `SessionCookieProvider`, `SignInService`, `ApiKeyProvider` |
| Rate limiting | `@nestjs/throttler` | `6.8.0` | מונים in-memory; ה-guard מוחל per-route ולא גלובלית |
| Static | `@nestjs/serve-static` | `^12.1.1` | מגיש את ה-build של Angular, מחריג `/api{/*path}` |
| Validation | Zod | `^4.6.7` | דרך Standard Schema: `@Body({ schema })` |
| ORM | Prisma | `7.10.1` עם `@prisma/adapter-libsql` | ה-client מיוצר ל-`backend/src/generated/` (ב-`.gitignore`) |
| DB | SQLite דרך `@prisma/adapter-libsql` 7.10.1 ⟵ `@libsql/client` 0.17.4 ⟵ `libsql` (native) 0.5.29 | – | קובץ מקומי. אכיפת FKs מגיעה מברירת המחדל של ה-binary (`DEFAULT_FOREIGN_KEYS`), לא מקונפיגורציה בקוד – ראו [5.4](#54-שכבה-3-אילוצי-db--composite-foreign-keys) |
| Crypto | `node:crypto` | – | scrypt לסיסמאות, AES-256-GCM ל-tokens, SHA-256 ל-session tokens ול-API keys |
| Frontend | Angular | `^22.3.0` | standalone components, signals, functional guards ו-interceptors, Reactive Forms |
| בדיקות Backend | Jest 30 + ts-jest + Supertest | – | unit (`*.spec.ts`) ו-e2e (`test/*.e2e-spec.ts`) |
| בדיקות Frontend | Vitest (`^5.0.0`) דרך `ng test` | – | unit specs לקומפוננטות ולשירותים |
| Lint | oxlint + `tsc` (typecheck) | – | `npm run lint` |
| Dev orchestration | `concurrently` | `^10.1.0` | `npm run dev` מריץ backend ו-frontend יחד |

**למה SQLite?** זה take-home: אפס תשתית, `npm run setup` יוצר הכל. המחיר: נעילת כתיבה ברמת הקובץ ותהליך אחד. המעבר ל-PostgreSQL הוא בעיקר שינוי adapter ו-provider ב-Prisma (**המלצה**, [סעיף 16](#16-מגבלות-ושיפורים-עתידיים)).

**למה החבילות הרשמיות של Nest ולא Passport/JWT?** `@nestjs/authentication` נותנת guard גלובלי "deny by default", השוואות timing-safe, הגנה מפני session fixation ו-login CSRF, ופורמט API keys מוכן. כך נחסך קוד אבטחה ידני.

---

## 3. מבנה המאגר

```
cyera-identityhub/
├── package.json                 # סקריפטים ברמת השורש: setup, dev, build, start, test, lint
├── README.md                    # הוראות הרצה, תיאור ה-API, design notes, known limitations
├── backend/
│   ├── .env.example             # תבנית מתועדת (ללא ערכים אמיתיים)
│   ├── .env.development         # ברירות מחדל ל-dev (FRONTEND_URL בלבד), committed
│   ├── prisma.config.ts         # טוען backend/.env, מגדיר schema ו-migrations
│   ├── prisma/
│   │   ├── schema.prisma
│   │   └── migrations/          # 7 migrations
│   ├── src/
│   │   ├── main.ts              # bootstrap, listen(PORT)
│   │   ├── setup-app.ts         # HTTP setup משותף ל-main ולבדיקות e2e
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
    ├── proxy.conf.json          # /api → http://localhost:3000 (dev בלבד)
    └── src/
        ├── styles.scss, styles/ # design tokens, base, components
        └── app/
            ├── app.config.ts, app.routes.ts
            ├── core/            # auth, findings, jira, api-keys: services, models, guards, interceptor
            ├── features/        # login, home, jira-settings, api-keys
            ├── layout/          # app-shell (header, nav, logout)
            └── shared/          # short-date.pipe
```

מוסכמות:
- כל feature module ב-backend מחזיק controller (HTTP בלבד), service (לוגיקה) ו-repository (Prisma) כשיש צורך. `organizationId` מגיע ל-repository כפרמטר מפורש ולא דרך context גלובלי.
- בדיקות unit יושבות ליד הקוד; בדיקות e2e ב-[backend/test/](../backend/test/).
- ה-Prisma client המיוצר (`backend/src/generated/`) לא נמצא ב-Git; `npm run db:generate` יוצר אותו.

---

## 4. אימות וניהול Sessions

### 4.1 רכיבים

| רכיב | קובץ | תפקיד |
|---|---|---|
| `AuthenticationModule.forRootAsync` | [app.module.ts](../backend/src/app.module.ts) | sessions: `absoluteTtl` = `SESSION_ABSOLUTE_TTL` (12h), `idleTtl` = `SESSION_IDLE_TTL` (2h), `touchInterval` = `'1m'`, `cookie.secure` = `isHttps(APP_URL)` |
| `AuthController` | [auth.controller.ts](../backend/src/auth/auth.controller.ts) | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` |
| `loginSchema` | [login.schema.ts](../backend/src/auth/login.schema.ts) | `z.strictObject`: email (trim, lowercase, ≤254, `z.email()`), password (1–1024) |
| `AuthService.verifyCredentials` | [auth.service.ts](../backend/src/auth/auth.service.ts) | חיפוש לפי email ובדיקת סיסמה **תמיד** (dummy hash למשתמש לא קיים) |
| `hashPassword` / `verifyPassword` | [password.ts](../backend/src/common/crypto/password.ts) | scrypt עם N=2^17, r=8, p=1, `maxmem` 256 MiB, salt בן 16 בתים, מפתח בן 64 בתים, נרמול NFC; פורמט `scrypt$17$8$1$<salt>$<key>` |
| `PrismaSessionStore` | [prisma-session.store.ts](../backend/src/auth/prisma-session.store.ts) | אחסון sessions בטבלת `Session`; `getSession` מצרף user + organization |
| `SessionAuth` | [session-auth.provider.ts](../backend/src/auth/session-auth.provider.ts) | `extends SessionCookieProvider`; `validate()` מחזיר את `session.extra.user` |
| `AuthUser` | [auth-user.ts](../backend/src/auth/auth-user.ts) | `{ id, email, displayName, organizationId, organization: { id, name, slug } }` |
| Login throttling | [login-throttle.ts](../backend/src/auth/login-throttle.ts) | `ip`: 10 בדקה; `email-ip`: 5 ל-15 דקות |

### 4.2 Endpoints

| Method | Path | אימות | קלט | תשובה | הערות |
|---|---|---|---|---|---|
| POST | `/api/auth/login` | `@Public()` | `{ email, password }` | 200 `{ user: { id, email, displayName }, organization: { id, name, slug } }` + `Set-Cookie` | `Cache-Control: no-store`; ‏400 body לא תקין; ‏401 גנרי "Invalid email or password"; ‏403 בבקשה cross-origin; ‏429 מה-throttler |
| POST | `/api/auth/logout` | `@Public()` | – | 204 | מוחק session אם קיים; תמיד מנקה את ה-cookie. בקשה cross-origin נדחית עם 403 (CSRF) |
| GET | `/api/auth/me` | session | – | 200 כמו ב-login | `Cache-Control: no-store`; 401 בלי session |

### 4.3 ה-session עצמו (התנהגות הספרייה, אומתה ב-`node_modules/@nestjs/authentication`)

- **Token:** 32 בתים אקראיים ב-base64url (43 תווים). ב-DB נשמר רק `sha256(token)` כ-`Session.id`. דליפה של טבלת `Session` לא מאפשרת התחזות (נבדק: *"stores only the SHA-256 of the token"* ב-[auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts)).
- **Cookie:** שם `sid`, או `__Host-sid` כאשר `Secure`. מאפיינים: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` רק כש-`APP_URL` הוא https, ו-`Max-Age` = הזמן שנותר עד `expiresAt` ברגע ההנפקה (כלומר ה-TTL המוחלט). אין `Domain`. נבדק ב-[auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts) (‏http: ‏`sid`, ‏`Max-Age=43200`, בלי `Secure`) וב-[auth-https.e2e-spec.ts](../backend/test/auth-https.e2e-spec.ts) (‏`__Host-sid`, ‏`Secure`).
- **תפוגה:** `SessionService.validate` (בספרייה) דוחה session שעבר את `expiresAt` **ומוחק אותו**, ודוחה session שעבר את ה-idle timeout (`lastActiveAt + idleTtl`) **בלי למחוק אותו**: לפי הערה בקוד הספרייה, בקשה אחרת אולי כבר עדכנה אותו. שורה כזו נשארת ב-DB עד שעובר גם ה-`expiresAt` שלה והיא נמחקת בניקוי (ראו למטה). token לא בפורמט הצפוי נחשב "אין cookie" ולא מגיע ל-DB.
- **משתמש חסר:** אם `SessionAuth.validate` מחזיר `null` (המשתמש נמחק), `SessionCookieProvider` מבצע `discard` ל-session.
- **Cookie בבקשה cross-origin:** `SessionService.tokenFrom` מתעלם מה-cookie בבקשת POST, PUT, PATCH או DELETE מ-origin אחר (`isCrossOriginWrite`, אותו אלגוריתם כמו `enableCsrfProtection`). זו שכבה נוספת מעבר ל-`SameSite=Lax`.
- **Touch:** עדכון `lastActiveAt` לכל היותר פעם בדקה (`touchInterval`). `touchSession` ב-store הוא `updateMany` מותנה שמקדם רק קדימה, כך ש-requests מקבילים לא מחזירים את הזמן אחורה.
- **Fixation:** `signIn` מוחק את ה-session הקודם של הדפדפן (`replacing`, רק אם ה-cookie הקודם תקין בפורמט) ומנפיק token חדש (נבדק: *"replaces the session on login (fixation)"*).
- **Login CSRF:** בפועל בקשת login cross-origin נדחית עם 403 כבר ב-`enableCsrfProtection` (ה-hook רץ לפני ה-routing). `signIn` מכיל בדיקה זהה (`refuseCrossOrigin`) כשכבה שנייה. נבדק: *"refuses a cross-site login"*. הבדיקה לא מבחינה איזו מהשכבות דחתה.
- **ניקוי:** `PrismaSessionStore.createSession` מבצע INSERT של ה-session החדש, ואחר כך `deleteMany` לכל ה-sessions (של כל המשתמשים) שה-`expiresAt` שלהם עבר. זה ניקוי "עצל" שרץ רק ב-login; אין job מתוזמן, ובלי logins הטבלה לא מתנקה.

### 4.4 למה ה-organization נטען מחדש בכל בקשה

`PrismaSessionStore.getSession` מבצע join ל-`User` ול-`Organization` (`authUserSelect`, בלי `passwordHash`), והתוצאה עוברת כ-`extra.user`. `SessionAuth.validate` מחזיר אותה. המשמעות:
- משתמש שנמחק – ה-session שלו מסתיים מיד (וגם נמחק ב-cascade: `Session.userId` עם `onDelete: Cascade`). נבדק: *"ends the session of a deleted user"*.
- שינוי ארגון של משתמש (למשל דרך seed) משפיע מהבקשה הבאה; ה-`organizationId` לא "קפוא" ב-cookie או ב-session.
- `Session` עצמו **לא** מחזיק `organizationId`. הקשר לארגון עובר תמיד דרך `User`.

### 4.5 Rate limiting של login

- `LOGIN_THROTTLERS` מוגדרים ב-`ThrottlerModule.forRoot` ב-[app.module.ts](../backend/src/app.module.ts). `ThrottlerGuard` מוחל **רק** על `login` (וגם על ה-external API – [סעיף 8](#8-api-keys)), עם `@SkipThrottle({ default: true })` כדי שה-throttler של API keys לא ייספר שם.
- המפתח של `email-ip` מנרמל את ה-email כמו ה-schema, כך שכתיבות שונות של אותו email נספרות יחד (נבדק ב-[login-throttle.spec.ts](../backend/src/auth/login-throttle.spec.ts) וב-[login-throttle.e2e-spec.ts](../backend/test/login-throttle.e2e-spec.ts)). email מסוים לא ננעל עבור IP אחר, כדי למנוע lockout גלובלי של משתמש.
- **כל** בקשת login נספרת – גם הצלחות וגם body לא תקין – כי `ThrottlerGuard` רץ לפני ה-validation pipe ולפני בדיקת הסיסמה. משתמש שמתחבר 6 פעמים ברבע שעה מאותו IP יקבל 429.
- **מגבלה:** המונים נשמרים בזיכרון התהליך. `trust proxy` כבוי, כך שמאחורי reverse proxy כל הבקשות ייראו מאותו IP. אין הגבלה per-email על פני IPs שונים, כך ש-credential stuffing מבוזר מוגבל רק ב-10 לדקה לכל IP.

### 4.6 Sequence: login ובקשה מאומתת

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

`POST /api/auth/logout` הוא `@Public()` ומחזיר תמיד 204: עם session תקף, עם cookie ישן או בלי cookie (שלוש בדיקות ב-[auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts)). אם `signOut()` מחזיר `false` (אין session), ה-controller מוסיף בכל זאת `clearCookie()`. עם המחיקה של ה-`Session` נמחקים ב-cascade גם `JiraOAuthAttempt` של אותו session (נבדק: *"logging out removes the attempt"*).

### 4.8 Frontend

- [auth.service.ts](../frontend/src/app/core/auth/auth.service.ts): `ensureLoaded()` שואל את `/api/auth/me` פעם אחת (ה-promise נשמר). כישלון נחשב "לא מחובר", ונשאל שוב בניווט הבא.
- [auth.guards.ts](../frontend/src/app/core/auth/auth.guards.ts): `authGuard` (על `canActivateChild` של ה-shell) ו-`guestGuard` (על `/login`). `safeReturnUrl` מונע open redirect: רק path שמתחיל ב-`/`, לא `//`, לא `/\` ולא `/login`.
- [unauthorized.interceptor.ts](../frontend/src/app/core/auth/unauthorized.interceptor.ts): 401 מכל `/api/*` (חוץ מ-`login`, `me` ו-`logout`) מנקה את המצב המקומי ומנווט ל-`/login?returnUrl=...`.
- ה-frontend לעולם לא קורא את ה-cookie (הוא HttpOnly); `AuthService.session` רק משקף את `/me`.

---

## 5. Multi-Tenancy ובידוד נתונים

> סעיף זה לא מסתפק ב"המערכת מאובטחת". הוא מפרט **איפה** בדיוק נאכפת ההפרדה, **מה** נבדק, ו**מה** לא מכוסה.

### 5.1 המודל

- `Organization` הוא ה-tenant. לכל `User` יש `organizationId` יחיד (FK, `onDelete: Restrict`). ‏`email` ייחודי גלובלית, ולכן אותו אדם לא יכול להיות בשני ארגונים עם אותו email.
- אין roles: כל משתמש בארגון יכול לחבר או לנתק Jira, לבחור site ו-project, ולנהל API keys (**מגבלה**, מתועדת ב-README).
- נתונים של ארגון: `JiraConnection` (אחד לכל ארגון), `JiraOAuthAttempt`, `Finding`, `ApiKey`, ובעקיפין `IdempotencyKey` (דרך `ApiKey`) ו-`Session` (דרך `User`).

### 5.2 מאיפה מגיע ה-`organizationId` – שכבה 1: זהות

| ערוץ | מקור ה-`organizationId` | איפה בקוד |
|---|---|---|
| Browser session | `Session` → `User.organizationId`, נטען ב-join בכל בקשה | [prisma-session.store.ts](../backend/src/auth/prisma-session.store.ts), [session-auth.provider.ts](../backend/src/auth/session-auth.provider.ts) |
| API key | `ApiKey.organizationId`, ובנוסף בדיקה ש-`createdBy.organizationId === key.organizationId` | [api-key.auth.ts](../backend/src/api-keys/api-key.auth.ts) (`findKey`) |
| OAuth callback | ה-`JiraOAuthAttempt` שנצרך חייב להתאים ל-`organizationId`, ‏`userId` ו-`sessionId` של ה-session הנוכחי | [jira-oauth.service.ts](../backend/src/jira/jira-oauth.service.ts) |

**אף schema קלט לא כולל `organizationId`.** כל ה-body schemas הם `z.strictObject` (ה-query של ה-OAuth callback הוא `z.object` רגיל, כי Atlassian עשויה להוסיף פרמטרים), ולכן `{"organizationId": "..."}` ב-body נדחה עם 400. Query params שלא מוגדרים פשוט לא נקראים. נבדק: *"an organization in the query is ignored; another organization's project isn't used"* ב-[findings-recent.e2e-spec.ts](../backend/test/findings-recent.e2e-spec.ts).

### 5.3 שכבה 2: כל query מסונן לפי ארגון

כל repository ו-service מקבל `organizationId` כפרמטר מפורש ומשלב אותו ב-`where`:

| מקום | דוגמה למנגנון |
|---|---|
| [jira-connection.repository.ts](../backend/src/jira/jira-connection.repository.ts) | `findUnique({ where: { organizationId } })`; כל `updateMany` (`selectSite`, `selectProject`, `claimRefresh`, `saveRefreshed`, `markNeedsReconnect` ...) כולל `organizationId` ב-`where` |
| [findings.repository.ts](../backend/src/findings/findings.repository.ts) | `findRecent` מסנן לפי `organizationId`, `jiraCloudId`, `jiraProjectId` |
| [api-keys.service.ts](../backend/src/api-keys/api-keys.service.ts) | `list` לפי `organizationId`; `revoke` = `updateMany({ id, organizationId, revokedAt: null })`, ו-`count === 0` מחזיר 404 `api_key_not_found` |
| [idempotency.service.ts](../backend/src/findings/idempotency.service.ts) | **לא** מסונן לפי `organizationId` אלא לפי `apiKeyId` (unique `(apiKeyId, key)`). ה-`apiKeyId` מגיע מה-key המאומת, ולכן ה-scope עקיף: key שייך לארגון אחד |
| [prisma-session.store.ts](../backend/src/auth/prisma-session.store.ts) | לפי `Session.id` (hash של ה-token) או `userId`; אין `organizationId` בטבלה |

**למה `updateMany` ולא `update`?** `update` ב-Prisma דורש מפתח ייחודי ולא יכול לשלב `organizationId` כתנאי נוסף בלי unique מורכב. `updateMany`/`deleteMany` עם `{ id, organizationId }` מחזירים `count`, ומשאב של ארגון אחר פשוט "לא נמצא" (404), בלי לחשוף שהוא קיים.

### 5.4 שכבה 3: אילוצי DB – composite foreign keys

ב-`User` מוגדר `@@unique([id, organizationId])`. כל טבלה שמפנה למשתמש **ולארגון** משתמשת ב-FK מורכב `(userId, organizationId) → User(id, organizationId)`:

| טבלה | FK מורכב |
|---|---|
| `JiraOAuthAttempt` | `(userId, organizationId)` |
| `JiraConnection` | `(connectedByUserId, organizationId)` |
| `Finding` | `(createdByUserId, organizationId)` |
| `ApiKey` | `(createdByUserId, organizationId)` |

כך ה-DB עצמו מונע שורה ש"שייכת" לארגון A אבל נוצרה בידי משתמש מארגון B, גם אם יש באג בקוד. נבדק ישירות:
- *"rejects an attempt whose user is not in the attempt's organization"* ו-*"rejects a connecting user from another organization"* ([jira-schema.e2e-spec.ts](../backend/test/jira-schema.e2e-spec.ts)): מוודאות שהשגיאה היא **`P2003`** (הפרת FK).
- *"the database refuses a finding whose creator is in another organization"* ([findings.e2e-spec.ts](../backend/test/findings.e2e-spec.ts)) ו-*"the database refuses a key whose creator is in another organization"* ([api-keys.e2e-spec.ts](../backend/test/api-keys.e2e-spec.ts)): רצות דרך ה-`PrismaService` של האפליקציה עצמה, אבל בודקות רק `rejects.toThrow()` ולא את הקוד `P2003`. הן מוכיחות שה-INSERT נכשל, לא בהכרח שהוא נכשל בגלל ה-FK.

#### האם ה-FKs באמת נאכפים בזמן ריצה? (נבדק לעומק)

**שרשרת ה-driver בפועל:** `PrismaService` ([prisma.service.ts](../backend/src/database/prisma.service.ts)) יוצר `new PrismaLibSql({ url })` בלבד, בלי אפשרויות נוספות. ה-adapter (`@prisma/adapter-libsql` 7.10.1) קורא ל-`createClient` של `@libsql/client` 0.17.4, שפותח קובץ דרך ה-package ה-native `libsql` 0.5.29.

**מי מפעיל את ה-FKs:** לא קוד האפליקציה, לא ה-adapter ולא `@libsql/client`. האחרון מזכיר `PRAGMA foreign_keys` רק בתוך `migrate()`, שמכבה ומדליק את ה-FKs זמנית, והאפליקציה לא משתמשת בו. האכיפה מגיעה מכך שה-binary של `libsql` מקומפל עם `SQLITE_DEFAULT_FOREIGN_KEYS`. אימתתי זאת ישירות על ה-binary המותקן (סקריפט חד-פעמי, לא חלק מהמאגר):
- `PRAGMA compile_options` כולל `DEFAULT_FOREIGN_KEYS`;
- שלושה חיבורים חדשים נפתחו כל אחד עם `foreign_keys = 1`;
- INSERT עם FK מורכב שלא תואם נדחה עם `SQLITE_CONSTRAINT_FOREIGNKEY`.

כיוון שזו ברירת מחדל של הקומפילציה, היא חלה על **כל** חיבור שה-binary פותח, כולל חיבור חדש ש-`@libsql/client` פותח בעצלות אחרי `transaction()`.

**מה הבדיקות מוכיחות:**
- [database.e2e-spec.ts](../backend/test/database.e2e-spec.ts) יוצרת `PrismaClient` משלה עם **אותו** adapter (`PrismaLibSql`) ואותו סוג URL – לא את `PrismaService` – ובודקת `PRAGMA foreign_keys = 1`, INSERT עם `organizationId` לא קיים (`P2003`) ומחיקה שנחסמת ב-`Restrict` (`P2003`). כל אלה FKs פשוטים.
- FKs מורכבים: נבדקים עם `P2003` ב-jira-schema (שגם היא יוצרת `PrismaClient` משלה), ודרך `PrismaService` עצמו (בלי בדיקת קוד השגיאה) ב-findings וב-api-keys.

**מה הבדיקות לא מוכיחות:**
- אין שום בדיקה בזמן עליית האפליקציה ש-FKs פעילים. אם ה-binary יוחלף (גרסת `libsql` אחרת, adapter אחר כמו `better-sqlite3`, או SQLite רגיל שברירת המחדל שלו `foreign_keys = 0`), האכיפה תיעלם **בשקט**, ושום חלק בקוד לא ייכשל עד שבדיקות ה-e2e ירוצו.
- הבדיקות רצות על DB זמני חדש. הן לא בודקות את `backend/prisma/dev.db` הקיים. מכיוון ש-`foreign_keys` הוא הגדרה per-connection ולא נשמר בקובץ, זה לא אמור לשנות, אבל זה לא נבדק.
- **המלצה:** בדיקת `PRAGMA foreign_keys` ב-`PrismaService.onModuleInit` (כשל בעלייה אם 0), או `PRAGMA foreign_keys = ON` מפורש אחרי ה-connect.

### 5.5 שכבה 4: קשירה קריפטוגרפית ו-Atlassian

- **AAD של AES-GCM:** ה-tokens של Jira מוצפנים עם AAD = `jira-connection:<organizationId>` ([jira-token.codec.ts](../backend/src/jira/jira-token.codec.ts)). גם אם `tokensEnc` יועתק לשורה של ארגון אחר, הפענוח ייכשל (`TokenDecryptionError`) והחיבור יסומן `NEEDS_RECONNECT`. נבדק: *"rejects a payload bound to another context"* ב-[token-cipher.spec.ts](../backend/src/common/crypto/token-cipher.spec.ts).
- **חשבון Atlassian אחד לארגון אחד:** `JiraConnection.atlassianAccountId` הוא `@unique`. ניסיון לחבר את אותו חשבון לארגון נוסף מחזיר `account-in-use` ([jira-oauth.e2e-spec.ts](../backend/test/jira-oauth.e2e-spec.ts)). **למה:** לפי ה-README, Atlassian מחזיקה grant יחיד לכל app ולכל חשבון, ו-refresh tokens מתחלפים (rotation). שני ארגונים על אותו grant עלולים להשפיע זה על ה-tokens של זה. **לא אומת** מול Atlassian. **שימו לב:** הבדיקה קורית ב-`saveConnected`, **אחרי** `exchangeCode`. כלומר Atlassian כבר הנפיקה tokens חדשים על ה-grant המשותף לפני הדחייה, והם נזרקים. ההשפעה על ה-tokens של הארגון הראשון לא מתועדת על ידי Atlassian, וה-README מציין שהוא עלול להזדקק ל-reconnect.
- **Jira URLs אף פעם לא מהלקוח:** `cloudId` שנבחר חייב להיות ב-`sites` של ה-grant (`unknown_jira_site` 400). בסיס ה-URL קבוע: `https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/`, עם בדיקת path segments ב-[jira-api.client.ts](../backend/src/jira/jira-api.client.ts) (נבדק נגד `../../oauth/token`, ‏`%2E%2E` ועוד).

### 5.6 שכבה 5: ההקשר של Jira נגזר מהארגון

כל קריאה ל-Jira מתחילה ב-`JiraConnectionService.requireUsable(organizationId)`, שטוען את `JiraConnection` לפי `organizationId`. משם נגזרים ה-`cloudId`, ה-token, ה-project וה-`issueTypeId`. אין דרך להעביר project או site בבקשה ליצירת finding. נבדק:
- *"each organization's finding goes to its own site, project and token"*;
- *"an organization without Jira can't use another organization's connection"*.

### 5.7 דיאגרמת אכיפה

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

### 5.8 בדיקות הבידוד הקיימות

| קובץ | בדיקות בידוד |
|---|---|
| [auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts) | *keeps concurrent users of two organizations apart* |
| [jira-oauth.e2e-spec.ts](../backend/test/jira-oauth.e2e-spec.ts) | state של session או משתמש אחר נדחה; *another organization can't see, change or delete it*; *account-in-use* |
| [jira-projects.e2e-spec.ts](../backend/test/jira-projects.e2e-spec.ts) | *another organization can't list or change Acme's projects*; כל ארגון עם site, token ו-selection משלו |
| [findings.e2e-spec.ts](../backend/test/findings.e2e-spec.ts) | ניתוב site, project ו-token לפי ארגון; FK מורכב |
| [findings-recent.e2e-spec.ts](../backend/test/findings-recent.e2e-spec.ts) | *two organizations on the same site and project see only their own*; ארגון ב-query מתעלמים ממנו |
| [api-keys.e2e-spec.ts](../backend/test/api-keys.e2e-spec.ts) | key של כל ארגון יוצר ב-project שלו; אין revoke חוצה ארגונים; אותו `Idempotency-Key` בשני ארגונים בלתי תלוי; FK מורכב |
| [jira-token.e2e-spec.ts](../backend/test/jira-token.e2e-spec.ts) | *is scoped to the organization* |
| [database.e2e-spec.ts](../backend/test/database.e2e-spec.ts) | *finds a user by (id, organizationId) only within its own tenant* |

### 5.9 מה **לא** מכוסה

- **אין Row-Level Security** (ל-SQLite אין RLS). הסינון לפי ארגון תלוי בכך שכל query חדש יכלול `organizationId`. אין שכבה (Prisma extension או middleware) שמוסיפה אותו אוטומטית. **המלצה:** Prisma client extension שמחייב `organizationId` במודלים tenant-scoped, או מעבר ל-PostgreSQL עם RLS.
- **`IdempotencyKey` ו-`Session` בלי `organizationId`.** הבידוד שלהם עקיף (דרך `apiKeyId` ו-`userId`), וזה תקין כל עוד ה-FK והגישה עוברים דרך הישויות האלו.
- **אין roles בתוך ארגון.** כל משתמש יכול לנתק Jira או לבטל keys של אחרים.
- **Throttling אינו per-tenant:** 30 בקשות לדקה ל-key, בלי תקרה לארגון כולו.

---

## 6. אינטגרציית Jira

### 6.1 רכיבים

| רכיב | קובץ | תפקיד |
|---|---|---|
| `jiraOAuthConfig` | [jira-oauth.config.ts](../backend/src/jira/jira-oauth.config.ts) | `JIRA_CALLBACK_PATH` = `/api/jira/oauth/callback`; `JIRA_SCOPES` = `read:jira-work`, `write:jira-work`, `read:jira-user`, `offline_access`; ‏`callbackUrl` = ה-origin של `APP_URL` ועוד ה-path. מחזיר `null` כש-Jira לא מוגדר |
| `JiraController` | [jira.controller.ts](../backend/src/jira/jira.controller.ts) | כל ה-routes; ‏`organizationId` תמיד מ-`user` |
| `JiraOAuthService` | [jira-oauth.service.ts](../backend/src/jira/jira-oauth.service.ts) | `start`, ‏`callback` |
| `AtlassianOAuthClient` | [atlassian-oauth.client.ts](../backend/src/jira/atlassian-oauth.client.ts) | `authorizeUrl`, ‏`exchangeCode`, ‏`refresh`, ‏`jiraSites`, ‏`accountId`; hosts קבועים, timeout של 10 שניות, `redirect: 'error'` |
| `JiraTokenCodec` + `TokenCipher` | [jira-token.codec.ts](../backend/src/jira/jira-token.codec.ts), [token-cipher.ts](../backend/src/common/crypto/token-cipher.ts) | AES-256-GCM, פורמט `v1.<iv>.<ct>.<tag>`, ‏AAD לפי ארגון |
| `JiraConnectionRepository` | [jira-connection.repository.ts](../backend/src/jira/jira-connection.repository.ts) | כל הכתיבות ל-`JiraConnection`, כולן מותנות |
| `JiraConnectionService` | [jira-connection.service.ts](../backend/src/jira/jira-connection.service.ts) | `view`, ‏`requireUsable`, ‏`selectedProject`, ‏`selectSite`, ‏`disconnect` |
| `JiraTokenService` | [jira-token.service.ts](../backend/src/jira/jira-token.service.ts) | access token בתוקף, refresh עם rotation, ‏`withAccessToken` |
| `JiraApiClient` | [jira-api.client.ts](../backend/src/jira/jira-api.client.ts) | Jira REST v3: ‏`searchProjects`, ‏`getProject`, ‏`creatableIssueTypes`, ‏`issueTypeFields`, ‏`createIssue` |
| `JiraProjectsService` | [jira-projects.service.ts](../backend/src/jira/jira-projects.service.ts) | חיפוש ובחירת project, `pickIssueType` |
| `JiraIssuesService` | [jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts) | יצירת issue ([סעיף 7](#7-ניהול-findings)) |
| שגיאות | [jira.errors.ts](../backend/src/jira/jira.errors.ts) | `errorCode` והודעות קבועות; אף פעם לא גוף תשובה של Jira |

### 6.2 Endpoints

כל ה-routes מחזירים `Cache-Control: no-store` (חוץ מ-`DELETE`). כולם דורשים session, חוץ מה-callback (`@Authenticate({ optional: true })`, שבודק את ה-session בעצמו).

| Method | Path | קלט | תשובה | שגיאות עיקריות |
|---|---|---|---|---|
| GET | `/api/jira/connection` | – | `JiraConnection` view (ראו 6.3) | – |
| POST | `/api/jira/oauth/start` | – | 200 `{ authorizeUrl }` | 401 בלי session; ‏503 `jira_not_configured`. לא בודק אם כבר קיים חיבור (reconnect משתמש באותו route) |
| GET | `/api/jira/oauth/callback` | `code`, ‏`state` או `error` (query) | תמיד 302 ל-`<frontend>/settings/jira?result=<result>` | – (לעולם לא זורק) |
| PUT | `/api/jira/connection/site` | `{ cloudId }` (trim, ‏1–128) | view | 503 `jira_not_configured`; ‏404 `jira_not_connected` (כאן 404 ולא 409); ‏409 `jira_reconnect_required`; ‏400 `unknown_jira_site` |
| GET | `/api/jira/projects?query=` | `query` עד 100 תווים | `{ projects: [{id,key,name}], hasMore }` | 409 `jira_*`, ‏403 `jira_forbidden`, ‏503 `jira_unavailable`, ‏502 `jira_request_failed` |
| PUT | `/api/jira/connection/project` | `{ projectKey }` | view | 400 `jira_project_not_found` / `jira_project_not_creatable`; ‏409 `jira_connection_changed` ושגיאות `requireUsable`; ‏403 `jira_forbidden`; ‏503 `jira_unavailable`; ‏502 `jira_request_failed` |
| DELETE | `/api/jira/connection` | – | 204 (גם כשאין חיבור) | – |

### 6.3 מצבי החיבור (`view`)

`JiraConnectionService.view` מחזיר אחד מאלה (המבנה ב-[jira.models.ts](../frontend/src/app/core/jira/jira.models.ts)). התשובה **אף פעם** לא כוללת tokens, ‏`atlassianAccountId` או email:

| `status` | מתי |
|---|---|
| `NOT_CONFIGURED` | אין משתני `JIRA_*` בשרת |
| `NOT_CONNECTED` | אין `JiraConnection` לארגון |
| `SITE_REQUIRED` | מחובר, אבל טרם נבחר `cloudId` (ל-grant כמה sites) |
| `ACTIVE` | מחובר ו-site נבחר (ה-project יכול עדיין להיות `null`) |
| `NEEDS_RECONNECT` | refresh נכשל באופן סופי, tokens שלא ניתן לפענח, או 401 גם על token שזה עתה רוענן. קודם ל-`ACTIVE`/`SITE_REQUIRED`: ה-`site` וה-`project` עדיין מוצגים |

`requireUsable(organizationId)` ממפה את המצבים לשגיאות: `jira_not_configured` 503, ‏`jira_not_connected` 409, ‏`jira_reconnect_required` 409, ‏`jira_site_required` 409.

### 6.4 OAuth: התחלה ו-callback

**`start`:**
1. מוחק את ה-attempts הקודמים של **אותו session** ואת כל ה-attempts שפג תוקפם, כך שיש attempt ממתין אחד לכל session.
2. יוצר `state` = 32 בתים אקראיים ב-base64url, ושומר **רק** `stateHash` (SHA-256 ב-base64url) עם `organizationId`, ‏`userId`, ‏`sessionId` ו-`expiresAt` = עכשיו ועוד 10 דקות (`OAUTH_ATTEMPT_TTL_MS`).
3. מחזיר `authorizeUrl` ל-`https://auth.atlassian.com/authorize`, עם `audience`, ‏`client_id`, ‏`scope`, ‏`redirect_uri`, ‏`state`, ‏`response_type=code` ו-`prompt=consent`.

**`callback`** – לעולם לא זורק; כל תוצאה הופכת ל-redirect עם `result`:
1. **דורש session.** בלי session – `session-expired`, ושום דבר לא נשלח ל-Atlassian. (אם Jira לא מוגדר – `error`.)
2. ה-query נבדק ב-Zod (`z.object` עם `state` עד 512 תווים, `code` עד 4096, `error` עד 256). query לא תקין או בלי `state` מחזיר `error`, **לפני** שה-attempt נצרך.
3. **צריכת ה-attempt באטומיות:** `deleteMany` לפי `stateHash`, ‏`sessionId`, ‏`userId`, ‏`organizationId` ו-`expiresAt > now`, וחייב לחזור `count === 1`. מכאן ש-state הוא חד-פעמי (replay נדחה), קשור לדפדפן, למשתמש ולארגון, ותקף 10 דקות. אחרת – `expired`.
4. `error` מ-Atlassian: `access_denied` מחזיר `denied`, וכל ערך אחר מחזיר `error`. ה-attempt כבר נצרך. גם `code` חסר מחזיר `error`.
5. `exchangeCode`, אחר כך בדיקה שכל ה-scopes התקבלו (`missing-scope`), אחר כך `jiraSites` (רק sites עם scopes של read ו-write, https, origin בלבד; אם אין – `no-site`), ואחר כך `accountId` מ-`/myself` של ה-site הראשון.
6. `saveConnected` – **שני statements**: `findUnique` ל-`cloudId` הנוכחי, ואחריו `upsert` לפי `organizationId`. אם ל-grant site יחיד, הוא נבחר (גם אם הוא שונה מהקודם); אחרת נשמר ה-site הקודם אם הוא עדיין ב-grant, ואחרת `null`. ה-project נשמר רק אם ה-`cloudId` לא השתנה. מצב ה-refresh מתאפס, `status` חוזר ל-`ACTIVE`, וה-tokens מוצפנים עם ה-AAD של הארגון. ‏P2002: האפליקציה בודקת למי שייך ה-`atlassianAccountId`; אם לארגון אחר – `account-in-use`, ואחרת השגיאה ממשיכה ומחזירה `error`.
7. התוצאה: `connected` אם יש `cloudId`, אחרת `choose-site`. כל חריגה לא צפויה (DB, Atlassian) מחזירה `error`, ונרשמת ב-log רק עם סוג וקוד (`errorSummary`).

**אין transaction פתוח בזמן הקריאות ל-Atlassian:** ה-attempt נצרך לפני הקריאות, וה-upsert קורה אחריהן.

**כשלים חלקיים (לא מטופלים ב-transaction):**
- ה-attempt נצרך, ואחר כך `exchangeCode`, `jiraSites`, `accountId` או ה-upsert נכשלים: ה-`code` אבד (חד-פעמי ממילא), והמשתמש מקבל `error` ומתחיל מחדש. אם ה-exchange הצליח והכשל בא אחריו, Atlassian כבר הנפיקה tokens שלא נשמרו. **לא אומת** איך זה משפיע על ה-refresh token השמור של חיבור קיים של אותו חשבון.
- `missing-scope`, `no-site` ו-`account-in-use` מתגלים **אחרי** ה-exchange; ה-grant נשאר אצל Atlassian.
- race בין ה-`findUnique` ל-`upsert` (למשל `selectSite` מקביל) עלול להשאיר site ו-project לא עקביים עם מה שהמשתמש בחר. ההשלכה: בחירה מחדש. לא נבדק.

**למה ה-callback עובד למרות CSRF protection?** זו בקשת `GET` top-level מ-Atlassian. ‏`CrossOriginProtection` מאפשר תמיד שיטות safe, ו-cookie עם `SameSite=Lax` נשלח בניווט top-level. נבדק: *"accepts the cross-site redirect from Atlassian (a top-level GET)"*.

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

### 6.5 בחירת site

`PUT /api/jira/connection/site` מקבל `{ cloudId }`. השרת מקבל רק `cloudId` שנמצא ב-`sites` של ה-grant השמור, אחרת 400 `unknown_jira_site`. ‏`selectSite` ב-repository הוא `updateMany` מותנה. בחירת site **אחר** מנקה את ה-project; בחירת אותו site שומרת אותו (נבדק ב-[jira-projects.e2e-spec.ts](../backend/test/jira-projects.e2e-spec.ts)).

**גבול עקביות:** הבדיקה שה-`cloudId` נמצא ב-`sites` נעשית ב-service על שורה שנקראה קודם. ה-`updateMany` לא בודק שוב את `sites` או את `tokensEnc`. reconnect שמחליף את ה-grant בין הקריאה לכתיבה עלול לשמור site שכבר לא ב-grant החדש. חלון ה-race קטן, וההשלכה היא שגיאות Jira ובחירה מחדש. לא נבדק.

### 6.6 בחירת project

- **חיפוש:** ‏`GET /api/jira/projects?query=` קורא ל-`project/search?action=create&orderBy=name&maxResults=50`, כלומר רק projects שהחשבון המחובר יכול ליצור בהם issues. ‏`hasMore = isLast === false`.
- **בחירה:** ‏`projectKeySchema` מבצע trim, אורך 1–100, אותיות, ספרות ו-`_`, והמרה ל-uppercase. אחר כך `getProject(key)` ⟵ `creatableIssueTypes(projectId)` ⟵ `pickIssueType`: מעדיף "Task" (בלי תלות ב-case), ואחרת הסוג הראשון שאינו subtask. אם אין כזה – 400 `jira_project_not_creatable`.
- **כתיבה מותנית:** ‏`selectProject` מעדכן רק אם ל-connection עדיין אותו `cloudId` והוא `ACTIVE`. אם ה-site השתנה בזמן הוולידציה, ‏`count === 0` מחזיר 409 `jira_connection_changed` (נבדק: *"a site change while validating"*).
- **מיפוי שגיאות:** forbidden ⟵ 403 `jira_forbidden`; not found ⟵ 400 `jira_project_not_found` (בחיפוש: 409 `jira_site_unavailable`); rate limited או unknown ⟵ 503 `jira_unavailable`; אחר ⟵ 502 `jira_request_failed`.
- **מה לא נבדק בבחירה:** שדות ה-create screen. הם נבדקים בכל יצירת issue ([סעיף 7](#7-ניהול-findings)).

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

### 6.7 ניהול tokens ו-refresh

**הבעיה:** Atlassian מבצעת rotation ל-refresh tokens. שימוש חוזר ב-refresh token ישן (מחוץ ל-leeway) עלול לבטל את כל ה-grant. מצד שני, אם תשובת refresh אבדה (timeout), ייתכן שה-token כבר הוחלף.

**המימוש ב-[jira-token.service.ts](../backend/src/jira/jira-token.service.ts):**

| מצב | התנהגות |
|---|---|
| ל-access token נותרו יותר מ-60 שניות | משתמשים בו |
| פחות מ-60 שניות | refresh |
| refresh ממתין (`refreshStartedAt`) ול-token נותרו יותר מ-10 שניות | ממשיכים להשתמש ב-token |
| לפני ה-refresh | `claimRefresh`: ‏`updateMany` מותנה שמתאים ל-id, ‏org, ‏`tokensEnc` ו-`refreshAttempts` שלא השתנו ו-`status = ACTIVE`, ורושם `refreshStartedAt` (רק אם עוד לא נרשם) ו-`refreshAttempts + 1` **לפני** השליחה. אם ה-claim נכשל (תהליך אחר זכה, reconnect או disconnect) – 503 בלי לפנות ל-Atlassian |
| refresh ממתין, פחות מ-30 שניות מהניסיון הראשון | 503 בלי לפנות ל-Atlassian |
| refresh ממתין, 5 דקות ומעלה, או כבר 2 ניסיונות (`MAX_REFRESH_ATTEMPTS`) | `NEEDS_RECONNECT` בלי לפנות ל-Atlassian |
| הצלחה | `saveRefreshed` (שוב מותנה ב-`tokensEnc` הישן); אם בינתיים חוברו מחדש או נותקו – התוצאה נזרקת |
| `unknown_outcome` (timeout, רשת, 408, 5xx) | 503, ה-tokens נשמרים. ניסיון חוזר **אחד** ייתכן רק בבקשה מאוחרת יותר, בין 30 שניות ל-5 דקות מהניסיון הראשון. אחרי כן, או אחרי כישלון שני – `NEEDS_RECONNECT` |
| `rejected` (שגיאת OAuth מפורשת כמו `invalid_client`, או 429) | `releaseRefresh`: הניסיון לא נספר, החיבור נשאר `ACTIVE`, ותשובה 503 |
| `invalid_grant` או `invalid_response` (למשל תשובה בלי `refresh_token`) | `markNeedsReconnect` ו-409 `jira_reconnect_required` |
| tokens שלא מתפענחים (מפתח הוחלף) | `NEEDS_RECONNECT` |

**Concurrency:**
- בתוך תהליך: מפת `inFlight`, כך שעשר בקשות מקבילות שולחות refresh אחד (נבדק).
- בין תהליכים: ה-claim המותנה ב-DB; רק תהליך אחד זוכה (נבדק: *"concurrent requests in two processes"*).

**`withAccessToken`:** על 401 מ-Jira הוא מבצע `expireAccessToken` (רק אם ה-token השמור הוא עדיין אותו token). עם `retryOnUnauthorized` הוא מבצע refresh וניסיון חוזר אחד. 401 שני מוביל ל-`NEEDS_RECONNECT` ול-409 `jira_reconnect_required`. **כל** הקוראים בקוד הייצור (`JiraProjectsService`, ה-read וה-create ב-`JiraIssuesService`) מעבירים `retryOnUnauthorized: true`. הענף `false` (שמחזיר 503) נבדק רק ישירות ב-[jira-projects.e2e-spec.ts](../backend/test/jira-projects.e2e-spec.ts), ושם הבדיקה *"without the read retry (as for creating issues)"* – תיאור שכבר לא תואם את הקוד, כי יצירת issue כן מבצעת retry.

**כשל חלקי:** אם התהליך קורס אחרי ש-Atlassian ביצעה rotation אבל לפני `saveRefreshed`, ה-refresh token השמור כבר לא תקף. המקרה מטופל ע"י חלון ה-retry ואחריו `NEEDS_RECONNECT` (נבדק: *"a crash during the first attempt"*). אם `saveRefreshed` מחזיר `false` (reconnect או disconnect בינתיים), ה-tokens החדשים נזרקים והבקשה מקבלת 503.

### 6.8 Disconnect

`DELETE /api/jira/connection` מוחק את השורה (204 גם אם אין חיבור). **מגבלה:** ה-grant נשאר אצל Atlassian, כי Atlassian לא מתעדת endpoint לביטול. המשתמש צריך להסיר את ה-app תחת "Connected apps".

---

## 7. ניהול Findings

### 7.1 רכיבים ו-endpoints

| רכיב | קובץ |
|---|---|
| `findingInputSchema` | [finding.schema.ts](../backend/src/findings/finding.schema.ts) |
| מיפוי ל-Jira (summary, ADF, labels) | [finding-issue.ts](../backend/src/findings/finding-issue.ts) |
| `FindingsController` (UI) | [findings.controller.ts](../backend/src/findings/findings.controller.ts) |
| `ExternalFindingsController` | [external-findings.controller.ts](../backend/src/findings/external-findings.controller.ts) ([סעיף 9](#9-external-findings-api)) |
| `FindingsService` | [findings.service.ts](../backend/src/findings/findings.service.ts) |
| `FindingsRepository` | [findings.repository.ts](../backend/src/findings/findings.repository.ts) |
| `JiraIssuesService` | [jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts) |

| Method | Path | אימות | קלט | תשובה |
|---|---|---|---|---|
| GET | `/api/findings` | session | – | 200 `{ findings: RecentFinding[] }` (עד 10) |
| POST | `/api/findings` | session | `{ title, description, severity? }` | 201 `{ finding }` |

**Validation (`findingInputSchema`, ‏`strictObject`):**
- `title`: trim, ‏1–255, ‏`SINGLE_LINE` (אין control characters).
- `description`: trim, ‏1–10000, ‏`TEXT` (מותרים רק tab, ‏CR ו-LF).
- `severity`: `low` | `medium` | `high` | `critical`, ‏nullish.

**מיפוי ל-Jira:**
- summary = title.
- labels = `identityhub`, ועוד `severity-<x>` כשיש severity. שדה ה-Priority של Jira לא בשימוש.
- תיאור ב-ADF: פסקת "Severity: …" מודגשת, פסקאות לפי שורות ריקות, `hardBreak` לשבירת שורה בודדת, ובסוף footer נטוי "Reported via IdentityHub".
- כל התוכן הוא text nodes, ולכן markup או HTML של המשתמש מוצגים ולא מפורשים (נבדק: *"keeps markup and HTML as plain text"*).

### 7.2 זרימת היצירה וגבולות ה-transaction

`FindingsService.create(actor, input)`:
1. `id = randomUUID()`, נוצר **לפני** הקריאה ל-Jira.
2. `JiraIssuesService.create(organizationId, issue)`:
   - `requireUsable`; אם חסר אחד מ-`projectId`, ‏`projectKey`, ‏`projectName` או `issueTypeId` – 409 `jira_project_required`.
   - `siteOrigin(siteUrl)` חייב להיות URL של https; אחרת 502 `jira_request_failed`, לפני כל קריאה.
   - **קריאת metadata** (`issueTypeFields`, עד 5 עמודים של 200 שדות; רשימה ארוכה יותר נחשבת `invalid_response`), עם `retryOnUnauthorized`. מיפוי שגיאות: ‏403 ⟵ `jira_forbidden`; ‏404 או 4xx אחר (`not_found`/`rejected`) ⟵ 409 `jira_issue_type_unavailable`; ‏429, timeout או 5xx ⟵ 503 `jira_unavailable` (זו קריאה, ולכן ודאית); אחר ⟵ 502 `jira_request_failed`.
   - בדיקת השדות: summary, ‏description ו-labels חייבים להופיע ולהיות ניתנים ל-`set` (שדה שמופיע בלי רשימת `operations` נחשב ניתן להגדרה). אחרת 409 `jira_project_fields_unavailable` עם `fields`. שדה חובה בלי default שאינו ב-`FILLED_FIELDS` (`project`, ‏`issuetype`, ‏`summary`, ‏`description`, ‏`labels`, ‏`reporter`) מחזיר 409 `jira_project_requires_fields` עם `fields`.
   - `createIssue` דרך `withAccessToken` עם `retryOnUnauthorized`. **למה מותר retry רק על 401:** Jira עונה 401 לפני שהיא מעבדת משהו, ולכן הוא ודאי-בטוח.
   - ה-URL נבנה כ-`<stored site>/browse/<KEY>` ולא נלקח מתשובת Jira.
3. `FindingsRepository.create`: ‏**INSERT יחיד**, בלי transaction.

**אין atomicity בין Jira ל-DB.** הסדר "Jira קודם, DB אחר כך" נבחר משום ש-finding מקומי בלי issue היה מטעה, ואי אפשר להחזיק transaction של SQLite פתוח בזמן קריאת רשת. מה קורה בכל כישלון:

מיפוי שגיאות של ה-POST עצמו (`creationError` ב-[jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts)):

| מקרה | תוצאה | issue ב-Jira? | `Finding` ב-DB? |
|---|---|---|---|
| validation, ‏precondition או metadata (למעלה) | 400 / 409 / 403 / 502 / 503 | לא | לא |
| `HttpException` מטיפול ה-token (refresh נכשל, reconnect נדרש) | 503 `jira_unavailable` או 409 `jira_reconnect_required` | לא (ה-POST לא נשלח, או נשלח שוב רק אחרי 401) | לא |
| 401 גם אחרי refresh | 409 `jira_reconnect_required`, והחיבור מסומן `NEEDS_RECONNECT` | לא | לא |
| 403 | 403 `jira_forbidden` | לא | לא |
| 404, או 400 שמזכיר את השדה `issuetype` או `project` | 409 `jira_issue_type_unavailable` | לא | לא |
| 4xx אחר (`rejected`) | 502 `jira_issue_rejected` | לא | לא |
| 429 | 503 `jira_unavailable` | לא (לפי ההנחה שאצל Jira‏ 429 לא מעובד – **לא אומת**) | לא |
| timeout, רשת, ‏408, ‏5xx, או 2xx עם גוף פגום (`unknown_outcome`/`invalid_response`) | 502 `jira_issue_outcome_unknown` + `checkUrl` | **אולי** | לא |
| חריגה לא צפויה שאינה `JiraApiError` (באג) | 502 `jira_issue_outcome_unknown` | **אולי** | לא |
| ה-INSERT נכשל אחרי הצלחה ב-Jira | 500 `finding_not_saved` + `jiraIssue: { key, url }`; נרשם ב-log | **כן** | לא |

`checkUrl` הוא קישור JQL לחיפוש issues ב-site: ‏`project = "<projectId>" AND labels = identityhub ORDER BY created DESC`.

**אין ניסיון חוזר אוטומטי** לא ל-createIssue (למעט 401) ולא ל-INSERT, ו-issue שנוצר לא נמחק.

**הערות:**
- `Finding.createdAt` מקבל `@default(now())` ב-INSERT, כלומר הזמן שבו IdentityHub שמרה את ה-finding, אחרי אישור Jira.
- `@@unique([jiraCloudId, jiraIssueId])` הוא unique גלובלי (לא per-org). הפרה שלו (בלתי סבירה) תוביל ל-`finding_not_saved`.
- ה-`id` נוצר לפני הקריאה ל-Jira, אבל הוא **לא** נשלח ל-Jira (לא כ-label ולא כ-property). לכן אין דרך אוטומטית לקשר issue "יתום" ל-finding.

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

- `listRecent(organizationId)` מחזיר `[]` אם אין project נבחר. אחרת: `findRecent(org, cloudId, projectId)`, ממוין לפי `createdAt desc` ואחר כך `id`, ‏`take 10` (`RECENT_LIMIT`).
- **לא קורא ל-Jira** (נבדק: *"never calls Jira"*), ולכן אין עמודת status. issue שנמחק ב-Jira עדיין יוצג.
- מוצגים רק findings של ה-project **הנוכחי**. findings של projects קודמים נשמרים במסד, אבל לא מוצגים. אותו project id ב-site אחר נחשב project שונה.
- ה-index `(organizationId, createdAt)` משמש את השאילתה רק חלקית: היא מסננת גם לפי `jiraCloudId` ו-`jiraProjectId`, ואין index שכולל אותם. בהיקפים של take-home זה זניח.

### 7.4 ה-UI

ראו [סעיף 11](#11-ארכיטקטורת-frontend) ו[זרימה 12.5](#125-יצירת-finding-ב-ui). ‏`classifyFailure` ב-[finding-outcome.ts](../frontend/src/app/features/home/finding-outcome.ts) מסווג רק קודי שגיאה של השרת כ"ודאיים". כל דבר אחר – status 0, או 5xx בלי `errorCode` (למשל proxy) – נחשב **תוצאה לא ידועה**. זו הנחה שמרנית בכוונה.

---

## 8. API Keys

### 8.1 פורמט ואחסון

- הפורמט: `ihub_<id>_<secret>`. ‏`id` = ‏`randomBytes(8)` ב-hex (16 תווים, ‏`ApiKey.id` ב-DB, ציבורי). ‏`secret` = token אקראי של 43 תווים (32 בתים ב-base64url).
- ב-DB נשמר `hash` = ‏SHA-256 (base64url) של **המפתח כולו**. המפתח המלא מוחזר פעם אחת בלבד, בתשובת `POST`.
- ה-preview ברשימות הוא `ihub_<id>_…`.
- **למה SHA-256 ולא scrypt?** למפתח יש 256 bits של אנטרופיה, ולכן brute force לא רלוונטי ו-hash מהיר מספיק. ‏scrypt בכל בקשת API היה יקר בלי תועלת.

### 8.2 Endpoints (ניהול – session בלבד)

| Method | Path | קלט | תשובה | שגיאות |
|---|---|---|---|---|
| GET | `/api/api-keys` | – | `{ apiKeys: ApiKey[] }` (‏`createdAt desc`, ואז `id desc`); כל ה-keys של הארגון, כולל revoked, בלי paging בשרת | 401 |
| POST | `/api/api-keys` | `{ name }` (trim, ‏1–100, שורה אחת) | 201 `{ apiKey, key }` | 400, ‏401, ‏403 (CSRF) |
| DELETE | `/api/api-keys/:id` | `id` = 16 hex | 204 | 404 `api_key_not_found` (גם id פגום, key שכבר בוטל, או key של ארגון אחר) |

`ApiKey` ברשימה מכיל: `{ id, name, preview, createdAt, createdBy: { displayName }, revokedAt }`. אין `hash` ואין `key`.

**למה ניהול רק ב-session?** כך key שדלף לא יכול ליצור keys נוספים או לבטל keys אחרים.

### 8.3 אימות עם key

- [api-key.auth.ts](../backend/src/api-keys/api-key.auth.ts): ‏`ApiKeyAuth extends ApiKeyProvider`, עם prefix `ihub` ו-realm `identityhub-api`, ונרשם **אחרי** ה-session provider. הוא מאמת **רק** ב-routes שנושאים את ה-metadata `API_KEY_ROUTE`.
- [api-key-route.ts](../backend/src/api-keys/api-key-route.ts): ‏`ApiKeyOnly()` = ‏`SetMetadata` + ‏`Authenticate({ providers: [ApiKeyAuth] })`. ה-routes האלו **מסרבים ל-session cookie** (נבדק: *"the external endpoint refuses a session cookie"*), ו-keys לא עובדים בשום route אחר (*"ignores keys entirely on unmarked routes"*).
- `ApiKeyProvider.authenticate` (בספרייה): פירוק `Authorization: Bearer`, ‏`findKey(id)`, ‏`safeEqual(sha256(token), record.hash ?? NO_KEY)`. ל-id לא מוכר או revoked יש אותה עבודת hash והשוואה. **לא נמדד:** הבדלי זמן של שאילתת ה-DB עצמה (שורה קיימת מול לא קיימת). ה-id הוא חלק ציבורי של ה-key ממילא.
- תשובות 401:
  - header פגום, key בפורמט לא תקין, או key לא תקף/revoked: `WWW-Authenticate: Bearer realm="identityhub-api", error="invalid_token", error_description="..."` (למשל `invalid api key`).
  - בלי header, או token שלא מתחיל ב-`ihub_`: הבקשה נחשבת "בלי credentials" והתשובה 401 עם `Bearer realm="identityhub-api"`.
  - האפליקציה לא מגדירה `expiresAt` ל-keys, אף שהספרייה תומכת בזה.
- `findKey` מחזיר `null` אם `revokedAt` מוגדר, או אם `createdBy.organizationId !== key.organizationId`. ה-user וה-organization נטענים מחדש בכל בקשה, ולכן revoke נכנס לתוקף מיד.
- ה-actor הוא **יוצר ה-key**; כך נקבעים `createdByUserId` ו-`organizationId` של ה-finding.

### 8.4 Rate limit

[api-key-throttle.ts](../backend/src/api-keys/api-key-throttle.ts): ‏30 בקשות לדקה ל-key. ה-throttler נקרא `default` כדי שה-header הסטנדרטי `Retry-After` יישלח. ה-tracker הוא `key:<id>` (אף פעם לא ה-secret), ו-`ip:` כ-fallback. keys לא תקינים נדחים לפני הספירה, כי guard האימות רץ לפני ה-`ThrottlerGuard`.

### 8.5 Sequence: יצירה ושימוש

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

### 9.1 החוזה

```
POST /api/v1/findings
Authorization: Bearer ihub_<id>_<secret>
Content-Type: application/json
Idempotency-Key: <optional: ^[A-Za-z0-9._:-]{1,255}$>
```

- Body: זהה ל-UI (`findingInputSchema`). כל שדה נוסף, כולל `organizationId`, נדחה עם 400.
- הארגון, ה-project, ה-site וה-actor נגזרים **אך ורק** מה-key.
- הבקשה קוראת לאותו `FindingsService.create` שה-UI משתמש בו, ולכן כל השגיאות של [סעיף 7](#7-ניהול-findings) חלות גם כאן.
- סדר העיבוד: CSRF hook (בקשה בלי headers של דפדפן עוברת) ⟵ guard האימות הגלובלי (רק `ApiKeyAuth`, ‏401) ⟵ `ThrottlerGuard` ברמת ה-controller (‏429) ⟵ Zod על ה-body (‏400) ⟵ בדיקת `Idempotency-Key` בתוך ה-handler (400 `invalid_idempotency_key`) ⟵ claim ⟵ create. לכן body לא תקין נדחה לפני בדיקת ה-header, ושניהם לא נשמרים כ-idempotency.
- התשובה כוללת `Cache-Control: no-store`.

### 9.2 דוגמה

```bash
curl -i -X POST http://localhost:3000/api/v1/findings \
  -H "Authorization: Bearer $IDENTITYHUB_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: scan-2026-12-03-svc-deploy-prod" \
  -d '{"title":"Stale Service Account: svc-deploy-prod","description":"No sign-in for 180 days.","severity":"high"}'
```

**201 Created** (הערכים להמחשה):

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

**Replay** (אותו key ואותו body בתוך 24 שעות): אותו status ואותו body, ובנוסף `Idempotent-Replayed: true`. שום דבר לא נשלח ל-Jira.

**דוגמת שגיאה** (תוצאה לא ידועה):

```json
{
  "statusCode": 502,
  "message": "Jira did not confirm whether the issue was created",
  "errorCode": "jira_issue_outcome_unknown",
  "checkUrl": "https://your-site.atlassian.net/issues/?jql=project+%3D+%2210010%22+AND+labels+%3D+identityhub+ORDER+BY+created+DESC"
}
```

> ה-`checkUrl` נבנה ב-`checkUrl(site, projectId)` ב-[jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts) עם `URLSearchParams`, ולכן רווחים מקודדים כ-`+`. ה-project id בדוגמה להמחשה. ה-frontend בונה קישור זהה כ-fallback (`checkUrlFor` ב-[home.ts](../frontend/src/app/features/home/home.ts)).

### 9.3 טבלת שגיאות

שגיאות האפליקציה בפורמט `{ statusCode, message, errorCode, ... }`. שגיאות validation של `StandardSchemaValidationPipe` הן 400 בפורמט ברירת המחדל של Nest (`{ statusCode, message: [...], error: 'Bad Request' }`), **בלי** `errorCode`.

| Status | `errorCode` | משמעות | issue נוצר? |
|---|---|---|---|
| 400 | (validation) | body לא תקין | לא |
| 400 | `invalid_idempotency_key` | header לא תקין | לא |
| 401 | – | key חסר, פגום, לא מוכר או revoked | לא |
| 403 | `jira_forbidden` | לחשבון Atlassian אין הרשאה | לא |
| 409 | `jira_not_connected`, `jira_site_required`, `jira_project_required`, `jira_reconnect_required`, `jira_issue_type_unavailable`, `jira_project_fields_unavailable`, `jira_project_requires_fields` | ההגדרות של Jira בארגון דורשות טיפול | לא |
| 409 | `idempotency_request_in_progress` | בקשה עם אותו key עדיין רצה | לא (עדיין) |
| 422 | `idempotency_key_reused` | אותו `Idempotency-Key` עם body שונה | לא |
| 429 | – | יותר מ-30 בקשות לדקה ל-key (`Retry-After`) | לא |
| 500 | `finding_not_saved` (+ `jiraIssue`) | נוצר ב-Jira, לא נשמר מקומית | **כן** |
| 502 | `jira_request_failed` | תשובה לא צפויה בבדיקת metadata | לא |
| 502 | `jira_issue_rejected` | Jira דחתה | לא |
| 502 | `jira_issue_outcome_unknown` (+ `checkUrl`) | ייתכן שנוצר | **אולי** |
| 503 | `jira_not_configured`, `jira_unavailable` | אין קונפיגורציה, או Jira עמוסה או לא זמינה | לא |

### 9.4 Idempotency – המימוש

[idempotency.service.ts](../backend/src/findings/idempotency.service.ts), טבלת `IdempotencyKey`, ‏unique על `(apiKeyId, key)`:

- `requestHash` = ‏SHA-256 (hex) של `JSON.stringify([title, description, severity ?? null])` אחרי ה-trim של Zod. הקידוד כמערך מונע "הזזה" של טקסט בין שדות (נבדק). לכן שינוי של רווחים מסביב לטקסט לא נחשב body שונה.
- **claim** (עד 3 סבבים, ואז 409): `deleteMany` של הרשומות שפג תוקפן **של אותו `apiKeyId` בלבד** (ניקוי עצל; רשומות של keys שלא בשימוש לא מתנקות לעולם, אלא נמחקות ב-cascade רק אם ה-`ApiKey` עצמו נמחק – ו-revoke לא מוחק), ואחריו **INSERT**. ה-unique constraint הוא ה-lock: מבין בקשות מקבילות רק אחת מצליחה (נבדק: *"many parallel requests with one key: exactly one reaches Jira"*).
- **ב-P2002 (הרשומה קיימת):**
  - hash שונה ⟵ 422 `idempotency_key_reused`;
  - יש תשובה שמורה ⟵ replay;
  - בתהליך ובן פחות משתי דקות ⟵ 409 `idempotency_request_in_progress`;
  - בתהליך ו**ישן** (התהליך כנראה מת) ⟵ נשמרת התוצאה `jira_issue_outcome_unknown` ומוחזרת. לא שולחים ל-Jira, כי ייתכן שהבקשה הראשונה הגיעה.
- **אחרי ההרצה:**
  - הצלחה, `jira_issue_outcome_unknown` ו-`finding_not_saved` ⟵ `finish` (נשמרים ל-replay);
  - `HttpException` אחר (כישלון ודאי) ⟵ `release` (מחיקה), כך שה-key פנוי לניסיון חדש;
  - שגיאה שאינה HTTP ⟵ הרשומה נשארת "בתהליך", והופכת ל-unknown אחרי שתי דקות.
- TTL של 24 שעות; אחר כך ה-key פנוי מחדש.
- **replay של שגיאה:** תשובה שמורה (גם 502 או 500) מוחזרת עם ה-status וה-body השמורים ועם `Idempotent-Replayed: true`, ולא נזרקת כ-exception.
- **כשלים חלקיים (אין transaction בין הצעדים):**
  - `finish` נכשל אחרי הצלחה: הלקוח מקבל 201, אבל הרשומה נשארת "בתהליך". אחרי שתי דקות retry יקבל `jira_issue_outcome_unknown`, אף שה-issue וה-`Finding` קיימים. שמרני (בלי כפילות) אבל מטעה.
  - `release` נכשל אחרי כישלון ודאי: הרשומה נשארת "בתהליך" ואחרי שתי דקות הופכת ל-unknown, אף ששום דבר לא נוצר. הלקוח יצטרך key חדש.
  - שני הכשלים נרשמים ב-log בלבד.
  - ה-`IdempotencyKey` וה-`Finding` נכתבים בנפרד, ולכן לא ניתן לשחזר מה-DB באיזה finding הסתיימה בקשה מסוימת, אלא דרך ה-body השמור.
- **לא exactly-once:** אחרי unknown outcome, הלקוח צריך לבדוק ב-Jira ולשלוח עם key **חדש**.
- **למה לא `@nestjs/idempotency`?** **לא אומת** מהקוד למה לא נבחרה החבילה הרשמית. ההתנהגות הנדרשת (unknown outcome כתוצאה שמורה, stale ⟵ unknown, release רק לכישלון ודאי) ספציפית לדומיין הזה.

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

## 10. תכנון מסד הנתונים

### 10.1 ER diagram

ה-FKs המורכבים `(userId, organizationId) → User(id, organizationId)` לא ניתנים לביטוי מלא ב-Mermaid. הם מסומנים כאן כשני FK, ומפורטים בטבלה שאחרי הדיאגרמה.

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

### 10.2 מודלים, אילוצים ו-indexes

מקור: [schema.prisma](../backend/prisma/schema.prisma).

| Model | Unique | Indexes | FKs ו-`onDelete` | הערות |
|---|---|---|---|---|
| `Organization` | `slug` | – | – | ה-tenant |
| `User` | `email`; `(id, organizationId)` | `organizationId` | `organizationId → Organization` Restrict | ה-unique המורכב הוא היעד של כל ה-FKs המורכבים |
| `Session` | `id` (hash) | `userId`, `expiresAt` | `userId → User` Cascade | אין `organizationId` |
| `JiraOAuthAttempt` | `stateHash` | `sessionId`, `expiresAt`, `(userId, organizationId)` | `(userId, organizationId) → User` Cascade; `sessionId → Session` Cascade | logout מוחק את ה-attempts |
| `JiraConnection` | `organizationId`; `atlassianAccountId` | `(connectedByUserId, organizationId)` | `organizationId` Restrict; `(connectedByUserId, organizationId)` Restrict | חיבור אחד לארגון; חשבון Atlassian אחד לארגון |
| `Finding` | `(jiraCloudId, jiraIssueId)` | `(organizationId, createdAt)`, `(createdByUserId, organizationId)` | `organizationId` Restrict; `(createdByUserId, organizationId)` Restrict | snapshot של פרטי ה-project והקישור ברגע היצירה |
| `ApiKey` | `id` | `(organizationId, createdAt)`, `(createdByUserId, organizationId)` | `organizationId` Restrict; `(createdByUserId, organizationId)` Restrict | revoke הוא soft (`revokedAt`) |
| `IdempotencyKey` | `(apiKeyId, key)` | `(apiKeyId, expiresAt)` | `apiKeyId → ApiKey` Cascade | ה-unique משמש כ-lock |

**למה `Restrict` במקומות האלה?** כדי שמחיקה של ארגון או משתמש לא תמחק בשקט findings, keys או חיבור. נבדק: *"refuses to delete an organization that still has users"* ו-*"blocks deleting the organization or the connecting user"*. **השלכה:** משתמש עם API keys או findings לא יכול להימחק בלי טיפול ידני; אין workflow להסרת משתמשים (**מגבלה**).

**למה `Finding` שומר snapshot של ה-project?** כדי ש-recent tickets לא יצטרכו לקרוא ל-Jira, וכדי שהרשימה תישאר יציבה גם אם הבחירה בארגון תשתנה. המחיר: אם site ב-Jira ישנה את שמו, קישורים ישנים יצביעו לכתובת הישנה.

### 10.3 Migrations

| Migration | תוכן |
|---|---|
| `20261202204728_init` | `Organization`, `User` |
| `20261203072903_sessions` | `Session` |
| `20261203083515_jira_oauth` | `JiraOAuthAttempt`, `JiraConnection` |
| `20261203084051_jira_refresh_state` | מוסיפה את `refreshAttempts` (ברירת מחדל 0) ואת `connectedAt` ל-`JiraConnection` (‏`refreshStartedAt` כבר היה קיים). הגדרה מחדש של הטבלה (SQLite), עם `PRAGMA foreign_keys=OFF/ON` ו-`defer_foreign_keys` כפי ש-Prisma מייצרת |
| `20261203093146_jira_project` | `projectId`, ‏`projectKey`, ‏`projectName` ו-`issueTypeId` ב-`JiraConnection` (שדות ה-site – `cloudId`, ‏`siteName`, ‏`siteUrl` – קיימים מ-`jira_oauth`) |
| `20261203095252_finding` | `Finding` |
| `20261203103553_api_keys` | `ApiKey`, `IdempotencyKey` |

הן מוחלות ב-`prisma migrate deploy` (`npm run db:migrate`), ובבדיקות לכל קובץ e2e על DB זמני ([test-database.ts](../backend/test/helpers/test-database.ts)).

### 10.4 Concurrency ו-transactions

**עובדה:** קוד האפליקציה (`backend/src`) **לא קורא ל-`$transaction` בשום מקום** (נבדק ב-grep). גם `$executeRaw` לא בשימוש, וה-raw query היחיד הוא `SELECT 1` ב-health. **לא אומת:** האם ה-query engine של Prisma עוטף פעולה בודדת (למשל `upsert` או `create` עם `select` של relation) ב-transaction פנימי. זה לא משנה את הניתוח למטה, כי כל פעולה כזו היא statement לוגי אחד מבחינת האפליקציה.

`PrismaService` הוא client יחיד עם חיבור libsql יחיד לתהליך, כך שה-statements של בקשות מקבילות מתבצעים בזה אחר זה. **אבל** בין שני `await` של אותה בקשה יכולה להיכנס בקשה אחרת, ולכן רצף של כמה statements **אינו** אטומי.

#### דפוסים שמחליפים transactions

| דפוס | איפה | מה זה מבטיח |
|---|---|---|
| `deleteMany` מותנה עם `count === 1` | צריכת `JiraOAuthAttempt` | state חד-פעמי, אטומי |
| `updateMany` מותנה ב-`id`, ‏`organizationId` ו-`tokensEnc` (optimistic) | `claimRefresh` (גם `refreshAttempts` ו-`status`), `releaseRefresh`, `saveRefreshed`, `expireAccessToken`, `markNeedsReconnect` | refresh מקביל או reconnect באמצע לא דורסים token חדש יותר |
| `updateMany` מותנה ב-`cloudId` וב-`status` | `selectProject` | site שהוחלף בזמן הוולידציה מול Jira |
| `updateMany` מותנה ב-`revokedAt: null` | `ApiKeysService.revoke` | revoke כפול מחזיר 404 |
| `updateMany` מותנה ב-`responseStatus: null` | `IdempotencyService.finish` וה-stale handling | רק כותב אחד שומר תשובה |
| unique constraint ותפיסת P2002 | `IdempotencyKey` (lock), ‏`atlassianAccountId` (`account-in-use`) | זיהוי כפילות בלי check-then-insert |
| unique constraint בלי טיפול ב-P2002 | `User.email`, ‏`Finding(jiraCloudId, jiraIssueId)` | הגנה ברמת ה-DB בלבד; לאפליקציה אין route ליצירת משתמשים, והפרה ב-`Finding` תהפוך ל-`finding_not_saved` |

#### זרימות רב-שלביות: מה בטוח ומה יכול להיכשל חלקית

| זרימה | צעדים (כל אחד statement או קריאה נפרדים) | כשל חלקי אפשרי | השלכה |
|---|---|---|---|
| Login (`signIn`) | מחיקת ה-session הקודם ⟵ INSERT session ⟵ `deleteMany` של sessions שפג תוקפם | הקודם נמחק והחדש לא נוצר; או שה-INSERT הצליח והניקוי נכשל | במקרה הראשון המשתמש פשוט לא מחובר. במקרה השני הבקשה נכשלת (500) **ושורת session נשארת בלי שה-cookie נשלח**: יתומה ולא שמישה, נמחקת בניקוי עתידי. בטוח |
| OAuth start | `deleteMany` attempts ⟵ INSERT attempt | המחיקה הצליחה וה-INSERT נכשל | אין attempt; המשתמש מנסה שוב. בטוח |
| OAuth callback | צריכת attempt ⟵ Atlassian (‏2–3 קריאות) ⟵ `findUnique` ⟵ `upsert` | כשל אחרי הצריכה | `error`, וה-tokens שהונפקו אובדים ([6.4](#64-oauth-התחלה-ו-callback)). race בין `findUnique` ל-`upsert` עלול לשבש את בחירת ה-site וה-project |
| בחירת site | `findUnique` ⟵ בדיקה מול `sites` ⟵ `updateMany` | reconnect באמצע | site שכבר לא ב-grant ([6.5](#65-בחירת-site)) |
| בחירת project | `requireUsable` ⟵ Jira (‏2 קריאות) ⟵ `updateMany` מותנה | שינוי site או סטטוס באמצע | 409 `jira_connection_changed`, בלי כתיבה. בטוח |
| Refresh | `claimRefresh` ⟵ Atlassian ⟵ `saveRefreshed` | קריסה או אובדן תשובה אחרי ה-rotation | refresh token לא תקף; מטופל בחלון ה-retry ואחר כך `NEEDS_RECONNECT` ([6.7](#67-ניהול-tokens-ו-refresh)) |
| יצירת finding | `requireUsable` ⟵ Jira metadata ⟵ Jira POST ⟵ INSERT `Finding` | INSERT נכשל אחרי POST מוצלח | issue ב-Jira בלי `Finding` (‏`finding_not_saved`) |
| External API עם `Idempotency-Key` | `deleteMany` (expired) ⟵ INSERT claim ⟵ יצירת finding (כנ"ל) ⟵ `finish` או `release` | `finish` או `release` נכשלים | התשובה האמיתית לא נשמרת, ואחרי שתי דקות replay של unknown outcome ([9.4](#94-idempotency--המימוש)) |
| Revoke, ‏create API key, ‏disconnect, ‏logout | statement יחיד (logout: מחיקה עם cascade ל-attempts ברמת ה-DB) | – | אטומי |
| Seed | upserts נפרדים | עצירה באמצע | מצב חלקי; ההרצה החוזרת idempotent |

**למה אין transactions:** רוב הפעולות העסקיות כוללות קריאת רשת ל-Atlassian. ב-SQLite, transaction של כתיבה נועל את כל הקובץ, ו-transaction כזה במשך קריאה של עד 10 שניות היה חוסם את כל המערכת. הכתיבות המותנות מגנות על **ה-state המשותף** (tokens, ‏site, ‏project, ‏idempotency) מפני lost updates. **הן לא** נותנות atomicity לרצף צעדים. במקומות שבהם הרצף חוצה גבול רשת זו מגבלה מהותית (Jira ⟵ DB). במקומות האחרים (login, ‏OAuth start) ההשלכה של כשל חלקי קטנה, ו-transaction של DB בלבד היה אפשרי. **המלצה:** transaction עבור `saveConnected` (‏`findUnique` + `upsert`), ועבור בחירת ה-site, כדי לסגור את ה-races שתוארו.

### 10.5 Seed

[seed.ts](../backend/src/database/seed.ts): שני ארגונים (`acme`, `globex`) עם שני משתמשים בכל אחד. ה-seed מבצע upsert לפי slug ו-email (idempotent, נבדק), והסיסמה המשותפת היא `SEED_DEMO_PASSWORD`, שה-default המתועד שלה הוא סיסמת דמו ב-README. הוא מסרב לרוץ כאשר `NODE_ENV=production`.

---

## 11. ארכיטקטורת Frontend

### 11.1 מבנה ו-routes

[app.config.ts](../frontend/src/app/app.config.ts): ‏`provideRouter(routes)`, `provideHttpClient(withInterceptors([unauthorizedInterceptor]))`, `provideBrowserGlobalErrorListeners()`. אין state management library; המצב מוחזק ב-signals בתוך services וקומפוננטות.

| Path | Component | Title | Guards |
|---|---|---|---|
| `/login` | `Login` | Sign in · IdentityHub | `guestGuard` |
| `''` (shell) | `AppShell` | – | `canActivateChild: [authGuard]` |
| `/` | `Home` | Findings · IdentityHub | (מה-shell) |
| `/settings/jira` | `JiraSettings` | Jira connection · IdentityHub | (מה-shell) |
| `/settings/api-keys` | `ApiKeys` | API keys · IdentityHub | `canDeactivate: [confirmLeaveUnsavedKey]` |
| `**` | redirect ל-`''` | – | – |

### 11.2 שכבות

| שכבה | קבצים | אחריות |
|---|---|---|
| `core/auth` | [auth.service.ts](../frontend/src/app/core/auth/auth.service.ts), [auth.guards.ts](../frontend/src/app/core/auth/auth.guards.ts), [unauthorized.interceptor.ts](../frontend/src/app/core/auth/unauthorized.interceptor.ts) | שיקוף ה-session, guards, טיפול ב-401 גלובלי |
| `core/findings` | [findings.service.ts](../frontend/src/app/core/findings/findings.service.ts) | `recent()`, `create()` (לעולם לא retry) |
| `core/jira` | [jira.service.ts](../frontend/src/app/core/jira/jira.service.ts) | `startConnect()` מאמת שה-URL מתחיל ב-`https://auth.atlassian.com/`; ‏`EXTERNAL_NAVIGATION` (InjectionToken ניתן להחלפה בבדיקות) |
| `core/api-keys` | [api-keys.service.ts](../frontend/src/app/core/api-keys/api-keys.service.ts), [unsaved-key.ts](../frontend/src/app/core/api-keys/unsaved-key.ts) | ניהול keys; `UnsavedKey` מחזיק **רק את השם** של key שטרם אושרה שמירתו |
| `features/*` | `login`, `home`, `jira-settings`, `api-keys` | הדפים |
| `layout` | [app-shell.ts](../frontend/src/app/layout/app-shell.ts) | header, ניווט עם `aria-current`, logout (עם `unsavedKey.confirmLeave()` קודם) |
| `shared` | `short-date.pipe.ts` | פורמט תאריכים |
| `styles/` | tokens, base, components | design tokens ב-CSS variables; desktop-first עם התנהגות fluid בסיסית |

### 11.3 החלטות מרכזיות

- **Same-origin בלבד:** כל הקריאות הן ל-`/api/...` יחסי; ה-cookie נשלח אוטומטית. אין tokens ב-JS ואין `localStorage`.
- **Validation כפול:** [login-email.ts](../frontend/src/app/features/login/login-email.ts) ו-[finding-fields.ts](../frontend/src/app/features/home/finding-fields.ts) מעתיקים את ה-patterns של ה-backend (`SINGLE_LINE`, `TEXT`, `BACKEND_EMAIL_PATTERN`) כדי שהטופס יסביר שגיאות לפני שליחה. השרת נשאר הסמכות. **סיכון:** שכפול שעלול לסטות (**המלצה:** בדיקה משותפת או package משותף ל-schemas).
- **קישורים חיצוניים רק ב-https:** `httpsUrl()` ב-[finding-outcome.ts](../frontend/src/app/features/home/finding-outcome.ts) מסנן כל URL שאינו https לפני הצגה (`checkUrl`, `jiraIssue.url`).
- **Open redirect:** `safeReturnUrl()`.
- **הודעות OAuth:** `RESULT_NOTICES` ב-[jira-settings.ts](../frontend/src/app/features/jira-settings/jira-settings.ts) ממפה רק ערכי `result` ידועים (`Object.hasOwn`), ומנקה את ה-query מה-URL (`replaceUrl`).
- **Project picker:** ‏`PROJECT_BATCH` = 10, סינון מקומי (`matchesProject`), ו-"Search all of Jira" רק כש-`hasMore`. אפשר גם להקליד key ידנית.
- **Secret חד-פעמי:** ה-key המלא נשמר רק ב-signal של הקומפוננטה `ApiKeys` עד "I've saved this key". הגנה מפני עזיבה: route guard, ‏`beforeunload`, ו-confirm לפני logout. ‏`DestroyRef` מבצע `release()`.
- **נגישות:** ניהול focus אחרי פעולות (`afterNextRender`), `aria-current`, הודעות סטטוס, ו-skeleton בזמן טעינה.

---

## 12. זרימות משתמש מלאות

כל זרימה מפנה לסעיף שמפרט את המנגנון.

### 12.1 Login
1. המשתמש פותח `/`; ‏`authGuard` קורא ל-`ensureLoaded()` ⟵ `GET /api/auth/me` ⟵ 401 ⟵ redirect ל-`/login?returnUrl=/`.
2. `Login` מאמת email ו-password בצד הלקוח (`loginEmailValidator`, עד 1024 תווים).
3. `POST /api/auth/login`. בשרת: CSRF, throttle, ‏Zod, ‏`verifyCredentials` (scrypt), ‏`signIn` (session חדש, הישן נמחק), ‏`Set-Cookie` ([4.6](#46-sequence-login-ובקשה-מאומתת)).
4. הצלחה: `AuthService.state` מתעדכן, וניווט ל-`safeReturnUrl(returnUrl)`.
5. כישלון: `loginErrorMessage` – ‏401 "Invalid email or password", ‏429 "Too many sign-in attempts", ‏400, או שגיאה כללית.
- **Side effects:** שורת `Session` חדשה, ומחיקה של sessions שפג תוקפם המוחלט.

### 12.2 Logout
1. "Log out" ב-`AppShell` ⟵ `unsavedKey.confirmLeave()` (אם יש secret שלא נשמר – `window.confirm`).
2. `POST /api/auth/logout` ⟵ 204; ה-session וה-`JiraOAuthAttempt` שלו נמחקים (cascade); ה-cookie מתנקה.
3. `AuthService.clear()` רץ גם אם הבקשה נכשלה, וניווט ל-`/login`.

### 12.3 חיבור Jira
1. `/settings/jira` ⟵ `GET /api/jira/connection` ⟵ `NOT_CONNECTED` (או `NOT_CONFIGURED`, ואז מוצגת רק הודעה שהשרת לא מוגדר, בלי כפתור חיבור).
2. "Connect Jira" ⟵ `POST /api/jira/oauth/start` ⟵ `authorizeUrl` ⟵ בדיקת prefix ⟵ `EXTERNAL_NAVIGATION(url)`.
3. Consent אצל Atlassian ⟵ callback ⟵ צריכת attempt, ‏token exchange, sites, ‏accountId, ‏upsert ⟵ 302 ל-`/settings/jira?result=connected|choose-site|...` ([6.4](#64-oauth-התחלה-ו-callback)).
4. הדף מציג `RESULT_NOTICES[result]`, מנקה את ה-query וטוען את ה-connection.
5. אם `choose-site`: בחירה מ-`sites` ⟵ `PUT /api/jira/connection/site`.
- **Side effects:** `JiraConnection` (tokens מוצפנים), מחיקת ה-attempt. אין transaction.

### 12.4 בחירת project
1. פתיחת ה-picker ⟵ `GET /api/jira/projects` (עד 50, רק projects שאפשר ליצור בהם issues).
2. סינון מקומי והצגה של 10 בכל פעם; "Search all of Jira" ⟵ `GET /api/jira/projects?query=...`.
3. בחירה או הקלדת key ⟵ `PUT /api/jira/connection/project` ⟵ `getProject`, ‏`creatableIssueTypes`, ‏`pickIssueType`, ועדכון מותנה ([6.6](#66-בחירת-project)).
4. הצלחה: view מעודכן עם `project`. שגיאות דרך `actionErrorMessage`.
- **Side effects:** `projectId`, ‏`projectKey`, ‏`projectName` ו-`issueTypeId` ב-`JiraConnection`. הבחירה משותפת לכל הארגון.

### 12.5 יצירת finding ב-UI
1. `Home` טוען את ה-connection ואת ה-recent במקביל. אם אין project – ‏`notReady`, הכפתור מושבת עם הסבר (`submitHint`).
2. מילוי הטופס ⟵ `POST /api/findings` ([7.2](#72-זרימת-היצירה-וגבולות-ה-transaction)).
3. התוצאות:
   - **created:** קישור ל-issue, איפוס הטופס, רענון recent.
   - **failed** (ודאי): הודעה; הקלט נשמר לניסיון נוסף.
   - **unknown:** קישור `checkUrl`. הקלט נשמר, ושליחה חוזרת דורשת סימון "I checked Jira, and the issue was not created" ([12.12](#1212-תוצאת-jira-לא-ידועה)).
   - **not-saved:** ה-key והקישור של ה-issue, והודעה לא לשלוח שוב. הטופס מתאפס.

### 12.6 צפייה ב-recent tickets
1. `GET /api/findings` ⟵ עד 10 findings של הארגון ב-project הנבחר, מה-DB בלבד ([7.3](#73-recent-tickets)).
2. "Refresh" טוען מחדש. כישלון משאיר את הרשימה הקודמת, מסומנת כ-stale (`opacity`).
3. אין project ⟵ רשימה ריקה עם קישור להגדרות.

### 12.7 יצירת API key
1. `/settings/api-keys` ⟵ `GET /api/api-keys` (עמודים של 10, `PAGE_SIZE`).
2. שם ⟵ `POST /api/api-keys` ⟵ 201 `{ apiKey, key }` ([8.5](#85-sequence-יצירה-ושימוש)).
3. `newKey` מוצג בפאנל "one-time secret"; ‏`unsavedKey.hold(name)`; ה-focus עובר לכותרת. בזמן הזה לא ניתן ליצור key נוסף.

### 12.8 העתקה ואישור ה-secret
1. "Copy" ⟵ `navigator.clipboard.writeText` ⟵ "Copied" או הודעת כישלון (ואז העתקה ידנית מה-input).
2. "I've saved this key" ⟵ `newKey = null`, ‏`unsavedKey.release()`, וה-focus חוזר לשדה השם. ה-secret לא ניתן לשחזור – לא בשרת ולא בלקוח.
3. ניסיון לעזוב לפני האישור: route guard או confirm ב-logout (`window.confirm`), ו-`beforeunload` ברענון או בסגירת tab.

### 12.9 Revoke
1. "Revoke" ⟵ אישור inline (focus על "Cancel").
2. `DELETE /api/api-keys/:id` ⟵ `updateMany` מותנה ⟵ 204, או 404 אם כבר בוטל או שאינו קיים.
3. הודעה, טעינה מחדש של הרשימה; ה-key נשאר ברשימה עם `revokedAt`. נכנס לתוקף בבקשה הבאה ([8.3](#83-אימות-עם-key)).

### 12.10 Finding דרך ה-External API
1. הלקוח שולח `POST /api/v1/findings` עם Bearer key (ו-`Idempotency-Key`, מומלץ).
2. CSRF עובר (אין headers של דפדפן) ⟵ `ApiKeyAuth` ⟵ throttle (30 לדקה) ⟵ Zod ⟵ header ⟵ claim ⟵ `FindingsService.create` בשם יוצר ה-key ([9](#9-external-findings-api)).
3. 201 `{ finding }`; ה-finding מופיע ראשון ב-recent tickets של ה-UI (נבדק).

### 12.11 Replay אידמפוטנטי
1. בקשה ראשונה עם `Idempotency-Key: K` ⟵ claim ⟵ Jira ⟵ `finish` שומר status ו-body.
2. הלקוח לא קיבל את התשובה ושולח שוב את אותו body עם K ⟵ P2002 ⟵ אותו hash ⟵ replay עם `Idempotent-Replayed: true`. אין קריאה ל-Jira, ונוצר issue אחד (נבדק).
3. body שונה עם K ⟵ 422. בקשה מקבילה ⟵ 409. אחרי 24 שעות K פנוי.

### 12.12 תוצאת Jira לא ידועה
1. `createIssue` מקבל timeout, 5xx, 408 או 2xx פגום ⟵ `JiraApiError('unknown_outcome')` ⟵ 502 `jira_issue_outcome_unknown` עם `checkUrl`. אין retry ואין `Finding`.
2. **UI:** הודעה עם קישור לחיפוש ה-issues של IdentityHub ב-project. הקלט נשמר, ושליחה חוזרת דורשת אישור מפורש. זו **תזכורת** ולא מניעת כפילויות.
3. **API עם K:** התוצאה נשמרת; כל retry עם K מקבל אותה שוב ולא נשלח ל-Jira. הלקוח בודק ב-Jira, ואם ה-issue לא נוצר – שולח עם K **חדש**.
4. **API בלי K:** כל retry הוא ניסיון חדש, ועלול ליצור כפילות.
5. **תהליך שמת באמצע:** רשומה "בתהליך" שגילה מעל שתי דקות הופכת ל-unknown ([9.4](#94-idempotency--המימוש)).

---

## 13. ארכיטקטורת אבטחה

לכל מנגנון: האיום, איך הוא מטופל, איפה בקוד, אילו בדיקות מכסות אותו, ומה המגבלות.

### 13.1 סיסמאות
- **איום:** גניבת DB ופיצוח offline; user enumeration דרך תזמון.
- **איך:** scrypt עם N=2^17, r=8, p=1 (פרמטרי OWASP), ‏salt אקראי, ‏`timingSafeEqual` ונרמול NFC. משתמש לא קיים נבדק מול dummy hash, ותשובת 401 זהה.
- **איפה:** [password.ts](../backend/src/common/crypto/password.ts), [auth.service.ts](../backend/src/auth/auth.service.ts).
- **בדיקות:** [password.spec.ts](../backend/src/common/crypto/password.spec.ts), [auth.service.spec.ts](../backend/src/auth/auth.service.spec.ts) (*"still runs a full scrypt check for an unknown email"*), ‏[auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts) (*"answers a wrong password and an unknown email identically"*).
- **מגבלות:** אין מדיניות סיסמאות, אין MFA, אין reset. כל hash צורך כ-128 MiB זיכרון (`maxmem` מוגדר ל-256 MiB), ולכן login מקבילי רב צורך משאבים (ה-throttle מגביל את זה רק per-IP).

### 13.2 Sessions
- **איום:** גניבת cookie, fixation, session שלא פג.
- **איך:** token אקראי בן 256 bits, רק ה-hash ב-DB, ‏`HttpOnly`, ‏`SameSite=Lax`, ‏`__Host-` ו-`Secure` ב-https, ‏idle של 2 שעות ותפוגה מוחלטת של 12 שעות, ורוטציה ב-login.
- **איפה:** [app.module.ts](../backend/src/app.module.ts), [prisma-session.store.ts](../backend/src/auth/prisma-session.store.ts), הספרייה `@nestjs/authentication`.
- **בדיקות:** [auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts), [auth-https.e2e-spec.ts](../backend/test/auth-https.e2e-spec.ts), [session-store.e2e-spec.ts](../backend/test/session-store.e2e-spec.ts) (חוזה ה-store של הספרייה).
- **מגבלות:**
  - ה-`Secure` וה-`__Host-` תלויים **רק** ב-`APP_URL`. פריסה ב-https עם `APP_URL` שהוגדר בטעות כ-http תשלח cookie בלי `Secure` ובלי HSTS. אין בדיקה שמונעת זאת ב-production.
  - sessions שפגו מ-idle נשארים ב-DB עד ה-`expiresAt` (‏12 שעות) ועד login נוסף שמנקה.
  - אין "logout מכל המכשירים" ב-UI, אף שה-store מממש `deleteUserSessions`. החלפת סיסמה לא קיימת, ולכן גם אין ביטול sessions בעקבותיה.
  - **לא אומת:** בדיקת `NODE_ENV=production` של הספרייה עבור stores – לא רלוונטית כאן, כי יש store ב-DB.

### 13.3 CSRF
- **איום:** אתר זר שמפעיל פעולה בשם משתמש מחובר (כולל login CSRF).
- **איך:** `app.enableCsrfProtection()`, ‏`CrossOriginProtection` של Nest 12, שמשחזר את `net/http.CrossOriginProtection` של Go:
  - `GET`, ‏`HEAD` ו-`OPTIONS` מותרים תמיד;
  - עם `Sec-Fetch-Site`, רק `same-origin` או `none` עוברים;
  - בלי `Sec-Fetch-Site` ובלי `Origin` – הבקשה עוברת (לקוחות שאינם דפדפן);
  - אחרת `Origin` חייב להתאים ל-Host.

  בנוסף: `SameSite=Lax`, ‏`SessionCookieProvider` שמתעלם מה-cookie בבקשה cross-origin שמשנה מצב, ו-`signIn` שדוחה login cross-origin.
- **איפה:** [setup-app.ts](../backend/src/setup-app.ts); ‏`node_modules/@nestjs/core/security/cross-origin-protection.js`.
- **בדיקות:** CSRF ב-auth, ‏jira-oauth (*"403 from another site"*, *"a cross-site DELETE is refused"*), findings (*"403 for a cross-site request"*), api-keys.
- **שכבה שנייה (בספרייה):** `SessionService.tokenFrom` מתעלם מה-cookie בכל write cross-origin, ו-`SignInService.refuseCrossOrigin` דוחה login cross-origin. שתיהן משתמשות ב-`isCrossOriginWrite`, שמממש את אותו אלגוריתם. לא מוגדרים `trustedOrigins` (לא ב-Nest ולא בספרייה), ולכן ב-dev ה-UI ב-4200 עובד רק דרך ה-proxy: מבחינת הדפדפן הבקשות ל-`/api` הן same-origin (`Sec-Fetch-Site: same-origin`). origin נוסף (למשל frontend בדומיין אחר) ייחסם בכל write.
- **מגבלות:** בקשה בלי headers של דפדפן עוברת (by design); עליה מגן הצורך ב-cookie או ב-Bearer. ההגנה מניחה דפדפנים שמחזירים `Sec-Fetch-Site` או `Origin`. **חשוב לזכור:** state-changing routes חייבים להיות non-GET. ה-callback הוא GET, ולכן הוא מוגן ע"י ה-state ולא ע"י בדיקת CSRF.

### 13.4 Rate limiting
- **איום:** ניחוש סיסמאות; עומס על Jira דרך API keys.
- **איך:** login – ‏10 לדקה ל-IP ו-5 ל-15 דקות ל-email+IP; ‏API key – ‏30 לדקה ל-key.
- **איפה:** [login-throttle.ts](../backend/src/auth/login-throttle.ts), [api-key-throttle.ts](../backend/src/api-keys/api-key-throttle.ts), ‏`@UseGuards(ThrottlerGuard)` על ה-routes.
- **בדיקות:** [login-throttle.e2e-spec.ts](../backend/test/login-throttle.e2e-spec.ts), *rate limit* ב-[api-keys.e2e-spec.ts](../backend/test/api-keys.e2e-spec.ts).
- **מגבלות:**
  - in-memory ו-per-process.
  - ב-login נספרות גם הצלחות ([4.5](#45-rate-limiting-של-login)).
  - אין rate limit לשום route אחר: `oauth/start`, חיפוש projects (כל קריאה פונה ל-Jira), יצירת API keys ו-`POST /api/findings` מה-UI (כל קריאה יוצרת issue).
  - `trust proxy` כבוי.
  - אין תקרה לארגון.

### 13.5 Multi-tenancy
ראו [סעיף 5](#5-multi-tenancy-ובידוד-נתונים).

### 13.6 OAuth
- **איום:** CSRF על ה-callback, הזרקת code, replay, חיבור grant לארגון הלא נכון, open redirect.
- **איך:** state אקראי, שמור כ-hash, חד-פעמי (`deleteMany`, `count === 1`), קשור ל-session, משתמש וארגון, ותקף 10 דקות. ה-callback דורש session. ‏`redirect_uri` נגזר מ-`APP_URL` ולא מהבקשה. ה-redirect בסוף הוא תמיד ל-`frontendOrigin` (`FRONTEND_URL` או `APP_URL`). ה-client secret נשלח רק ב-body לבקשה ל-`auth.atlassian.com`. ‏`redirect: 'error'` ב-fetch.
- **איפה:** [jira-oauth.service.ts](../backend/src/jira/jira-oauth.service.ts), [atlassian-oauth.client.ts](../backend/src/jira/atlassian-oauth.client.ts), [jira-oauth.config.ts](../backend/src/jira/jira-oauth.config.ts).
- **בדיקות:** [jira-oauth.e2e-spec.ts](../backend/test/jira-oauth.e2e-spec.ts), [atlassian-oauth.client.spec.ts](../backend/src/jira/atlassian-oauth.client.spec.ts).
- **מגבלות:** אין PKCE. **לא אומת** אם Atlassian 3LO תומכת בו עבור confidential clients. ההגנה כאן היא ה-state הקשור ל-session.

### 13.7 Tokens של Jira at rest
- **איום:** דליפת DB או backup; העברת tokens בין ארגונים.
- **איך:** AES-256-GCM עם IV אקראי בן 12 בתים, tag בן 16 בתים, ו-AAD לפי ארגון. מפתח בן 32 בתים מ-`JIRA_TOKEN_ENCRYPTION_KEY`, שנבדק באורך ב-env schema. כל כשל מוביל ל-`TokenDecryptionError` בלי פרטים.
- **איפה:** [token-cipher.ts](../backend/src/common/crypto/token-cipher.ts), [jira-token.codec.ts](../backend/src/jira/jira-token.codec.ts).
- **בדיקות:** [token-cipher.spec.ts](../backend/src/common/crypto/token-cipher.spec.ts); *"unreadable stored tokens"* ב-[jira-token.e2e-spec.ts](../backend/test/jira-token.e2e-spec.ts).
- **מגבלות:** אין key rotation. החלפת המפתח מחייבת reconnect לכל הארגונים. המפתח נמצא ב-env ולא ב-KMS.

### 13.8 SSRF ו-URL injection
- **איום:** גרימה לשרת לשלוח token ל-host זר, או path traversal ב-API של Jira.
- **איך:**
  - hosts קבועים בקוד (`auth.atlassian.com`, `api.atlassian.com`);
  - `cloudId` רק מתוך ה-grant;
  - בדיקת path segments (`.`, `..`, `/`, `?`, `#`, `%2E%2E` נדחים) והצפנת ה-key כ-segment יחיד;
  - site URLs מנורמלים ל-origin https;
  - קישור ה-issue נבנה מה-site השמור.
- **איפה:** [jira-api.client.ts](../backend/src/jira/jira-api.client.ts), [atlassian-oauth.client.ts](../backend/src/jira/atlassian-oauth.client.ts), [jira-issues.service.ts](../backend/src/jira/jira-issues.service.ts).
- **בדיקות:** [jira-api.client.spec.ts](../backend/src/jira/jira-api.client.spec.ts) (*"refuses unusable stored ids without a request"* ועוד).

### 13.9 API keys
ראו [סעיף 8](#8-api-keys). עיקרי האבטחה:
- רק hash נשמר, ‏256 bits של אנטרופיה;
- השוואה timing-safe, ו-id לא מוכר עובר אותה עבודה;
- revoke מיידי;
- keys עובדים רק ב-route אחד;
- ניהול רק ב-session;
- ה-tracker לא כולל את ה-secret.

**מגבלות:** אין תפוגה, אין scopes ואין "last used".

### 13.10 Injection ו-output encoding
- **SQL:** כל הגישה דרך Prisma (parameterized). ה-raw query היחיד הוא `SELECT 1` ב-health.
- **Jira:** התוכן נשלח כ-ADF text nodes ולא כ-wiki markup.
- **Frontend:** Angular escaping כברירת מחדל; ‏`httpsUrl` מסנן links.
- **Validation:** ‏Zod strict, ובלי control characters ב-title.

### 13.11 Security headers ו-static
`useSecurityHeaders` (Helmet 8 defaults, כולל CSP). HSTS ו-`upgrade-insecure-requests` רק ב-https. נבדק ב-[auth.e2e-spec.ts](../backend/test/auth.e2e-spec.ts) וב-[auth-https.e2e-spec.ts](../backend/test/auth-https.e2e-spec.ts). ‏route לא מוכר תחת `/api` מחזיר JSON 404 ולא את ה-SPA ([app.e2e-spec.ts](../backend/test/app.e2e-spec.ts)).

### 13.12 סודות ו-logging
- `.env` ב-`.gitignore`; ‏`.env.example` בלי ערכים.
- ה-env schema לא מדפיס ערכים שנדחו (נבדק: *"never puts a rejected secret into the startup error"*).
- הודעות שגיאה ב-[jira.errors.ts](../backend/src/jira/jira.errors.ts) קבועות; `errorSummary` מצמצם שגיאות ללוג.
- בכל e2e רלוונטי יש בדיקה "logs no tokens, secrets or finding text (runs last)".
- health מחזיר body גנרי.
- **מגבלה:** אין structured logging ואין audit log (מי חיבר, מי ביטל key).

---

## 14. אסטרטגיית בדיקות

### 14.1 מבנה

| רמה | מיקום | Runner | מה נבדק |
|---|---|---|---|
| Backend unit | `backend/src/**/*.spec.ts` (15 קבצים) | Jest + ts-jest | crypto, ‏env schema, ‏paths, ‏clients של Atlassian ו-Jira (עם `fetch` מדומה), ‏`finding-issue`, ‏`FindingsService`, ‏`requestHash`, ‏throttle keys, ‏`ApiKeyAuth`, ‏health |
| Backend e2e | `backend/test/*.e2e-spec.ts` (14 קבצים) | Jest + Supertest | האפליקציה המלאה (`AppModule` + `setupApp`) מול SQLite אמיתי עם migrations אמיתיים |
| Frontend unit | `frontend/src/**/*.spec.ts` (17 קבצים) | Vitest דרך `ng test` | services, guards, interceptor, קומפוננטות, `classifyFailure`, validators, ‏`UnsavedKey` |

### 14.2 תשתית ה-e2e
- [test-database.ts](../backend/test/helpers/test-database.ts): DB זמני לכל קובץ (`mkdtemp`) עם `prisma migrate deploy` אמיתי. ‏Jest מריץ קבצים במקביל, ולכן אין DB משותף.
- [test-app.ts](../backend/test/helpers/test-app.ts) (`createTestApp`):
  - מגדיר env **לפני** import של `AppModule`;
  - מאפס תמיד את משתני `JIRA_*`, כך ש-`backend/.env` אמיתי של מפתח לא ידלוף לבדיקה;
  - מחליף את `ThrottlerStorage` ב-storage שניתן לאפס;
  - מריץ `setupApp` (כמו `main.ts`) ו-seed;
  - מאפשר `override` של providers (Atlassian clients, ‏`Clock`).
- [fake-atlassian.ts](../backend/test/helpers/fake-atlassian.ts): fakes ל-`AtlassianOAuthClient` ול-`JiraApiClient` עם התנהגויות ניתנות לתכנות (`ok`, ‏`timeout`, ‏`server-error`, ‏`invalid_grant` ...). **שום בדיקה לא פונה ל-Atlassian.**
- `Clock` הניתן להזרקה ([clock.ts](../backend/src/common/clock.ts)) מאפשר לבדוק idle timeout, ‏TTL של 10 דקות, חלון retry של 30 שניות עד 5 דקות, ‏stale של שתי דקות ו-TTL של 24 שעות, בלי `sleep`.

### 14.3 כיסוי לפי נושא

| נושא | בדיקות בולטות |
|---|---|
| בידוד tenants | ראו [5.8](#58-בדיקות-הבידוד-הקיימות) |
| Concurrency | ‏10 refreshes מקבילים ⟵ אחד; שני "תהליכים" ⟵ retry אחד; claims מקבילים של idempotency ⟵ issue אחד; insert מקבילי של email ⟵ אחד מנצח |
| Crash recovery | *"a crash during the first attempt"*, *"a crash during the retry"*, *"a claim left in progress"* |
| סיווג שגיאות | `it.each([408, 500, 502, 503, 504])` ב-jira-token; סיווג OAuth ב-atlassian-oauth.client.spec |
| אי-דליפת סודות | בדיקות "logs no ..." בסוף כל suite רלוונטי |
| Frontend | `classifyFailure` לכל `errorCode`; ‏`safeReturnUrl`; בדיקת prefix ב-`startConnect`; זרימת ה-secret החד-פעמי |

### 14.4 פערים
- אין בדיקות e2e של דפדפן (Playwright או Cypress) ל-UI המלא. בדיקות ויזואליות נעשו ידנית או בסקריפטים זמניים במהלך הפיתוח, ואינן חלק מהמאגר.
- אין בדיקת אינטגרציה מול Atlassian אמיתי. ההתנהגות של Atlassian (rotation, ‏leeway, ‏`/myself` ב-multi-site) מבוססת על תיעוד ולא על בדיקה אוטומטית.
- אין בדיקות עומס, ואין בדיקה של כמה instances עם DB משותף, מעבר לסימולציה של שני תהליכים ב-jira-token.
- לא נמדד code coverage. **לא אומת** אם קיים סף coverage.
- הבדיקות **לא הורצו** כחלק מכתיבת מסמך זה.

הרצה: `npm test` מהשורש (backend unit, ‏backend e2e, ‏frontend). ‏`npm run lint` מריץ oxlint ו-typecheck של ה-backend.

---

## 15. קונפיגורציה והרצה

### 15.1 משתני סביבה

מקור: [env.schema.ts](../backend/src/config/env.schema.ts), [.env.example](../backend/.env.example). ה-backend קורא תמיד את `backend/.env` (נתיב מוחלט, [paths.ts](../backend/src/config/paths.ts)); משתני סביבה של ה-shell גוברים. ערך ריק (`KEY=`) נחשב לא מוגדר.

| משתנה | Default | חובה | תיאור |
|---|---|---|---|
| `NODE_ENV` | `development` | לא | `development` / `test` / `production`; ה-seed מסרב ב-production. הקוד לא מחליף התנהגות אבטחה לפי `NODE_ENV`; ‏`Secure` ו-HSTS נקבעים רק לפי `APP_URL` |
| `PORT` | `3000` | לא | פורט ה-API וה-UI הבנוי |
| `APP_URL` | `http://localhost:3000` | לא | ה-origin הציבורי; קובע `Secure`, ‏HSTS ואת ה-OAuth callback |
| `DATABASE_URL` | `file:./prisma/dev.db` | לא | חייב להתחיל ב-`file:`; נתיב יחסי מתפרש יחסית ל-`backend/` |
| `SESSION_ABSOLUTE_TTL` | `12h` | לא | פורמט `30m` / `2h` / `1d` |
| `SESSION_IDLE_TTL` | `2h` | לא | כנ"ל |
| `FRONTEND_URL` | ה-origin של `APP_URL` | לא | origin בלבד; לאן ה-callback מפנה. ‏`.env.development` מגדיר `http://localhost:4200` |
| `JIRA_CLIENT_ID` | – | כל השלושה או אף אחד | OAuth app של Atlassian |
| `JIRA_CLIENT_SECRET` | – | כנ"ל | **סוד**: רק ב-`backend/.env` |
| `JIRA_TOKEN_ENCRYPTION_KEY` | – | כנ"ל | 32 בתים ב-base64 (`openssl rand -base64 32`). **סוד**; החלפתו מחייבת reconnect |
| `SEED_DEMO_PASSWORD` | ה-default המתועד ב-README | לא | ל-seed בלבד, לפחות 12 תווים |

הגדרה חלקית של `JIRA_*` עוצרת את האפליקציה בעלייה, עם רשימת המשתנים החסרים בלי ערכים.

### 15.2 הרצה

```bash
npm run setup   # install (root, backend, frontend), build, db:migrate, db:seed
npm start       # http://localhost:3000 – API + built UI
npm run dev     # backend (watch) + Angular dev server http://localhost:4200 (proxy /api → 3000)
npm test        # backend unit + e2e + frontend unit
npm run lint    # oxlint + typecheck (backend)
```

- בלי `backend/.env` האפליקציה רצה עם defaults ובלי Jira (`NOT_CONFIGURED`). ‏[jira-not-configured.e2e-spec.ts](../backend/test/jira-not-configured.e2e-spec.ts) בודק שהכל מתנהג נכון.
- ל-Jira צריך OAuth 2.0 (3LO) app ב-Atlassian developer console, עם callback `http://localhost:3000/api/jira/oauth/callback` וה-scopes שב-[6.1](#61-רכיבים) (פירוט ב-[README.md](../README.md)).
- משתמשי הדמו: `alice@acme.test`, ‏`bob@acme.test` (Acme Corp); ‏`carol@globex.test`, ‏`dave@globex.test` (Globex Inc). הסיסמה מתועדת ב-README.
- Health: ‏`GET /api/health` מחזיר 200 `{ status: 'ok', database: 'up' }`, או 503 עם body גנרי. ‏`@Public()`.
- אם ה-build של ה-frontend חסר, `main.ts` מתריע ומגיש רק את ה-API.

---

## 16. מגבלות ושיפורים עתידיים

### 16.1 אבטחה
| מגבלה | המלצה |
|---|---|
| אין roles; כל משתמש מנהל Jira ו-keys | `@nestjs/authorization` עם policies (admin או member) |
| API keys בלי תפוגה, scopes או last-used | `expiresAt`, ‏scopes, ‏`lastUsedAt`, ותזכורות לרוטציה |
| Key ממשיך לעבוד אחרי שהיוצר עזב; אין מחיקת משתמשים | workflow להשבתת משתמש שמבטל את ה-keys שלו |
| אין MFA, ‏password reset או מדיניות סיסמאות | TOTP (קיים בספרייה), reset דרך email |
| מפתח ההצפנה ב-env, בלי rotation | KMS או envelope encryption עם key id בפורמט (`v1` כבר מאפשר versioning) |
| אין audit log | טבלת audit לפעולות רגישות |
| אין RLS; הבידוד תלוי בקוד | Prisma extension שמחייב `organizationId`, או PostgreSQL עם RLS |
| אכיפת FKs ב-SQLite תלויה בברירת המחדל של ה-binary של `libsql` | בדיקת `PRAGMA foreign_keys` בעלייה, או הפעלה מפורשת |
| `Secure` ו-HSTS נגזרים רק מ-`APP_URL` | כשל בעלייה כש-`NODE_ENV=production` ו-`APP_URL` אינו https |
| אין rate limit מחוץ ל-login ול-external API | throttler גלובלי בסיסי per-user ל-routes של session |
| Disconnect לא מבטל את ה-grant ב-Atlassian | הנחיה ב-UI; לעקוב אחר API ביטול אם יתווסף |

### 16.2 סקלביליות ותפעול
| מגבלה | המלצה |
|---|---|
| SQLite וכתיבה יחידה | PostgreSQL (שינוי provider ו-adapter ב-Prisma) |
| Throttling ו-`inFlight` in-memory | Redis storage ל-`@nestjs/throttler`; ה-claim ב-DB כבר מגן על refresh בין instances |
| `trust proxy` כבוי | הגדרה מפורשת מאחורי load balancer |
| ניקוי עצל של sessions, attempts ו-idempotency | job מתוזמן (`@nestjs/schedule` עם `@nestjs/locks`) |
| אין structured logs, ‏metrics או tracing | `@nestjs/observe` או OpenTelemetry |
| אין backoff ב-`invalid_client` חוזר | circuit breaker (`@nestjs/resilience`) |

### 16.3 עקביות נתונים ואמינות
| מגבלה | המלצה |
|---|---|
| Jira ו-DB לא אטומיים (`finding_not_saved`) | outbox או רשומת "pending" לפני הקריאה ל-Jira, ו-reconciliation לפי label או property |
| Unknown outcome דורש בדיקה ידנית | reconciliation אוטומטי: חיפוש JQL לפי מזהה ייחודי (למשל issue property או label עם ה-`Finding.id` שנוצר מראש) |
| ב-UI אין idempotency (שני tabs ⟵ שני issues) | `Idempotency-Key` גם ב-UI (נוצר בלקוח לכל טופס) |
| כשל של `finish` או `release` ב-idempotency הופך תשובה ידועה ל-"unknown" אחרי שתי דקות | retry פנימי קצר לכתיבה, או רישום ה-`Finding.id` ברשומת ה-idempotency |
| race ב-`saveConnected` וב-`selectSite` (קריאה ואחריה כתיבה) | transaction של DB בלבד (ללא רשת) סביב שני ה-statements |
| ניקוי עצל בלבד: `Session` (רק ב-login), `JiraOAuthAttempt` (רק ב-start), `IdempotencyKey` (רק לאותו key) | job מתוזמן |
| Recent tickets לא משקפים status או מחיקה ב-Jira | sync תקופתי או webhooks של Jira |
| rename של site שובר קישורים ישנים | לבנות את הקישור מה-site הנוכחי בזמן התצוגה |

### 16.4 מוצר ו-UX
- שדות חובה מותאמים (custom fields) לא נתמכים. **המלצה:** מיפוי שדות per-project.
- ה-picker מציג עד 50 projects לכל חיפוש.
- אין paging ב-recent tickets ואין צפייה בהיסטוריה של projects קודמים.
- ה-bonus (NHI blog digest) לא מומש.
- Desktop-first: אין UI ייעודי למובייל.

### 16.5 בדיקות
- להוסיף e2e של דפדפן (Playwright) לזרימות 12.1–12.9.
- contract tests מול Atlassian sandbox.
- בדיקה שמשווה אוטומטית את ה-patterns המשוכפלים בין frontend ל-backend.

---

## 17. הכנה לראיון

### 17.1 עשר החלטות ארכיטקטורה וה-tradeoffs שלהן

1. **Sessions בצד השרת ולא JWT.** ‏revoke מיידי, ‏logout אמיתי, ושינויי משתמש או ארגון משפיעים מיד. המחיר: קריאת DB בכל בקשה (join ל-User ול-Organization) ו-state בשרת. ל-SPA באותו origin זו הבחירה הנכונה.
2. **Same-origin (השרת מגיש את ה-SPA, ‏proxy ב-dev).** מאפשר `SameSite=Lax` ו-HttpOnly בלי CORS ובלי tokens ב-JS. המחיר: צימוד deployment בין frontend ל-backend.
3. **בידוד tenant בקוד, ו-composite FKs ב-DB.** אין RLS ב-SQLite, ולכן ה-DB אוכף לפחות שהיוצר שייך לאותו ארגון. המחיר: משמעת בכל query חדש.
4. **בלי transactions; כתיבות מותנות במשפט אחד.** אף נעילה לא מוחזקת בזמן קריאת רשת, ו-lost updates על state משותף (tokens, ‏project, ‏idempotency) מזוהים דרך `count`. המחיר: הקוד מורכב יותר לקריאה, ואין atomicity לרצף צעדים. זה כולל `finding_not_saved` (שחוצה רשת, ולכן transaction לא היה עוזר), וגם races קטנים ב-`saveConnected` וב-`selectSite`, שבהם transaction של DB **היה** אפשרי ([10.4](#104-concurrency-ו-transactions)).
5. **Jira קודם, DB אחר כך.** אין findings "רפאים" בלי issue. המחיר: issue ב-Jira בלי רשומה מקומית במקרה נדיר, מטופל בגלוי (500 עם ה-key).
6. **הפרדה מפורשת בין "ודאי" ל"לא ידוע" ובלי retries אוטומטיים.** ‏at-most-once מול Jira: עדיף שהמשתמש יבדוק מאשר ליצור כפילויות בשקט. המחיר: חוויית משתמש פחות "חלקה".
7. **Refresh שמור: claim לפני שליחה, retry אחד בחלון של 30 שניות עד 5 דקות.** מגן מפני ביטול ה-grant בגלל refresh token rotation. המחיר: במקרים נדירים נדרש reconnect ידני.
8. **AES-GCM עם AAD לפי ארגון.** קשירה קריפטוגרפית של ה-tokens לארגון, לא רק סינון ב-query. המחיר: אין rotation של המפתח.
9. **API keys: SHA-256, ‏route יחיד, ניהול רק ב-session, ו-actor = היוצר.** פשוט, מהיר ובטוח לסודות עם אנטרופיה גבוהה, ו-key שדלף מוגבל ליצירת findings. המחיר: אין scopes ותפוגה; key "חי" אחרי שהיוצר עוזב.
10. **Idempotency ב-unique constraint עם שמירת unknown outcomes.** ה-DB הוא ה-lock, והתנהגות נכונה גם אחרי crash (stale ⟵ unknown). המחיר: לא exactly-once; הלקוח צריך להבין את החוזה.

### 17.2 שאלות צפויות ותשובות מבוססות קוד

**ש1: איך מבטיחים שארגון A לא ייצור issue ב-Jira של ארגון B?**
ת: ה-`organizationId` מגיע רק מ-`request.user`: מה-session (join מחדש בכל בקשה) או מיוצר ה-API key. ‏`JiraIssuesService.create` מתחיל ב-`requireUsable(organizationId)`, שטוען את `JiraConnection` לפי `organizationId` (unique), ומשם נגזרים ה-cloudId, ה-project וה-token. ה-tokens מפוענחים עם AAD של אותו ארגון. אין קלט שיכול להעביר site או project. נבדק ב-*"each organization's finding goes to its own site, project and token"*.

**ש2: מה קורה אם Jira לא עונה ביצירת issue?**
ת: timeout של 10 שניות ⟵ `unknown_outcome` ⟵ 502 `jira_issue_outcome_unknown` עם `checkUrl`. אין retry ואין `Finding`. ה-UI דורש אישור "בדקתי ב-Jira" לפני שליחה חוזרת. ב-API עם `Idempotency-Key`, התוצאה נשמרת ומוחזרת לכל retry.

**ש3: למה לא לעשות retry ליצירת issue?**
ת: POST ל-Jira לא אידמפוטנטי. timeout לא אומר שה-issue לא נוצר. ה-retry היחיד הוא אחרי 401, כי Jira מחזירה 401 לפני עיבוד.

**ש4: מה קורה כששתי בקשות מנסות לרענן token במקביל?**
ת: בתוך התהליך, `inFlight` מאחד אותן. בין תהליכים, `claimRefresh` הוא `updateMany` מותנה ב-`tokensEnc` הנוכחי, ורק אחד מצליח. השני ממשיך עם ה-access token הישן כל עוד נותרו לו יותר מ-10 שניות, או מקבל 503. נבדק: *"10 concurrent requests send one refresh"* ו-*"two processes"*.

**ש5: איך עובדת ה-idempotency, ומה אם השרת קרס באמצע?**
ת: ‏INSERT ל-`IdempotencyKey(apiKeyId, key)`, כשה-unique הוא ה-lock. רשומה "בתהליך" שגילה מעל שתי דקות נחשבת קריסה: היא נשמרת כ-`jira_issue_outcome_unknown` ולא נשלחת שוב, כי ייתכן שהבקשה הראשונה הגיעה ל-Jira.

**ש6: למה SHA-256 ל-API keys ו-scrypt לסיסמאות?**
ת: סיסמאות הן low-entropy ולכן צריכות KDF איטי. ‏API keys הם 256 bits אקראיים, כך ש-brute force לא מעשי, ו-hash מהיר נדרש כי הוא רץ בכל בקשה. ההשוואה timing-safe, ו-id לא מוכר מבצע את אותה עבודה.

**ש7: איך מוגן ה-OAuth callback?**
ת: ‏state אקראי שנשמר כ-hash, נצרך באטומיות (`deleteMany` עם `count === 1`) ובתנאי שמתאימים ה-session, המשתמש, הארגון והתפוגה. ה-callback דורש session פעיל. ‏`redirect_uri` ויעד ה-redirect נגזרים מהקונפיגורציה בלבד. בסוף תמיד מוחזר redirect עם `result` מתוך רשימה סגורה.

**ש8: איך מוגנים מפני CSRF בלי tokens של CSRF?**
ת: ‏`enableCsrfProtection` של Nest 12 בודק `Sec-Fetch-Site` או `Origin` מול Host בכל method שאינו safe, ב-hook שרץ לפני ה-routing (ולכן גם login ו-logout מוגנים). בנוסף, בספרייה: `SameSite=Lax`, התעלמות מה-cookie בכל write cross-origin, ובדיקה כפולה ב-`signIn`. לקוחות API (בלי headers של דפדפן) עוברים, ועליהם מגן אימות ה-Bearer.

**ש9: מה החולשה הכי גדולה של המימוש הנוכחי?**
ת: (תשובה כנה) שלוש:
- אין roles – כל משתמש יכול לנתק Jira או לבטל keys;
- state in-memory (throttling) – לא מתאים לכמה instances;
- אין reconciliation אוטומטי ל-unknown outcome או ל-`finding_not_saved`.

כולן מתועדות ב-README ובסעיף 16, עם המלצות.

**ש10 (בונוס): איך יודעים שה-FKs המורכבים באמת נאכפים ב-SQLite?**
ת: ה-binary של `libsql` מקומפל עם `SQLITE_DEFAULT_FOREIGN_KEYS`, כך שכל חיבור נפתח עם `foreign_keys = 1`. הקוד לא מפעיל את זה במפורש. בדיקות e2e מוודאות `PRAGMA foreign_keys = 1` ו-`P2003` על FKs מורכבים. החולשה: אין בדיקה בזמן עלייה, והחלפת driver תבטל את האכיפה בשקט ([5.4](#54-שכבה-3-אילוצי-db--composite-foreign-keys)).

**ש11: איך הייתם עוברים ל-production עם כמה instances?**
ת: PostgreSQL (ואולי RLS), ‏Redis ל-throttler, ‏`trust proxy`, ‏HTTPS (שמפעיל אוטומטית `__Host-`, ‏`Secure` ו-HSTS לפי `APP_URL`), סודות מ-secret manager, ‏jobs לניקוי, structured logs ו-metrics. ה-refresh claim כבר עובד בין instances, כי הוא ב-DB.

### 17.3 תחומים שבהם כדאי להיות מוכנים במיוחד

- **Refresh token rotation של Atlassian:** למה retry אחד, למה החלון הוא 30 שניות עד 5 דקות, ומה ההבדל בין `rejected` (ה-attempt משוחרר) לבין `unknown_outcome` (נספר). ‏**לא אומת** מול Atlassian אמיתי: ה-leeway של 10 דקות לקוח מהתיעוד של Atlassian, כפי שמצוטט ב-README.
- **"Exactly-once" לעומת "at-most-once":** להסביר למה המערכת לא מבטיחה exactly-once ומה היה נדרש (מזהה ייחודי ב-issue ו-reconciliation).
- **Composite foreign keys:** לדעת להסביר את `@@unique([id, organizationId])` ולמה הוא נדרש כיעד ל-FK.
- **CrossOriginProtection:** האלגוריתם (Go-style), ולמה ה-callback כ-GET לא נפגע.
- **ספריית `@nestjs/authentication`:** מה נעשה בספרייה (token, ‏cookie, ‏fixation, ‏idle) ומה בקוד האפליקציה (store, ‏join, ‏API key lookup). גרסה 0.1.8 מוקדמת, וכדאי לדעת לנמק את הבחירה.
- **ההחלטה לא להשתמש ב-transactions:** להצביע על דוגמאות קונקרטיות (`claimRefresh`, ‏`selectProject`, צריכת ה-attempt), **ולהודות** במקומות שבהם רצף לא אטומי מייצר כשל חלקי: `finding_not_saved`, `finish` ו-`release` של idempotency, ו-`saveConnected` ([10.4](#104-concurrency-ו-transactions)).
- **אכיפת FKs ב-SQLite:** תלויה בברירת מחדל של ה-binary ולא בקוד ([5.4](#54-שכבה-3-אילוצי-db--composite-foreign-keys)).
- **סדר ה-guards:** global auth guard ⟵ ‏`ThrottlerGuard` (per-route) ⟵ pipes ⟵ handler, ולמה keys לא תקינים לא נספרים ב-rate limit.
- **Frontend:** ‏`classifyFailure` (שמרני: 5xx בלי `errorCode` נחשב unknown), זרימת ה-secret החד-פעמי, ו-`safeReturnUrl`.
- **מה לא נבדק:** אין בדיקות דפדפן אוטומטיות ואין אינטגרציה אמיתית מול Atlassian. כדאי לומר זאת ביוזמה.
