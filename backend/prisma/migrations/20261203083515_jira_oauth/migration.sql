-- CreateTable
CREATE TABLE "JiraOAuthAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "stateHash" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "JiraOAuthAttempt_userId_organizationId_fkey" FOREIGN KEY ("userId", "organizationId") REFERENCES "User" ("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "JiraOAuthAttempt_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JiraConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "connectedByUserId" TEXT NOT NULL,
    "atlassianAccountId" TEXT NOT NULL,
    "tokensEnc" TEXT NOT NULL,
    "accessTokenExpiresAt" DATETIME NOT NULL,
    "refreshStartedAt" DATETIME,
    "scopes" TEXT NOT NULL,
    "sites" JSONB NOT NULL,
    "cloudId" TEXT,
    "siteName" TEXT,
    "siteUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "JiraConnection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JiraConnection_connectedByUserId_organizationId_fkey" FOREIGN KEY ("connectedByUserId", "organizationId") REFERENCES "User" ("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "JiraOAuthAttempt_stateHash_key" ON "JiraOAuthAttempt"("stateHash");

-- CreateIndex
CREATE INDEX "JiraOAuthAttempt_sessionId_idx" ON "JiraOAuthAttempt"("sessionId");

-- CreateIndex
CREATE INDEX "JiraOAuthAttempt_expiresAt_idx" ON "JiraOAuthAttempt"("expiresAt");

-- CreateIndex
CREATE INDEX "JiraOAuthAttempt_userId_organizationId_idx" ON "JiraOAuthAttempt"("userId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "JiraConnection_organizationId_key" ON "JiraConnection"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "JiraConnection_atlassianAccountId_key" ON "JiraConnection"("atlassianAccountId");

-- CreateIndex
CREATE INDEX "JiraConnection_connectedByUserId_organizationId_idx" ON "JiraConnection"("connectedByUserId", "organizationId");
