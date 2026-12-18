-- WhatsApp: identificador anónimo (LID) del contacto para resolver remitentes sin número visible.
-- Solo DDL aditivo (columna nullable + índice). No modifica datos existentes.
SET QUOTED_IDENTIFIER ON;

ALTER TABLE [dbo].[WaContact] ADD [lid] NVARCHAR(64) NULL;

CREATE NONCLUSTERED INDEX [WaContact_branchId_lid_idx] ON [dbo].[WaContact]([branchId], [lid]);
