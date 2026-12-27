-- Fase 1 · Atributos individuales por habitación (sobre los heredados de su tipo).
-- Solo DDL, idempotente: no toca datos existentes.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF OBJECT_ID(N'[dbo].[RoomAttributeOverride]', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[RoomAttributeOverride] (
        [id] NVARCHAR(1000) NOT NULL,
        [roomId] NVARCHAR(1000) NOT NULL,
        [attributeId] NVARCHAR(1000) NOT NULL,
        [mode] NVARCHAR(1000) NOT NULL,
        [createdAt] DATETIME2 NOT NULL CONSTRAINT [RoomAttributeOverride_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [RoomAttributeOverride_pkey] PRIMARY KEY CLUSTERED ([id]),
        CONSTRAINT [RoomAttributeOverride_roomId_attributeId_key] UNIQUE NONCLUSTERED ([roomId],[attributeId])
    );
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'RoomAttributeOverride_roomId_idx' AND object_id = OBJECT_ID(N'[dbo].[RoomAttributeOverride]'))
    CREATE NONCLUSTERED INDEX [RoomAttributeOverride_roomId_idx] ON [dbo].[RoomAttributeOverride]([roomId]);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'RoomAttributeOverride_attributeId_idx' AND object_id = OBJECT_ID(N'[dbo].[RoomAttributeOverride]'))
    CREATE NONCLUSTERED INDEX [RoomAttributeOverride_attributeId_idx] ON [dbo].[RoomAttributeOverride]([attributeId]);

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'RoomAttributeOverride_roomId_fkey')
    ALTER TABLE [dbo].[RoomAttributeOverride] ADD CONSTRAINT [RoomAttributeOverride_roomId_fkey] FOREIGN KEY ([roomId]) REFERENCES [dbo].[Room]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'RoomAttributeOverride_attributeId_fkey')
    ALTER TABLE [dbo].[RoomAttributeOverride] ADD CONSTRAINT [RoomAttributeOverride_attributeId_fkey] FOREIGN KEY ([attributeId]) REFERENCES [dbo].[RoomAttribute]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
