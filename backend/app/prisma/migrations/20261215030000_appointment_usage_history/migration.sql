ALTER TABLE `PackageUsage` DROP INDEX `PackageUsage_appointmentId_key`, ADD INDEX `PackageUsage_appointmentId_idx` (`appointmentId`);
