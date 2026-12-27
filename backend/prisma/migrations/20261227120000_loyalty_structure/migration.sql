-- Clientes y Fidelización · T2 (modelo de datos). Solo DDL, idempotente: no toca datos existentes.
-- Los índices únicos FILTRADOS exigen QUOTED_IDENTIFIER/ANSI_NULLS ON (incidente 2026-10-05).
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

-- ClientTier: branchId opcional (NULL = nivel GLOBAL de fidelización). Para cambiar la nulabilidad
-- se retiran la FK y el índice que dependen de la columna y se recrean idénticos.
IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'[dbo].[ClientTier]') AND name = N'branchId' AND is_nullable = 0)
BEGIN
    IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'ClientTier_branchId_fkey')
        ALTER TABLE [dbo].[ClientTier] DROP CONSTRAINT [ClientTier_branchId_fkey];
    IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'ClientTier_branchId_idx' AND object_id = OBJECT_ID(N'[dbo].[ClientTier]'))
        DROP INDEX [ClientTier_branchId_idx] ON [dbo].[ClientTier];
    ALTER TABLE [dbo].[ClientTier] ALTER COLUMN [branchId] NVARCHAR(1000) NULL;
END;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'ClientTier_branchId_idx' AND object_id = OBJECT_ID(N'[dbo].[ClientTier]'))
    CREATE NONCLUSTERED INDEX [ClientTier_branchId_idx] ON [dbo].[ClientTier]([branchId]);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'ClientTier_branchId_fkey')
    ALTER TABLE [dbo].[ClientTier] ADD CONSTRAINT [ClientTier_branchId_fkey] FOREIGN KEY ([branchId]) REFERENCES [dbo].[Branch]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

IF COL_LENGTH('dbo.ClientTier', 'benefitsJson') IS NULL ALTER TABLE [dbo].[ClientTier] ADD [benefitsJson] NVARCHAR(max) NULL;
IF COL_LENGTH('dbo.ClientTier', 'color') IS NULL ALTER TABLE [dbo].[ClientTier] ADD [color] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.ClientTier', 'icon') IS NULL ALTER TABLE [dbo].[ClientTier] ADD [icon] NVARCHAR(1000) NULL;
IF COL_LENGTH('dbo.ClientTier', 'maxPoints') IS NULL ALTER TABLE [dbo].[ClientTier] ADD [maxPoints] INT NULL;
IF COL_LENGTH('dbo.ClientTier', 'minPoints') IS NULL ALTER TABLE [dbo].[ClientTier] ADD [minPoints] INT NULL;
IF COL_LENGTH('dbo.ClientTier', 'pointsMultiplier') IS NULL ALTER TABLE [dbo].[ClientTier] ADD [pointsMultiplier] DECIMAL(6,2) NOT NULL CONSTRAINT [ClientTier_pointsMultiplier_df] DEFAULT 1;
IF COL_LENGTH('dbo.ClientTier', 'sortOrder') IS NULL ALTER TABLE [dbo].[ClientTier] ADD [sortOrder] INT NOT NULL CONSTRAINT [ClientTier_sortOrder_df] DEFAULT 0;

