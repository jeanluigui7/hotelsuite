-- WhatsApp: nombre de perfil y vínculo permanente identidad de WhatsApp ↔ huésped.
-- Solo DDL aditivo (columnas nullable). No modifica datos existentes.
SET QUOTED_IDENTIFIER ON;

ALTER TABLE [dbo].[WaContact] ADD [pushName] NVARCHAR(200) NULL,
    [linkSource] NVARCHAR(20) NULL,
    [linkedAt] DATETIME2 NULL,
    [linkedByUserId] NVARCHAR(1000) NULL;
