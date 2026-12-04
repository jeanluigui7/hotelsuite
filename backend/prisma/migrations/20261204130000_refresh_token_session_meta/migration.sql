-- Metadatos de sesión para la herramienta administrativa USUARIOS (sesiones activas).
-- Solo DDL, columnas NULLABLE: las sesiones ya abiertas quedan sin estos datos hasta el próximo login.
ALTER TABLE [dbo].[RefreshToken] ADD [deviceType] NVARCHAR(1000) NULL;
ALTER TABLE [dbo].[RefreshToken] ADD [userAgent] NVARCHAR(512) NULL;
ALTER TABLE [dbo].[RefreshToken] ADD [loginAt] DATETIME2 NULL;
