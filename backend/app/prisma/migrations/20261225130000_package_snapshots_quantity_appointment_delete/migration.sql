-- Additive migration. Backfill identities BEFORE allowing template editing.
ALTER TABLE `PackagePlan` ADD COLUMN `revision` INTEGER NOT NULL DEFAULT 1;
ALTER TABLE `PackageHolding`
  ADD COLUMN `serviceIdSnapshot` VARCHAR(191) NULL,
  ADD COLUMN `serviceNameSnapshot` VARCHAR(191) NULL,
  ADD COLUMN `planActiveSnapshot` BOOLEAN NULL;
UPDATE `PackageHolding` h
  JOIN `PackagePlan` p ON p.id = h.planId
  JOIN `Service` s ON s.id = p.serviceId
  SET h.serviceIdSnapshot = p.serviceId,
      h.serviceNameSnapshot = s.name,
      h.planActiveSnapshot = p.active;
ALTER TABLE `PackageUsage` ADD COLUMN `quantity` INTEGER NOT NULL DEFAULT 1;
ALTER TABLE `Appointment` ADD COLUMN `deletedAt` DATETIME(3) NULL,
  ADD COLUMN `deletedBy` VARCHAR(191) NULL;
