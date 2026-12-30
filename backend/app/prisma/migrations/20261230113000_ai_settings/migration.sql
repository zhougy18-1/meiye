-- One encrypted credential per store. The master key remains outside MySQL.
CREATE TABLE `AiSettings` (
  `id` INTEGER NOT NULL,
  `provider` VARCHAR(16) NOT NULL DEFAULT 'bailian',
  `model` VARCHAR(64) NOT NULL DEFAULT 'qwen3.7-flash',
  `workspace` VARCHAR(64) NOT NULL DEFAULT '',
  `sealedKey` TEXT NULL,
  `dailyCents` INTEGER NOT NULL DEFAULT 100,
  `monthlyCents` INTEGER NOT NULL DEFAULT 500,
  `imageRatio` VARCHAR(8) NOT NULL DEFAULT '3:4',
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `OutreachPolicy`
  ADD COLUMN `tierMask` INTEGER NOT NULL DEFAULT 4,
  ADD COLUMN `intervalDays` INTEGER NOT NULL DEFAULT 14,
  ADD COLUMN `replyHours` INTEGER NOT NULL DEFAULT 48,
  ADD COLUMN `dailySendLimit` INTEGER NOT NULL DEFAULT 5;

-- New credentials require explicit configuration and activation.
INSERT INTO OutreachPolicy (id) VALUES (1)
  ON DUPLICATE KEY UPDATE enabled=FALSE, modelEnabled=FALSE, revision=revision+1;
INSERT INTO AiSettings (id) VALUES (1);
