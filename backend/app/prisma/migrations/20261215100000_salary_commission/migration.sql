CREATE TABLE `SalaryTier` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(64) NOT NULL,
  `minAmount` DECIMAL(12,2) NOT NULL,
  `maxAmount` DECIMAL(12,2) NULL,
  `baseSalary` DECIMAL(12,2) NOT NULL,
  `commissionRate` DECIMAL(5,4) NOT NULL,
  `sortOrder` INTEGER NOT NULL DEFAULT 0,
  `active` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `SalaryTier_active_sortOrder_idx` (`active`, `sortOrder`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ServiceCommission` (
  `serviceId` VARCHAR(191) NOT NULL,
  `commissionAmount` DECIMAL(10,2) NOT NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`serviceId`),
  CONSTRAINT `ServiceCommission_serviceId_fkey` FOREIGN KEY (`serviceId`) REFERENCES `Service` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `SalaryTier` (`id`,`name`,`minAmount`,`maxAmount`,`baseSalary`,`commissionRate`,`sortOrder`,`active`,`updatedAt`)
VALUES
  ('salary-tier-10000','1万以内','0.00','10000.00','1500.00','0.0400',1,true,CURRENT_TIMESTAMP(3)),
  ('salary-tier-30000','1万以上3万以下','10000.01','29999.99','2000.00','0.0500',2,true,CURRENT_TIMESTAMP(3)),
  ('salary-tier-30000-plus','3万以上','30000.00',NULL,'2500.00','0.0600',3,true,CURRENT_TIMESTAMP(3));

INSERT INTO `ServiceCommission` (`serviceId`,`commissionAmount`,`updatedAt`)
SELECT `id`, CASE WHEN `name` = '大白肌护理' THEN 20.00 ELSE 0.00 END, CURRENT_TIMESTAMP(3)
FROM `Service`;
