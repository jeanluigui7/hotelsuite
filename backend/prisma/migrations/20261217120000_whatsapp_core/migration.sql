-- WhatsApp Tanda 1: núcleo de mensajería (contactos, conversaciones, mensajes) + instancias ampliadas.
-- Las tablas nuevas NO tienen FK a Branch (blindaje anti-cascada). El DML va en EXEC() (SQL Server 207).
SET QUOTED_IDENTIFIER ON;
BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[WhatsAppInstance] DROP CONSTRAINT [WhatsAppInstance_status_df];
ALTER TABLE [dbo].[WhatsAppInstance] ADD CONSTRAINT [WhatsAppInstance_status_df] DEFAULT 'DISCONNECTED' FOR [status];
ALTER TABLE [dbo].[WhatsAppInstance] ADD [active] BIT NOT NULL CONSTRAINT [WhatsAppInstance_active_df] DEFAULT 1,
[connectionMode] NVARCHAR(1000) NOT NULL CONSTRAINT [WhatsAppInstance_connectionMode_df] DEFAULT 'SIMULATED',
[credentialRef] NVARCHAR(1000),
[description] NVARCHAR(1000),
[externalName] NVARCHAR(1000),
[lastConnectedAt] DATETIME2,
[lastError] NVARCHAR(1000),
[lastStateAt] DATETIME2,
[serverUrl] NVARCHAR(1000);

-- CreateTable
CREATE TABLE [dbo].[WaContact] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [phone] NVARCHAR(1000) NOT NULL,
    [name] NVARCHAR(1000),
    [guestId] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WaContact_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [WaContact_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [WaContact_branchId_phone_key] UNIQUE NONCLUSTERED ([branchId],[phone])
);

-- CreateTable
CREATE TABLE [dbo].[WaConversation] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [contactId] NVARCHAR(1000) NOT NULL,
    [instanceId] NVARCHAR(1000),
    [status] NVARCHAR(1000) NOT NULL CONSTRAINT [WaConversation_status_df] DEFAULT 'OPEN',
    [unreadCount] INT NOT NULL CONSTRAINT [WaConversation_unreadCount_df] DEFAULT 0,
    [lastMessageAt] DATETIME2,
    [lastMessagePreview] NVARCHAR(300),
    [lastDirection] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WaConversation_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [WaConversation_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [WaConversation_branchId_contactId_key] UNIQUE NONCLUSTERED ([branchId],[contactId])
);

-- CreateTable
CREATE TABLE [dbo].[WaMessage] (
    [id] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [conversationId] NVARCHAR(1000),
    [instanceId] NVARCHAR(1000),
    [direction] NVARCHAR(1000) NOT NULL,
    [type] NVARCHAR(1000) NOT NULL CONSTRAINT [WaMessage_type_df] DEFAULT 'TEXT',
    [toPhone] NVARCHAR(1000),
    [fromPhone] NVARCHAR(1000),
    [body] NVARCHAR(max),
    [mediaUrl] NVARCHAR(1000),
    [mediaName] NVARCHAR(1000),
    [mediaMime] NVARCHAR(1000),
    [origin] NVARCHAR(1000) NOT NULL CONSTRAINT [WaMessage_origin_df] DEFAULT 'MANUAL',
    [eventKey] NVARCHAR(1000),
    [sourceRef] NVARCHAR(1000),
    [idempotencyKey] NVARCHAR(1000) NOT NULL,
    [externalId] NVARCHAR(1000),
    [status] NVARCHAR(1000) NOT NULL CONSTRAINT [WaMessage_status_df] DEFAULT 'PENDING',
    [simulated] BIT NOT NULL CONSTRAINT [WaMessage_simulated_df] DEFAULT 0,
    [attempts] INT NOT NULL CONSTRAINT [WaMessage_attempts_df] DEFAULT 0,
    [nextAttemptAt] DATETIME2,
    [lastError] NVARCHAR(1000),
    [sentByUserId] NVARCHAR(1000),
    [retriedByUserId] NVARCHAR(1000),
    [retriedAt] DATETIME2,
    [roomId] NVARCHAR(1000),
    [stayId] NVARCHAR(1000),
    [readInternallyAt] DATETIME2,
    [readInternallyBy] NVARCHAR(1000),
    [sentAt] DATETIME2,
    [deliveredAt] DATETIME2,
    [readAt] DATETIME2,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [WaMessage_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [WaMessage_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [WaMessage_idempotencyKey_key] UNIQUE NONCLUSTERED ([idempotencyKey])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaContact_guestId_idx] ON [dbo].[WaContact]([guestId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaConversation_branchId_lastMessageAt_idx] ON [dbo].[WaConversation]([branchId], [lastMessageAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaMessage_branchId_createdAt_idx] ON [dbo].[WaMessage]([branchId], [createdAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaMessage_conversationId_createdAt_idx] ON [dbo].[WaMessage]([conversationId], [createdAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaMessage_status_nextAttemptAt_idx] ON [dbo].[WaMessage]([status], [nextAttemptAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [WaMessage_externalId_idx] ON [dbo].[WaMessage]([externalId]);

-- AddForeignKey
ALTER TABLE [dbo].[WaConversation] ADD CONSTRAINT [WaConversation_contactId_fkey] FOREIGN KEY ([contactId]) REFERENCES [dbo].[WaContact]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[WaMessage] ADD CONSTRAINT [WaMessage_conversationId_fkey] FOREIGN KEY ([conversationId]) REFERENCES [dbo].[WaConversation]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Normaliza estados/proveedores existentes: ninguna instancia previa tenía confirmación real de un proveedor.
EXEC('UPDATE [dbo].[WhatsAppInstance] SET [status] = ''DISCONNECTED'', [provider] = ''mock'', [connectionMode] = ''SIMULATED''');

-- Traspasa el registro anterior (MessageLog, proveedor simulado) al historial nuevo como SIMULADO.
EXEC('INSERT INTO [dbo].[WaMessage] ([id],[branchId],[direction],[type],[toPhone],[body],[origin],[idempotencyKey],[status],[simulated],[attempts],[sentAt],[createdAt],[updatedAt])
      SELECT [id],[branchId],''OUT'',''TEXT'',[to],[body],''NOTIFICATION'',''legacy:'' + [id], CASE WHEN [status] = ''FAILED'' THEN ''FAILED'' ELSE ''SIMULATED'' END, 1, 1, [createdAt], [createdAt], [createdAt]
      FROM [dbo].[MessageLog]');

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
