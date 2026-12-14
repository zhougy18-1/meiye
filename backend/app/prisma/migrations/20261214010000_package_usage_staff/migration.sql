ALTER TABLE `PackageUsage`
  ADD COLUMN `staffId` VARCHAR(191) NULL,
  ADD COLUMN `staffName` VARCHAR(191) NULL,
  ADD COLUMN `remainingAfter` INTEGER NULL,
  ADD INDEX `PackageUsage_staffId_usedAt_idx` (`staffId`, `usedAt`);
