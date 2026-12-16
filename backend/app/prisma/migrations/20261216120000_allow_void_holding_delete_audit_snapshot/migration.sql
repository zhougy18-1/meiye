-- 已作废/退款次卡可由老板删除，但审计台账必须保留。
ALTER TABLE `PackageRefundAudit`
  DROP FOREIGN KEY `PackageRefundAudit_holdingId_fkey`;

ALTER TABLE `PackageRefundAudit`
  MODIFY `holdingId` VARCHAR(191) NULL,
  ADD COLUMN `holdingSnapshot` JSON NULL;

ALTER TABLE `PackageRefundAudit`
  ADD CONSTRAINT `PackageRefundAudit_holdingId_fkey`
  FOREIGN KEY (`holdingId`) REFERENCES `PackageHolding`(`id`)
  ON DELETE SET NULL ON UPDATE CASCADE;
