ALTER TABLE `Appointment` ADD COLUMN `packageHoldingId` VARCHAR(191) NULL,
  ADD INDEX `Appointment_packageHoldingId_idx` (`packageHoldingId`);
