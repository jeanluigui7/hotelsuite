-- Tanda 3 WhatsApp: archivos adjuntos (enviados por el PMS y copias de los recibidos). Solo DDL.
SET QUOTED_IDENTIFIER ON;

BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[WaMedia] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [messageId] NVARCHAR(1000) NOT NULL,
    [mime] NVARCHAR(1000) NOT NULL,
    [name] NVARCHAR(1000),
    [size] INT NOT NULL,
    [data] VARBINARY(max) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WaMedia_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [WaMedia_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [WaMedia_messageId_key] UNIQUE NONCLUSTERED ([messageId])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaMedia_branchId_idx] ON [dbo].[WaMedia]([branchId]);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

