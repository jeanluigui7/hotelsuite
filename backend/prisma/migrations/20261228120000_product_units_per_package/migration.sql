-- Cantidad por paquete del artículo (solo para Ingresar productos). Solo DDL, aditiva e idempotente.
IF COL_LENGTH('dbo.Product', 'unitsPerPackage') IS NULL ALTER TABLE [dbo].[Product] ADD [unitsPerPackage] INT NOT NULL CONSTRAINT [Product_unitsPerPackage_df] DEFAULT 1;