IF OBJECT_ID(N'[dbo].[LoyaltyAccount]', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[LoyaltyAccount] (
        [id] NVARCHAR(1000) NOT NULL,
        [guestId] NVARCHAR(1000) NOT NULL,
        [redeemableBalance] INT NOT NULL CONSTRAINT [LoyaltyAccount_redeemableBalance_df] DEFAULT 0,
        [categoryPoints] INT NOT NULL CONSTRAINT [LoyaltyAccount_categoryPoints_df] DEFAULT 0,
        [lifetimeEarned] INT NOT NULL CONSTRAINT [LoyaltyAccount_lifetimeEarned_df] DEFAULT 0,
        [lifetimeRedeemed] INT NOT NULL CONSTRAINT [LoyaltyAccount_lifetimeRedeemed_df] DEFAULT 0,
        [lifetimeExpired] INT NOT NULL CONSTRAINT [LoyaltyAccount_lifetimeExpired_df] DEFAULT 0,
        [tierId] NVARCHAR(1000),
        [tierSince] DATETIME2,
        [status] NVARCHAR(1000) NOT NULL CONSTRAINT [LoyaltyAccount_status_df] DEFAULT 'ACTIVE',
        [enrolledAt] DATETIME2 NOT NULL CONSTRAINT [LoyaltyAccount_enrolledAt_df] DEFAULT CURRENT_TIMESTAMP,
        [lastActivityAt] DATETIME2,
        [version] INT NOT NULL CONSTRAINT [LoyaltyAccount_version_df] DEFAULT 0,
        [createdAt] DATETIME2 NOT NULL CONSTRAINT [LoyaltyAccount_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
        [updatedAt] DATETIME2 NOT NULL,
        CONSTRAINT [LoyaltyAccount_pkey] PRIMARY KEY CLUSTERED ([id]),
        CONSTRAINT [LoyaltyAccount_guestId_key] UNIQUE NONCLUSTERED ([guestId])
    );
END;

IF OBJECT_ID(N'[dbo].[LoyaltyMovement]', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[LoyaltyMovement] (
        [id] NVARCHAR(1000) NOT NULL,
        [code] NVARCHAR(30) NOT NULL,
        [accountId] NVARCHAR(1000) NOT NULL,
        [guestId] NVARCHAR(1000) NOT NULL,
        [branchId] NVARCHAR(1000),
        [type] NVARCHAR(1000) NOT NULL,
        [originType] NVARCHAR(1000) NOT NULL,
        [originId] NVARCHAR(1000),
        [originRef] NVARCHAR(1000),
        [dedupeKey] NVARCHAR(200),
        [points] INT NOT NULL,
        [redeemableDelta] INT NOT NULL CONSTRAINT [LoyaltyMovement_redeemableDelta_df] DEFAULT 0,
        [categoryDelta] INT NOT NULL CONSTRAINT [LoyaltyMovement_categoryDelta_df] DEFAULT 0,
        [redeemableBefore] INT NOT NULL,
        [redeemableAfter] INT NOT NULL,
        [categoryBefore] INT NOT NULL,
        [categoryAfter] INT NOT NULL,
        [eligibleAmount] DECIMAL(12,2),
        [multiplier] DECIMAL(6,2),
        [ruleSnapshot] NVARCHAR(max),
        [tierIdAtTime] NVARCHAR(1000),
        [tierNameAtTime] NVARCHAR(1000),
        [expiresAt] DATETIME2,
        [remainingPoints] INT,
        [reversalOfId] NVARCHAR(1000),
        [status] NVARCHAR(1000) NOT NULL CONSTRAINT [LoyaltyMovement_status_df] DEFAULT 'CONFIRMED',
        [reason] NVARCHAR(500),
        [userId] NVARCHAR(1000),
        [userName] NVARCHAR(1000),
        [isSystem] BIT NOT NULL CONSTRAINT [LoyaltyMovement_isSystem_df] DEFAULT 0,
        [masterKeyUsed] BIT NOT NULL CONSTRAINT [LoyaltyMovement_masterKeyUsed_df] DEFAULT 0,
        [createdAt] DATETIME2 NOT NULL CONSTRAINT [LoyaltyMovement_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [LoyaltyMovement_pkey] PRIMARY KEY CLUSTERED ([id]),
        CONSTRAINT [LoyaltyMovement_code_key] UNIQUE NONCLUSTERED ([code])
    );
END;

IF OBJECT_ID(N'[dbo].[LoyaltyLotUsage]', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[LoyaltyLotUsage] (
        [id] NVARCHAR(1000) NOT NULL,
        [lotId] NVARCHAR(1000) NOT NULL,
        [consumerId] NVARCHAR(1000) NOT NULL,
        [points] INT NOT NULL,
        [createdAt] DATETIME2 NOT NULL CONSTRAINT [LoyaltyLotUsage_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [LoyaltyLotUsage_pkey] PRIMARY KEY CLUSTERED ([id])
    );
END;

IF OBJECT_ID(N'[dbo].[LoyaltyCounter]', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[LoyaltyCounter] (
        [key] NVARCHAR(50) NOT NULL,
        [value] INT NOT NULL CONSTRAINT [LoyaltyCounter_value_df] DEFAULT 0,
        CONSTRAINT [LoyaltyCounter_pkey] PRIMARY KEY CLUSTERED ([key])
    );
END;

IF OBJECT_ID(N'[dbo].[LoyaltyReward]', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[LoyaltyReward] (
        [id] NVARCHAR(1000) NOT NULL,
        [branchId] NVARCHAR(1000),
        [name] NVARCHAR(1000) NOT NULL,
        [description] NVARCHAR(1000),
        [type] NVARCHAR(1000) NOT NULL,
        [pointsCost] INT NOT NULL,
        [value] DECIMAL(10,2),
        [valueUnit] NVARCHAR(1000),
        [productId] NVARCHAR(1000),
        [rateId] NVARCHAR(1000),
        [serviceConceptId] NVARCHAR(1000),
        [roomTypeId] NVARCHAR(1000),
        [tierIdsJson] NVARCHAR(max),
        [validFrom] DATETIME2,
        [validTo] DATETIME2,
        [available] BIT NOT NULL CONSTRAINT [LoyaltyReward_available_df] DEFAULT 1,
        [usageLimitTotal] INT,
        [usageLimitPerGuest] INT,
        [usageCount] INT NOT NULL CONSTRAINT [LoyaltyReward_usageCount_df] DEFAULT 0,
        [restrictions] NVARCHAR(max),
        [combinable] BIT NOT NULL CONSTRAINT [LoyaltyReward_combinable_df] DEFAULT 0,
        [compatibilityJson] NVARCHAR(max),
        [status] NVARCHAR(1000) NOT NULL CONSTRAINT [LoyaltyReward_status_df] DEFAULT 'inactive',
        [createdByUserId] NVARCHAR(1000),
        [createdAt] DATETIME2 NOT NULL CONSTRAINT [LoyaltyReward_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
        [updatedAt] DATETIME2 NOT NULL,
        CONSTRAINT [LoyaltyReward_pkey] PRIMARY KEY CLUSTERED ([id])
    );
END;

IF OBJECT_ID(N'[dbo].[LoyaltyRedemption]', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[LoyaltyRedemption] (
        [id] NVARCHAR(1000) NOT NULL,
        [rewardId] NVARCHAR(1000) NOT NULL,
        [accountId] NVARCHAR(1000) NOT NULL,
        [guestId] NVARCHAR(1000) NOT NULL,
        [branchId] NVARCHAR(1000),
        [movementId] NVARCHAR(1000) NOT NULL,
        [pointsUsed] INT NOT NULL,
        [valueGranted] DECIMAL(10,2),
        [status] NVARCHAR(1000) NOT NULL CONSTRAINT [LoyaltyRedemption_status_df] DEFAULT 'REGISTERED',
        [operationRef] NVARCHAR(1000),
        [userId] NVARCHAR(1000),
        [createdAt] DATETIME2 NOT NULL CONSTRAINT [LoyaltyRedemption_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [LoyaltyRedemption_pkey] PRIMARY KEY CLUSTERED ([id]),
        CONSTRAINT [LoyaltyRedemption_movementId_key] UNIQUE NONCLUSTERED ([movementId])
    );
END;

IF OBJECT_ID(N'[dbo].[Promotion]', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[Promotion] (
        [id] NVARCHAR(1000) NOT NULL,
        [branchId] NVARCHAR(1000),
        [name] NVARCHAR(1000) NOT NULL,
        [description] NVARCHAR(1000),
        [code] NVARCHAR(50),
        [status] NVARCHAR(1000) NOT NULL CONSTRAINT [Promotion_status_df] DEFAULT 'DRAFT',
        [channelsJson] NVARCHAR(max),
        [audience] NVARCHAR(1000) NOT NULL CONSTRAINT [Promotion_audience_df] DEFAULT 'ALL',
        [tierIdsJson] NVARCHAR(max),
        [conditionsMatch] NVARCHAR(1000) NOT NULL CONSTRAINT [Promotion_conditionsMatch_df] DEFAULT 'ALL',
        [conditionsJson] NVARCHAR(max),
        [benefitsJson] NVARCHAR(max),
        [startsAt] DATETIME2,
        [endsAt] DATETIME2,
        [excludedDatesJson] NVARCHAR(max),
        [scheduleJson] NVARCHAR(max),
        [usageLimitTotal] INT,
        [usageLimitPerGuest] INT,
        [usageCount] INT NOT NULL CONSTRAINT [Promotion_usageCount_df] DEFAULT 0,
        [combinableWithPromotions] BIT NOT NULL CONSTRAINT [Promotion_combinableWithPromotions_df] DEFAULT 0,
        [combinableWithTierDiscount] BIT NOT NULL CONSTRAINT [Promotion_combinableWithTierDiscount_df] DEFAULT 0,
        [combinableWithRedemptions] BIT NOT NULL CONSTRAINT [Promotion_combinableWithRedemptions_df] DEFAULT 0,
        [priority] INT NOT NULL CONSTRAINT [Promotion_priority_df] DEFAULT 0,
        [createdByUserId] NVARCHAR(1000),
        [createdAt] DATETIME2 NOT NULL CONSTRAINT [Promotion_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
        [updatedAt] DATETIME2 NOT NULL,
        CONSTRAINT [Promotion_pkey] PRIMARY KEY CLUSTERED ([id])
    );
END;

IF OBJECT_ID(N'[dbo].[PromotionUsage]', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[PromotionUsage] (
        [id] NVARCHAR(1000) NOT NULL,
        [promotionId] NVARCHAR(1000) NOT NULL,
        [guestId] NVARCHAR(1000),
        [branchId] NVARCHAR(1000),
        [originType] NVARCHAR(1000) NOT NULL,
        [originId] NVARCHAR(100) NOT NULL,
        [createdAt] DATETIME2 NOT NULL CONSTRAINT [PromotionUsage_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [PromotionUsage_pkey] PRIMARY KEY CLUSTERED ([id]),
        CONSTRAINT [PromotionUsage_promotionId_originType_originId_key] UNIQUE NONCLUSTERED ([promotionId],[originType],[originId])
    );
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyAccount_tierId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyAccount]'))
    CREATE NONCLUSTERED INDEX [LoyaltyAccount_tierId_idx] ON [dbo].[LoyaltyAccount]([tierId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyAccount_status_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyAccount]'))
    CREATE NONCLUSTERED INDEX [LoyaltyAccount_status_idx] ON [dbo].[LoyaltyAccount]([status]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_accountId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE NONCLUSTERED INDEX [LoyaltyMovement_accountId_idx] ON [dbo].[LoyaltyMovement]([accountId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_guestId_createdAt_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE NONCLUSTERED INDEX [LoyaltyMovement_guestId_createdAt_idx] ON [dbo].[LoyaltyMovement]([guestId], [createdAt]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_branchId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE NONCLUSTERED INDEX [LoyaltyMovement_branchId_idx] ON [dbo].[LoyaltyMovement]([branchId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_type_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE NONCLUSTERED INDEX [LoyaltyMovement_type_idx] ON [dbo].[LoyaltyMovement]([type]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_originType_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE NONCLUSTERED INDEX [LoyaltyMovement_originType_idx] ON [dbo].[LoyaltyMovement]([originType]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_createdAt_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE NONCLUSTERED INDEX [LoyaltyMovement_createdAt_idx] ON [dbo].[LoyaltyMovement]([createdAt]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_expiresAt_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE NONCLUSTERED INDEX [LoyaltyMovement_expiresAt_idx] ON [dbo].[LoyaltyMovement]([expiresAt]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_reversalOfId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE NONCLUSTERED INDEX [LoyaltyMovement_reversalOfId_idx] ON [dbo].[LoyaltyMovement]([reversalOfId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_dedupeKey_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE NONCLUSTERED INDEX [LoyaltyMovement_dedupeKey_idx] ON [dbo].[LoyaltyMovement]([dedupeKey]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyLotUsage_lotId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyLotUsage]'))
    CREATE NONCLUSTERED INDEX [LoyaltyLotUsage_lotId_idx] ON [dbo].[LoyaltyLotUsage]([lotId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyLotUsage_consumerId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyLotUsage]'))
    CREATE NONCLUSTERED INDEX [LoyaltyLotUsage_consumerId_idx] ON [dbo].[LoyaltyLotUsage]([consumerId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyReward_branchId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyReward]'))
    CREATE NONCLUSTERED INDEX [LoyaltyReward_branchId_idx] ON [dbo].[LoyaltyReward]([branchId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyReward_status_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyReward]'))
    CREATE NONCLUSTERED INDEX [LoyaltyReward_status_idx] ON [dbo].[LoyaltyReward]([status]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyReward_type_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyReward]'))
    CREATE NONCLUSTERED INDEX [LoyaltyReward_type_idx] ON [dbo].[LoyaltyReward]([type]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyRedemption_rewardId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyRedemption]'))
    CREATE NONCLUSTERED INDEX [LoyaltyRedemption_rewardId_idx] ON [dbo].[LoyaltyRedemption]([rewardId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyRedemption_guestId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyRedemption]'))
    CREATE NONCLUSTERED INDEX [LoyaltyRedemption_guestId_idx] ON [dbo].[LoyaltyRedemption]([guestId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyRedemption_branchId_idx' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyRedemption]'))
    CREATE NONCLUSTERED INDEX [LoyaltyRedemption_branchId_idx] ON [dbo].[LoyaltyRedemption]([branchId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'Promotion_branchId_idx' AND object_id = OBJECT_ID(N'[dbo].[Promotion]'))
    CREATE NONCLUSTERED INDEX [Promotion_branchId_idx] ON [dbo].[Promotion]([branchId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'Promotion_status_idx' AND object_id = OBJECT_ID(N'[dbo].[Promotion]'))
    CREATE NONCLUSTERED INDEX [Promotion_status_idx] ON [dbo].[Promotion]([status]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'Promotion_code_idx' AND object_id = OBJECT_ID(N'[dbo].[Promotion]'))
    CREATE NONCLUSTERED INDEX [Promotion_code_idx] ON [dbo].[Promotion]([code]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'PromotionUsage_guestId_idx' AND object_id = OBJECT_ID(N'[dbo].[PromotionUsage]'))
    CREATE NONCLUSTERED INDEX [PromotionUsage_guestId_idx] ON [dbo].[PromotionUsage]([guestId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'ClientTier_sortOrder_idx' AND object_id = OBJECT_ID(N'[dbo].[ClientTier]'))
    EXEC(N'CREATE NONCLUSTERED INDEX [ClientTier_sortOrder_idx] ON [dbo].[ClientTier]([sortOrder]);');

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'LoyaltyAccount_guestId_fkey')
    ALTER TABLE [dbo].[LoyaltyAccount] ADD CONSTRAINT [LoyaltyAccount_guestId_fkey] FOREIGN KEY ([guestId]) REFERENCES [dbo].[Guest]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'LoyaltyAccount_tierId_fkey')
    ALTER TABLE [dbo].[LoyaltyAccount] ADD CONSTRAINT [LoyaltyAccount_tierId_fkey] FOREIGN KEY ([tierId]) REFERENCES [dbo].[ClientTier]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'LoyaltyMovement_accountId_fkey')
    ALTER TABLE [dbo].[LoyaltyMovement] ADD CONSTRAINT [LoyaltyMovement_accountId_fkey] FOREIGN KEY ([accountId]) REFERENCES [dbo].[LoyaltyAccount]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'LoyaltyMovement_reversalOfId_fkey')
    ALTER TABLE [dbo].[LoyaltyMovement] ADD CONSTRAINT [LoyaltyMovement_reversalOfId_fkey] FOREIGN KEY ([reversalOfId]) REFERENCES [dbo].[LoyaltyMovement]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'LoyaltyLotUsage_lotId_fkey')
    ALTER TABLE [dbo].[LoyaltyLotUsage] ADD CONSTRAINT [LoyaltyLotUsage_lotId_fkey] FOREIGN KEY ([lotId]) REFERENCES [dbo].[LoyaltyMovement]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'LoyaltyLotUsage_consumerId_fkey')
    ALTER TABLE [dbo].[LoyaltyLotUsage] ADD CONSTRAINT [LoyaltyLotUsage_consumerId_fkey] FOREIGN KEY ([consumerId]) REFERENCES [dbo].[LoyaltyMovement]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'LoyaltyRedemption_rewardId_fkey')
    ALTER TABLE [dbo].[LoyaltyRedemption] ADD CONSTRAINT [LoyaltyRedemption_rewardId_fkey] FOREIGN KEY ([rewardId]) REFERENCES [dbo].[LoyaltyReward]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'LoyaltyRedemption_accountId_fkey')
    ALTER TABLE [dbo].[LoyaltyRedemption] ADD CONSTRAINT [LoyaltyRedemption_accountId_fkey] FOREIGN KEY ([accountId]) REFERENCES [dbo].[LoyaltyAccount]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'LoyaltyRedemption_movementId_fkey')
    ALTER TABLE [dbo].[LoyaltyRedemption] ADD CONSTRAINT [LoyaltyRedemption_movementId_fkey] FOREIGN KEY ([movementId]) REFERENCES [dbo].[LoyaltyMovement]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'PromotionUsage_promotionId_fkey')
    ALTER TABLE [dbo].[PromotionUsage] ADD CONSTRAINT [PromotionUsage_promotionId_fkey] FOREIGN KEY ([promotionId]) REFERENCES [dbo].[Promotion]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Únicos filtrados: un mismo evento no puede generar dos movimientos; jerarquía única entre niveles
-- globales; código promocional único cuando existe.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'LoyaltyMovement_dedupeKey_uq' AND object_id = OBJECT_ID(N'[dbo].[LoyaltyMovement]'))
    CREATE UNIQUE NONCLUSTERED INDEX [LoyaltyMovement_dedupeKey_uq] ON [dbo].[LoyaltyMovement]([dedupeKey]) WHERE [dedupeKey] IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'ClientTier_global_sortOrder_uq' AND object_id = OBJECT_ID(N'[dbo].[ClientTier]'))
    EXEC(N'CREATE UNIQUE NONCLUSTERED INDEX [ClientTier_global_sortOrder_uq] ON [dbo].[ClientTier]([sortOrder]) WHERE [branchId] IS NULL;');
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'Promotion_code_uq' AND object_id = OBJECT_ID(N'[dbo].[Promotion]'))
    CREATE UNIQUE NONCLUSTERED INDEX [Promotion_code_uq] ON [dbo].[Promotion]([code]) WHERE [code] IS NOT NULL;
