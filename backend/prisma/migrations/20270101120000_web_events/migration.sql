-- WEB Y RESERVAS ONLINE · FASE 06 — eventos anónimos de la web pública para Estadísticas.
-- Solo DDL aditivo e idempotente: crea una tabla nueva, no modifica datos existentes.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF OBJECT_ID(N'dbo.WebEvent', N'U') IS NULL
CREATE TABLE [dbo].[WebEvent] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [type] NVARCHAR(1000) NOT NULL,
    [visitorId] NVARCHAR(40),
    [sessionId] NVARCHAR(40),
    [device] NVARCHAR(20) NOT NULL CONSTRAINT [WebEvent_device_df] DEFAULT 'DESKTOP',
    [source] NVARCHAR(20) NOT NULL CONSTRAINT [WebEvent_source_df] DEFAULT 'DIRECT',
    [campaign] NVARCHAR(120),
    [roomTypeId] NVARCHAR(64),
    [promotionId] NVARCHAR(64),
    [reservationId] NVARCHAR(64),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WebEvent_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [WebEvent_pkey] PRIMARY KEY CLUSTERED ([id])
);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'WebEvent_branchId_createdAt_idx')
CREATE NONCLUSTERED INDEX [WebEvent_branchId_createdAt_idx] ON [dbo].[WebEvent]([branchId], [createdAt]);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'WebEvent_createdAt_idx')
CREATE NONCLUSTERED INDEX [WebEvent_createdAt_idx] ON [dbo].[WebEvent]([createdAt]);
