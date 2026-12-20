-- WhatsApp Tanda 4.3: plantillas (categorías, archivos) y atajos del chat.
-- Solo DDL aditivo (tablas nuevas). No modifica datos existentes.
SET QUOTED_IDENTIFIER ON;

BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[WaTemplateCategory] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [name] NVARCHAR(80) NOT NULL,
    [sortOrder] INT NOT NULL CONSTRAINT [WaTemplateCategory_sortOrder_df] DEFAULT 0,
    [active] BIT NOT NULL CONSTRAINT [WaTemplateCategory_active_df] DEFAULT 1,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WaTemplateCategory_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [WaTemplateCategory_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [WaTemplateCategory_branchId_name_key] UNIQUE NONCLUSTERED ([branchId],[name])
);

-- CreateTable
CREATE TABLE [dbo].[WaTemplate] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [categoryId] NVARCHAR(1000),
    [name] NVARCHAR(120) NOT NULL,
    [description] NVARCHAR(500),
    [body] NVARCHAR(max),
    [context] NVARCHAR(1000) NOT NULL CONSTRAINT [WaTemplate_context_df] DEFAULT 'BOTH',
    [active] BIT NOT NULL CONSTRAINT [WaTemplate_active_df] DEFAULT 1,
    [createdByUserId] NVARCHAR(1000),
    [updatedByUserId] NVARCHAR(1000),
    [deletedAt] DATETIME2,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WaTemplate_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [WaTemplate_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[WaTemplateAsset] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [templateId] NVARCHAR(1000) NOT NULL,
    [sortOrder] INT NOT NULL CONSTRAINT [WaTemplateAsset_sortOrder_df] DEFAULT 0,
    [caption] NVARCHAR(1000),
    [mime] NVARCHAR(120) NOT NULL,
    [name] NVARCHAR(180),
    [size] INT NOT NULL,
    [data] VARBINARY(max) NOT NULL,
    [removedAt] DATETIME2,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WaTemplateAsset_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [WaTemplateAsset_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[WaShortcut] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [context] NVARCHAR(1000) NOT NULL,
    [label] NVARCHAR(40) NOT NULL,
    [icon] NVARCHAR(40) NOT NULL,
    [sortOrder] INT NOT NULL CONSTRAINT [WaShortcut_sortOrder_df] DEFAULT 0,
    [inMore] BIT NOT NULL CONSTRAINT [WaShortcut_inMore_df] DEFAULT 0,
    [active] BIT NOT NULL CONSTRAINT [WaShortcut_active_df] DEFAULT 1,
    [actionType] NVARCHAR(1000) NOT NULL,
    [templateId] NVARCHAR(1000),
    [categoryId] NVARCHAR(1000),
    [action] NVARCHAR(30),
    [roleIds] NVARCHAR(max),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WaShortcut_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [WaShortcut_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaTemplate_branchId_categoryId_idx] ON [dbo].[WaTemplate]([branchId], [categoryId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaTemplateAsset_templateId_sortOrder_idx] ON [dbo].[WaTemplateAsset]([templateId], [sortOrder]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaShortcut_branchId_context_sortOrder_idx] ON [dbo].[WaShortcut]([branchId], [context], [sortOrder]);

-- AddForeignKey
ALTER TABLE [dbo].[WaTemplate] ADD CONSTRAINT [WaTemplate_categoryId_fkey] FOREIGN KEY ([categoryId]) REFERENCES [dbo].[WaTemplateCategory]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[WaTemplateAsset] ADD CONSTRAINT [WaTemplateAsset_templateId_fkey] FOREIGN KEY ([templateId]) REFERENCES [dbo].[WaTemplate]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

