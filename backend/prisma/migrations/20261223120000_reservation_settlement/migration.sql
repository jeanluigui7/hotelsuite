-- R2-A · Gestión del dinero de reservas canceladas / No show / tentativa vencida y devoluciones.
-- Solo DDL con guardas idempotentes. No modifica pagos, movimientos de caja ni cierres existentes.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF OBJECT_ID('dbo.ReservationSettlement', 'U') IS NULL
BEGIN
  CREATE TABLE [dbo].[ReservationSettlement] (
    [id] NVARCHAR(1000) NOT NULL,
    [reservationId] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [kind] NVARCHAR(1000) NOT NULL,
    [scope] NVARCHAR(1000) NOT NULL,
    [units] NVARCHAR(max),
    [reason] NVARCHAR(1000) NOT NULL,
    [observations] NVARCHAR(2000),
    [totalBefore] DECIMAL(10,2) NOT NULL,
    [totalAfter] DECIMAL(10,2) NOT NULL,
    [received] DECIMAL(10,2) NOT NULL,
    [available] DECIMAL(10,2) NOT NULL,
    [affected] DECIMAL(10,2) NOT NULL,
    [retained] DECIMAL(10,2) NOT NULL,
    [refund] DECIMAL(10,2) NOT NULL,
    [proposedRetained] DECIMAL(10,2) NOT NULL,
    [penaltyPct] DECIMAL(5,2) NOT NULL,
    [penaltyBase] DECIMAL(10,2) NOT NULL,
    [treatment] NVARCHAR(1000) NOT NULL,
    [exception] BIT NOT NULL CONSTRAINT [ReservationSettlement_exception_df] DEFAULT 0,
    [exceptionNote] NVARCHAR(1000),
    [policySnapshot] NVARCHAR(max),
    [createdByUserId] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [ReservationSettlement_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [ReservationSettlement_pkey] PRIMARY KEY CLUSTERED ([id])
  );
  CREATE NONCLUSTERED INDEX [ReservationSettlement_reservationId_idx] ON [dbo].[ReservationSettlement]([reservationId]);
  CREATE NONCLUSTERED INDEX [ReservationSettlement_branchId_idx] ON [dbo].[ReservationSettlement]([branchId]);
END;

IF OBJECT_ID('dbo.ReservationRefund', 'U') IS NULL
BEGIN
  CREATE TABLE [dbo].[ReservationRefund] (
    [id] NVARCHAR(1000) NOT NULL,
    [settlementId] NVARCHAR(1000) NOT NULL,
    [reservationId] NVARCHAR(1000) NOT NULL,
    [branchId] NVARCHAR(1000) NOT NULL,
    [amount] DECIMAL(10,2) NOT NULL,
    [method] NVARCHAR(1000),
    [status] NVARCHAR(1000) NOT NULL CONSTRAINT [ReservationRefund_status_df] DEFAULT 'PENDIENTE',
    [reference] NVARCHAR(1000),
    [note] NVARCHAR(1000),
    [cashMovementId] NVARCHAR(1000),
    [cashSessionId] NVARCHAR(1000),
    [executedAt] DATETIME2,
    [executedByUserId] NVARCHAR(1000),
    [createdByUserId] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [ReservationRefund_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [ReservationRefund_pkey] PRIMARY KEY CLUSTERED ([id])
  );
  CREATE NONCLUSTERED INDEX [ReservationRefund_reservationId_idx] ON [dbo].[ReservationRefund]([reservationId]);
  CREATE NONCLUSTERED INDEX [ReservationRefund_branchId_status_idx] ON [dbo].[ReservationRefund]([branchId], [status]);
  CREATE NONCLUSTERED INDEX [ReservationRefund_settlementId_idx] ON [dbo].[ReservationRefund]([settlementId]);
END;
