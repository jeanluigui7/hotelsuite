-- R3 · Tolerancia de llegada por reserva + bitácora de avisos al cliente (recordatorio, pago pendiente,
-- retraso). Solo DDL con guardas idempotentes; no modifica datos existentes.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF COL_LENGTH('Reservation', 'toleranceMin') IS NULL
  ALTER TABLE [dbo].[Reservation] ADD [toleranceMin] INT NULL;

IF OBJECT_ID('dbo.ReservationNotice', 'U') IS NULL
BEGIN
  CREATE TABLE [dbo].[ReservationNotice] (
    [id] NVARCHAR(1000) NOT NULL,
    [reservationId] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [kind] NVARCHAR(1000) NOT NULL,
    [dueKey] NVARCHAR(1000) NOT NULL,
    [status] NVARCHAR(1000) NOT NULL,
    [via] NVARCHAR(1000),
    [auto] BIT NOT NULL CONSTRAINT [ReservationNotice_auto_df] DEFAULT 0,
    [messageId] NVARCHAR(1000),
    [detail] NVARCHAR(500),
    [createdByUserId] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [ReservationNotice_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [ReservationNotice_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [ReservationNotice_reservationId_kind_dueKey_key] UNIQUE NONCLUSTERED ([reservationId],[kind],[dueKey])
  );
  CREATE NONCLUSTERED INDEX [ReservationNotice_branchId_createdAt_idx] ON [dbo].[ReservationNotice]([branchId], [createdAt]);
END;
