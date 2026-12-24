-- Impresión centralizada (PoC) · Puentes de impresión + cola de trabajos.
-- Solo DDL con guardas idempotentes; no modifica datos existentes.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF OBJECT_ID('dbo.PrintAgent', 'U') IS NULL
BEGIN
  CREATE TABLE [dbo].[PrintAgent] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [name] NVARCHAR(1000) NOT NULL,
    [tokenHash] NVARCHAR(100) NOT NULL,
    [active] BIT NOT NULL CONSTRAINT [PrintAgent_active_df] DEFAULT 1,
    [defaultPrinter] NVARCHAR(1000),
    [printers] NVARCHAR(MAX),
    [version] NVARCHAR(1000),
    [hostname] NVARCHAR(1000),
    [lastSeenAt] DATETIME2,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [PrintAgent_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [PrintAgent_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [PrintAgent_tokenHash_key] UNIQUE NONCLUSTERED ([tokenHash])
  );
  CREATE NONCLUSTERED INDEX [PrintAgent_branchId_idx] ON [dbo].[PrintAgent]([branchId]);
END;

IF OBJECT_ID('dbo.PrintQueueJob', 'U') IS NULL
BEGIN
  CREATE TABLE [dbo].[PrintQueueJob] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [agentId] NVARCHAR(1000),
    [printer] NVARCHAR(1000),
    [kind] NVARCHAR(1000) NOT NULL,
    [title] NVARCHAR(1000),
    [format] NVARCHAR(1000) NOT NULL,
    [payload] NVARCHAR(MAX) NOT NULL,
    [status] NVARCHAR(1000) NOT NULL,
    [attempts] INT NOT NULL CONSTRAINT [PrintQueueJob_attempts_df] DEFAULT 0,
    [idempotencyKey] NVARCHAR(200) NOT NULL,
    [error] NVARCHAR(500),
    [source] NVARCHAR(1000),
    [createdByUserId] NVARCHAR(1000),
    [claimedAt] DATETIME2,
    [printedAt] DATETIME2,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [PrintQueueJob_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [PrintQueueJob_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [PrintQueueJob_idempotencyKey_key] UNIQUE NONCLUSTERED ([idempotencyKey])
  );
  CREATE NONCLUSTERED INDEX [PrintQueueJob_branchId_status_createdAt_idx] ON [dbo].[PrintQueueJob]([branchId], [status], [createdAt]);
  CREATE NONCLUSTERED INDEX [PrintQueueJob_agentId_status_idx] ON [dbo].[PrintQueueJob]([agentId], [status]);
END;
