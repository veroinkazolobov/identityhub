-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_JiraConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "connectedByUserId" TEXT NOT NULL,
    "atlassianAccountId" TEXT NOT NULL,
    "tokensEnc" TEXT NOT NULL,
    "accessTokenExpiresAt" DATETIME NOT NULL,
    "refreshStartedAt" DATETIME,
    "refreshAttempts" INTEGER NOT NULL DEFAULT 0,
    "scopes" TEXT NOT NULL,
    "sites" JSONB NOT NULL,
    "cloudId" TEXT,
    "siteName" TEXT,
    "siteUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "connectedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "JiraConnection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JiraConnection_connectedByUserId_organizationId_fkey" FOREIGN KEY ("connectedByUserId", "organizationId") REFERENCES "User" ("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_JiraConnection" ("accessTokenExpiresAt", "atlassianAccountId", "cloudId", "connectedByUserId", "createdAt", "id", "organizationId", "refreshStartedAt", "scopes", "siteName", "siteUrl", "sites", "status", "tokensEnc", "updatedAt") SELECT "accessTokenExpiresAt", "atlassianAccountId", "cloudId", "connectedByUserId", "createdAt", "id", "organizationId", "refreshStartedAt", "scopes", "siteName", "siteUrl", "sites", "status", "tokensEnc", "updatedAt" FROM "JiraConnection";
DROP TABLE "JiraConnection";
ALTER TABLE "new_JiraConnection" RENAME TO "JiraConnection";
CREATE UNIQUE INDEX "JiraConnection_organizationId_key" ON "JiraConnection"("organizationId");
CREATE UNIQUE INDEX "JiraConnection_atlassianAccountId_key" ON "JiraConnection"("atlassianAccountId");
CREATE INDEX "JiraConnection_connectedByUserId_organizationId_idx" ON "JiraConnection"("connectedByUserId", "organizationId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
