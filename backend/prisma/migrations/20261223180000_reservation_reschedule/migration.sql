-- R2-B · Reprogramación de reservas (con nueva fecha, o sin fecha → saldo a favor como anticipo).
-- Solo DDL con guardas idempotentes. No modifica pagos, movimientos de caja ni cierres existentes.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF COL_LENGTH('ReservationSettlement', 'transferred') IS NULL
  ALTER TABLE [dbo].[ReservationSettlement] ADD [transferred] DECIMAL(10,2) NOT NULL CONSTRAINT [ReservationSettlement_transferred_df] DEFAULT 0;
IF COL_LENGTH('ReservationSettlement', 'advanceId') IS NULL
  ALTER TABLE [dbo].[ReservationSettlement] ADD [advanceId] NVARCHAR(1000) NULL;
IF COL_LENGTH('Advance', 'sourceReservationId') IS NULL
  ALTER TABLE [dbo].[Advance] ADD [sourceReservationId] NVARCHAR(1000) NULL;

IF OBJECT_ID('dbo.ReservationReschedule', 'U') IS NULL
BEGIN
  CREATE TABLE [dbo].[ReservationReschedule] (
    [id] NVARCHAR(1000) NOT NULL,
    [reservationId] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [mode] NVARCHAR(1000) NOT NULL,
    [fromCheckIn] DATETIME2 NOT NULL,
    [fromCheckOut] DATETIME2,
    [toCheckIn] DATETIME2,
    [toCheckOut] DATETIME2,
    [totalBefore] DECIMAL(10,2) NOT NULL,
    [totalAfter] DECIMAL(10,2) NOT NULL,
    [paid] DECIMAL(10,2) NOT NULL,
    [toAdvance] DECIMAL(10,2) NOT NULL CONSTRAINT [ReservationReschedule_toAdvance_df] DEFAULT 0,
    [advanceId] NVARCHAR(1000),
    [roomsReleased] BIT NOT NULL CONSTRAINT [ReservationReschedule_roomsReleased_df] DEFAULT 0,
    [reason] NVARCHAR(1000) NOT NULL,
    [clientAccepted] BIT NOT NULL CONSTRAINT [ReservationReschedule_clientAccepted_df] DEFAULT 0,
    [exception] BIT NOT NULL CONSTRAINT [ReservationReschedule_exception_df] DEFAULT 0,
    [createdByUserId] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [ReservationReschedule_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [ReservationReschedule_pkey] PRIMARY KEY CLUSTERED ([id])
  );
  CREATE NONCLUSTERED INDEX [ReservationReschedule_reservationId_idx] ON [dbo].[ReservationReschedule]([reservationId]);
END;
