ALTER TABLE `User` ADD COLUMN `phone` VARCHAR(11) NULL, ADD UNIQUE INDEX `User_phone_key` (`phone`);
CREATE TABLE `LoginCode` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `phoneHash` VARCHAR(64) NOT NULL,
  `ipHash` VARCHAR(64) NOT NULL,
  `codeHash` VARCHAR(64) NOT NULL,
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expiresAt` DATETIME(3) NOT NULL,
  `consumedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`), INDEX `LoginCode_phoneHash_createdAt_idx` (`phoneHash`, `createdAt`), INDEX `LoginCode_ipHash_createdAt_idx` (`ipHash`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
