-- WEB Y RESERVAS ONLINE · FASE 02 — configuración web (borrador/publicada), historial de publicaciones y
-- biblioteca multimedia. Solo DDL aditivo e idempotente: crea tablas nuevas, no modifica datos existentes.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF OBJECT_ID(N'dbo.WebSite', N'U') IS NULL
CREATE TABLE [dbo].[WebSite] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [draftJson] NVARCHAR(max) NOT NULL,
    [draftRevision] INT NOT NULL CONSTRAINT [WebSite_draftRevision_df] DEFAULT 1,
    [draftUpdatedAt] DATETIME2 NOT NULL CONSTRAINT [WebSite_draftUpdatedAt_df] DEFAULT CURRENT_TIMESTAMP,
    [draftUpdatedById] NVARCHAR(1000),
    [publishedJson] NVARCHAR(max),
    [publishedVersion] INT NOT NULL CONSTRAINT [WebSite_publishedVersion_df] DEFAULT 0,
    [publishedAt] DATETIME2,
    [publishedById] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WebSite_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [WebSite_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [WebSite_branchId_key] UNIQUE NONCLUSTERED ([branchId])
);

IF OBJECT_ID(N'dbo.WebSitePublication', N'U') IS NULL
CREATE TABLE [dbo].[WebSitePublication] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [version] INT NOT NULL,
    [json] NVARCHAR(max) NOT NULL,
    [publishedById] NVARCHAR(1000),
    [publishedAt] DATETIME2 NOT NULL CONSTRAINT [WebSitePublication_publishedAt_df] DEFAULT CURRENT_TIMESTAMP,
    [note] NVARCHAR(300),
    CONSTRAINT [WebSitePublication_pkey] PRIMARY KEY CLUSTERED ([id])
);

IF OBJECT_ID(N'dbo.MediaAsset', N'U') IS NULL
CREATE TABLE [dbo].[MediaAsset] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [kind] NVARCHAR(1000) NOT NULL,
    [folder] NVARCHAR(1000) NOT NULL CONSTRAINT [MediaAsset_folder_df] DEFAULT 'GENERAL',
    [name] NVARCHAR(200) NOT NULL,
    [originalName] NVARCHAR(300) NOT NULL,
    [originalMime] NVARCHAR(1000) NOT NULL,
    [originalSizeBytes] INT NOT NULL,
    [mimeType] NVARCHAR(1000) NOT NULL,
    [sizeBytes] INT NOT NULL,
    [width] INT,
    [height] INT,
    [durationSec] FLOAT(53),
    [version] INT NOT NULL CONSTRAINT [MediaAsset_version_df] DEFAULT 1,
    [variantsJson] NVARCHAR(max) NOT NULL,
    [uploadedById] NVARCHAR(1000),
    [updatedById] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [MediaAsset_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    [deletedAt] DATETIME2,
    [deletedById] NVARCHAR(1000),
    CONSTRAINT [MediaAsset_pkey] PRIMARY KEY CLUSTERED ([id])
);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'WebSitePublication_branchId_publishedAt_idx')
CREATE NONCLUSTERED INDEX [WebSitePublication_branchId_publishedAt_idx] ON [dbo].[WebSitePublication]([branchId], [publishedAt]);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'MediaAsset_branchId_deletedAt_idx')
CREATE NONCLUSTERED INDEX [MediaAsset_branchId_deletedAt_idx] ON [dbo].[MediaAsset]([branchId], [deletedAt]);
