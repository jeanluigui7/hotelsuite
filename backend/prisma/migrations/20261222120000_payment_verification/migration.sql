-- R1-B4 · pagos por verificar y conciliación manual (pagos de reserva y anticipos).
-- DDL con guardas idempotentes + backfill vía EXEC (mismo lote que el DDL). No crea ni modifica
-- movimientos de caja: los registros históricos quedan VERIFICADO y conservan su estado de conciliación.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF COL_LENGTH('ReservationPayment', 'verification') IS NULL
  ALTER TABLE [ReservationPayment] ADD [verification] NVARCHAR(1000) NOT NULL CONSTRAINT [DF_ReservationPayment_verification] DEFAULT 'VERIFICADO';
IF COL_LENGTH('ReservationPayment', 'verifiedAt') IS NULL
  ALTER TABLE [ReservationPayment] ADD [verifiedAt] DATETIME2 NULL;
IF COL_LENGTH('ReservationPayment', 'verifiedByUserId') IS NULL
  ALTER TABLE [ReservationPayment] ADD [verifiedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('ReservationPayment', 'conciliatedAt') IS NULL
  ALTER TABLE [ReservationPayment] ADD [conciliatedAt] DATETIME2 NULL;
IF COL_LENGTH('ReservationPayment', 'conciliatedByUserId') IS NULL
  ALTER TABLE [ReservationPayment] ADD [conciliatedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('ReservationPayment', 'voidedAt') IS NULL
  ALTER TABLE [ReservationPayment] ADD [voidedAt] DATETIME2 NULL;
IF COL_LENGTH('ReservationPayment', 'voidedByUserId') IS NULL
  ALTER TABLE [ReservationPayment] ADD [voidedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('ReservationPayment', 'voidReason') IS NULL
  ALTER TABLE [ReservationPayment] ADD [voidReason] NVARCHAR(1000) NULL;

IF COL_LENGTH('Advance', 'verification') IS NULL
  ALTER TABLE [Advance] ADD [verification] NVARCHAR(1000) NOT NULL CONSTRAINT [DF_Advance_verification] DEFAULT 'VERIFICADO';
IF COL_LENGTH('Advance', 'verifiedAt') IS NULL
  ALTER TABLE [Advance] ADD [verifiedAt] DATETIME2 NULL;
IF COL_LENGTH('Advance', 'verifiedByUserId') IS NULL
  ALTER TABLE [Advance] ADD [verifiedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('Advance', 'conciliatedAt') IS NULL
  ALTER TABLE [Advance] ADD [conciliatedAt] DATETIME2 NULL;
IF COL_LENGTH('Advance', 'conciliatedByUserId') IS NULL
  ALTER TABLE [Advance] ADD [conciliatedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('Advance', 'voidedAt') IS NULL
  ALTER TABLE [Advance] ADD [voidedAt] DATETIME2 NULL;
IF COL_LENGTH('Advance', 'voidedByUserId') IS NULL
  ALTER TABLE [Advance] ADD [voidedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('Advance', 'voidReason') IS NULL
  ALTER TABLE [Advance] ADD [voidReason] NVARCHAR(1000) NULL;

-- Backfill: fechas de verificación/conciliación de los registros previos (solo si faltan).
EXEC('UPDATE [ReservationPayment] SET [verifiedAt] = [paidAt], [verifiedByUserId] = [createdByUserId] WHERE [verifiedAt] IS NULL AND [verification] = ''VERIFICADO''');
EXEC('UPDATE [ReservationPayment] SET [conciliatedAt] = [paidAt] WHERE [conciliatedAt] IS NULL AND [conciliated] = 1');
EXEC('UPDATE [Advance] SET [verifiedAt] = [createdAt], [verifiedByUserId] = [createdByUserId] WHERE [verifiedAt] IS NULL AND [verification] = ''VERIFICADO''');
EXEC('UPDATE [Advance] SET [conciliatedAt] = [createdAt] WHERE [conciliatedAt] IS NULL AND [conciliated] = 1');
