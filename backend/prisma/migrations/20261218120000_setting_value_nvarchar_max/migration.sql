-- WhatsApp Tanda 2: la configuración de eventos (whatsapp.events) guarda plantillas en un JSON por
-- sucursal que supera los 1000 caracteres de NVARCHAR(1000). Solo AMPLÍA la columna (sin pérdida de datos).
SET QUOTED_IDENTIFIER ON;

BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[Setting] ALTER COLUMN [value] NVARCHAR(max) NOT NULL;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
