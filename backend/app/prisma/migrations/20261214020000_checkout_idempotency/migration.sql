CREATE TABLE `CheckoutRequest` (
  `requestKey` VARCHAR(128) NOT NULL,
  `requestHash` VARCHAR(64) NOT NULL,
  `actorId` VARCHAR(191) NOT NULL,
  `transactionId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`requestKey`), UNIQUE INDEX `CheckoutRequest_transactionId_key` (`transactionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
