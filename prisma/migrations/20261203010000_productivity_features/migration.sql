-- Attachments, custom fields, dependencies, recurring cards, timeline dates,
-- time tracking, public share links, webhooks and API tokens.
-- Written to be safe to re-run (IF NOT EXISTS everywhere).

-- Card: timeline start, repeat rule, time tracking, custom field values
ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "startDate" TIMESTAMP(3);
ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "recurrence" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "estimateMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "timeSpentMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "customFields" JSONB NOT NULL DEFAULT '{}';

-- Board: read-only public link
ALTER TABLE "Board" ADD COLUMN IF NOT EXISTS "shareToken" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Board_shareToken_key" ON "Board"("shareToken");

-- Custom field definitions
CREATE TABLE IF NOT EXISTS "CustomField" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "options" JSONB NOT NULL DEFAULT '[]',
  "order" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "boardId" TEXT NOT NULL,
  CONSTRAINT "CustomField_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CustomField_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "CustomField_boardId_order_idx" ON "CustomField"("boardId", "order");

-- Card dependencies
CREATE TABLE IF NOT EXISTS "CardRelation" (
  "id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "fromCardId" TEXT NOT NULL,
  "toCardId" TEXT NOT NULL,
  "boardId" TEXT NOT NULL,
  CONSTRAINT "CardRelation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CardRelation_fromCardId_fkey" FOREIGN KEY ("fromCardId") REFERENCES "Card"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CardRelation_toCardId_fkey" FOREIGN KEY ("toCardId") REFERENCES "Card"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CardRelation_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "CardRelation_fromCardId_toCardId_type_key" ON "CardRelation"("fromCardId", "toCardId", "type");
CREATE INDEX IF NOT EXISTS "CardRelation_boardId_idx" ON "CardRelation"("boardId");
CREATE INDEX IF NOT EXISTS "CardRelation_toCardId_idx" ON "CardRelation"("toCardId");

-- Attachments
CREATE TABLE IF NOT EXISTS "Attachment" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "storagePath" TEXT,
  "data" BYTEA,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cardId" TEXT NOT NULL,
  "boardId" TEXT NOT NULL,
  "uploadedById" TEXT NOT NULL,
  CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Attachment_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "Card"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Attachment_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Attachment_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "Attachment_cardId_createdAt_idx" ON "Attachment"("cardId", "createdAt");
CREATE INDEX IF NOT EXISTS "Attachment_boardId_idx" ON "Attachment"("boardId");

-- Time tracking
CREATE TABLE IF NOT EXISTS "TimeEntry" (
  "id" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "endedAt" TIMESTAMP(3),
  "minutes" INTEGER NOT NULL DEFAULT 0,
  "note" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cardId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  CONSTRAINT "TimeEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TimeEntry_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "Card"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TimeEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "TimeEntry_cardId_idx" ON "TimeEntry"("cardId");
CREATE INDEX IF NOT EXISTS "TimeEntry_userId_endedAt_idx" ON "TimeEntry"("userId", "endedAt");

-- Outgoing webhooks
CREATE TABLE IF NOT EXISTS "Webhook" (
  "id" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "secret" TEXT NOT NULL,
  "events" JSONB NOT NULL DEFAULT '[]',
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "lastStatus" INTEGER,
  "lastSentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "boardId" TEXT NOT NULL,
  CONSTRAINT "Webhook_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Webhook_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "Webhook_boardId_idx" ON "Webhook"("boardId");

-- Personal API tokens
CREATE TABLE IF NOT EXISTS "ApiToken" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "lastUsedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "userId" TEXT NOT NULL,
  CONSTRAINT "ApiToken_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApiToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ApiToken_tokenHash_key" ON "ApiToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "ApiToken_userId_idx" ON "ApiToken"("userId");
