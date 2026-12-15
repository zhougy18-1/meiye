ALTER TABLE `SystemConfig` ADD COLUMN `fullAttendanceBonus` DECIMAL(10,2) NOT NULL DEFAULT 0.00;

CREATE TABLE `SalaryAttendance` (
  `id` VARCHAR(191) NOT NULL,
  `staffId` VARCHAR(191) NOT NULL,
  `month` VARCHAR(7) NOT NULL,
  `fullAttendance` BOOLEAN NOT NULL DEFAULT false,
  `updatedBy` VARCHAR(191) NOT NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `SalaryAttendance_staffId_month_key` (`staffId`, `month`),
  INDEX `SalaryAttendance_month_idx` (`month`),
  CONSTRAINT `SalaryAttendance_staffId_fkey` FOREIGN KEY (`staffId`) REFERENCES `Staff` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
