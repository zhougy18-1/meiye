CREATE TABLE `ActionLog` (
  `id` VARCHAR(191) NOT NULL,
  `actorId` VARCHAR(191) NOT NULL,
  `actorName` VARCHAR(100) NOT NULL,
  `actorRole` VARCHAR(32) NOT NULL,
  `method` VARCHAR(8) NOT NULL,
  `path` VARCHAR(255) NOT NULL,
  `statusCode` INTEGER NOT NULL,
  `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`), INDEX `ActionLog_occurredAt_idx` (`occurredAt`), INDEX `ActionLog_actorId_occurredAt_idx` (`actorId`, `occurredAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
