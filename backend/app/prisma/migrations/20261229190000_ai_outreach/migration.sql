-- CreateTable
CREATE TABLE `MemberOutreach` (
    `memberId` VARCHAR(191) NOT NULL,
    `consent` ENUM('UNKNOWN', 'OPTED_IN', 'OPTED_OUT') NOT NULL DEFAULT 'UNKNOWN',
    `consentAt` DATETIME(3) NULL,
    `consentSource` VARCHAR(32) NULL,
    `evidenceRef` VARCHAR(128) NULL,
    `noticeVersion` VARCHAR(24) NULL,
    `updatedBy` VARCHAR(191) NOT NULL,
    `lastSentAt` DATETIME(3) NULL,
    `lastReplyAt` DATETIME(3) NULL,
    `lastRedSentAt` DATETIME(3) NULL,
    `silentCount` INTEGER NOT NULL DEFAULT 0,
    `pausedUntil` DATETIME(3) NULL,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`memberId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AiCall` (
    `id` VARCHAR(191) NOT NULL,
    `requestKey` VARCHAR(64) NOT NULL,
    `paramsDigest` CHAR(64) NOT NULL,
    `contextDigest` CHAR(64) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `memberId` VARCHAR(191) NULL,
    `kind` ENUM('COPY', 'POSTER') NOT NULL,
    `scene` VARCHAR(32) NOT NULL,
    `promptVersion` VARCHAR(24) NOT NULL,
    `priceVersion` VARCHAR(24) NULL,
    `model` VARCHAR(64) NULL,
    `state` ENUM('RESERVED', 'PENDING', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'LOCAL') NOT NULL DEFAULT 'RESERVED',
    `usedFallback` BOOLEAN NOT NULL DEFAULT false,
    `providerTaskId` VARCHAR(128) NULL,
    `providerReqId` VARCHAR(128) NULL,
    `inputTokens` INTEGER NULL,
    `outputTokens` INTEGER NULL,
    `imageCount` INTEGER NOT NULL DEFAULT 0,
    `reservedMicros` INTEGER NOT NULL DEFAULT 0,
    `costMicros` INTEGER NULL,
    `errorCode` VARCHAR(64) NULL,
    `copyCheckedAt` DATETIME(3) NULL,
    `copiedAt` DATETIME(3) NULL,
    `dismissedAt` DATETIME(3) NULL,
    `sentAt` DATETIME(3) NULL,
    `sentBy` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AiCall_requestKey_key`(`requestKey`),
    UNIQUE INDEX `AiCall_providerTaskId_key`(`providerTaskId`),
    INDEX `AiCall_kind_createdAt_idx`(`kind`, `createdAt`),
    INDEX `AiCall_memberId_sentAt_idx`(`memberId`, `sentAt`),
    INDEX `AiCall_state_createdAt_idx`(`state`, `createdAt`),
    INDEX `AiCall_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `MemberOutreach` ADD CONSTRAINT `MemberOutreach_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AiCall` ADD CONSTRAINT `AiCall_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
