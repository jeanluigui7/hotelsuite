-- R1-B1 · noches y precio por noche por habitación de reserva. Solo DDL, idempotente.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

IF COL_LENGTH('ReservationRoom', 'nights') IS NULL
  ALTER TABLE [ReservationRoom] ADD [nights] INT NULL;

IF COL_LENGTH('ReservationRoom', 'nightlyPrice') IS NULL
  ALTER TABLE [ReservationRoom] ADD [nightlyPrice] DECIMAL(10,2) NULL;
