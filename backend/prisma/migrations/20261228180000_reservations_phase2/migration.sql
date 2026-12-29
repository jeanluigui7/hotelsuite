-- FASE 2 Reservas · datos para comprobante, condiciones congeladas, cobrado en estadía y custodia del
-- efectivo (confirmación por el dueño de la caja / regularización). Solo DDL aditivo e idempotente:
-- no modifica datos existentes.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF COL_LENGTH('dbo.Reservation', 'invoiceType') IS NULL ALTER TABLE [dbo].[Reservation] ADD [invoiceType] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Reservation', 'invoiceDocType') IS NULL ALTER TABLE [dbo].[Reservation] ADD [invoiceDocType] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Reservation', 'invoiceDocNumber') IS NULL ALTER TABLE [dbo].[Reservation] ADD [invoiceDocNumber] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Reservation', 'invoiceName') IS NULL ALTER TABLE [dbo].[Reservation] ADD [invoiceName] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Reservation', 'invoiceAddress') IS NULL ALTER TABLE [dbo].[Reservation] ADD [invoiceAddress] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Reservation', 'paymentTerms') IS NULL ALTER TABLE [dbo].[Reservation] ADD [paymentTerms] NVARCHAR(MAX) NULL;
IF COL_LENGTH('dbo.Reservation', 'rescheduleTerms') IS NULL ALTER TABLE [dbo].[Reservation] ADD [rescheduleTerms] NVARCHAR(MAX) NULL;
IF COL_LENGTH('dbo.Reservation', 'acceptanceText') IS NULL ALTER TABLE [dbo].[Reservation] ADD [acceptanceText] NVARCHAR(MAX) NULL;
IF COL_LENGTH('dbo.Reservation', 'policySnapshot') IS NULL ALTER TABLE [dbo].[Reservation] ADD [policySnapshot] NVARCHAR(MAX) NULL;
IF COL_LENGTH('dbo.Reservation', 'stayPaid') IS NULL ALTER TABLE [dbo].[Reservation] ADD [stayPaid] DECIMAL(10,2) NULL;
IF COL_LENGTH('dbo.ReservationPayment', 'receivedByUserId') IS NULL ALTER TABLE [dbo].[ReservationPayment] ADD [receivedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.ReservationPayment', 'cashLinkMode') IS NULL ALTER TABLE [dbo].[ReservationPayment] ADD [cashLinkMode] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.ReservationPayment', 'pendingCashSessionId') IS NULL ALTER TABLE [dbo].[ReservationPayment] ADD [pendingCashSessionId] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.ReservationPayment', 'cashConfirmState') IS NULL ALTER TABLE [dbo].[ReservationPayment] ADD [cashConfirmState] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.ReservationPayment', 'cashConfirmedAt') IS NULL ALTER TABLE [dbo].[ReservationPayment] ADD [cashConfirmedAt] DATETIME2 NULL;
IF COL_LENGTH('dbo.ReservationPayment', 'cashConfirmedByUserId') IS NULL ALTER TABLE [dbo].[ReservationPayment] ADD [cashConfirmedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.ReservationPayment', 'regularizationReason') IS NULL ALTER TABLE [dbo].[ReservationPayment] ADD [regularizationReason] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Advance', 'receivedByUserId') IS NULL ALTER TABLE [dbo].[Advance] ADD [receivedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Advance', 'cashLinkMode') IS NULL ALTER TABLE [dbo].[Advance] ADD [cashLinkMode] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Advance', 'pendingCashSessionId') IS NULL ALTER TABLE [dbo].[Advance] ADD [pendingCashSessionId] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Advance', 'cashConfirmState') IS NULL ALTER TABLE [dbo].[Advance] ADD [cashConfirmState] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Advance', 'cashConfirmedAt') IS NULL ALTER TABLE [dbo].[Advance] ADD [cashConfirmedAt] DATETIME2 NULL;
IF COL_LENGTH('dbo.Advance', 'cashConfirmedByUserId') IS NULL ALTER TABLE [dbo].[Advance] ADD [cashConfirmedByUserId] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.Advance', 'regularizationReason') IS NULL ALTER TABLE [dbo].[Advance] ADD [regularizationReason] NVARCHAR(1000) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ReservationPayment_pendingCashSessionId_idx' AND object_id = OBJECT_ID('dbo.ReservationPayment'))
  CREATE NONCLUSTERED INDEX [ReservationPayment_pendingCashSessionId_idx] ON [dbo].[ReservationPayment]([pendingCashSessionId]);

-- Textos de condiciones congelados completos (hasta 2000 caracteres en la API): se amplía la columna
-- (NVARCHAR(1000) → NVARCHAR(MAX)). Ampliar no altera los datos existentes.
IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Reservation') AND name = 'cancellationTerms' AND max_length <> -1)
  ALTER TABLE [dbo].[Reservation] ALTER COLUMN [cancellationTerms] NVARCHAR(MAX) NULL;
IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Reservation') AND name = 'noShowTerms' AND max_length <> -1)
  ALTER TABLE [dbo].[Reservation] ALTER COLUMN [noShowTerms] NVARCHAR(MAX) NULL;
