-- AlterTable
ALTER TABLE `MemberOutreach` ADD COLUMN `grantId` INTEGER NULL;

-- AlterTable
ALTER TABLE `AiCall` ADD COLUMN `contactKey` CHAR(64) NULL;

-- CreateTable
CREATE TABLE `OutreachPolicy` (
    `id` INTEGER NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `modelEnabled` BOOLEAN NOT NULL DEFAULT false,
    `revision` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `OutreachConsentEvent` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `contactKey` CHAR(64) NOT NULL,
    `subjectKey` CHAR(64) NOT NULL,
    `action` VARCHAR(24) NOT NULL,
    `happenedAt` DATETIME(3) NOT NULL,
    `recordedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `recordedBy` VARCHAR(191) NOT NULL,
    `channel` VARCHAR(20) NOT NULL,
    `purpose` VARCHAR(64) NOT NULL,
    `noticeVersion` VARCHAR(24) NOT NULL,
    `allowedInfo` VARCHAR(120) NOT NULL,
    `source` VARCHAR(32) NOT NULL,
    `evidenceDigest` CHAR(64) NULL,

    UNIQUE INDEX `OutreachConsentEvent_evidenceDigest_key`(`evidenceDigest`),
    INDEX `OutreachConsentEvent_contactKey_action_id_idx`(`contactKey`, `action`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `AiCall_contactKey_sentAt_idx` ON `AiCall`(`contactKey`, `sentAt`);

-- CreateIndex
CREATE INDEX `AiCall_sentAt_dismissedAt_copyCheckedAt_idx` ON `AiCall`(`sentAt`, `dismissedAt`, `copyCheckedAt`);

-- Disabled until the shop owner explicitly enables outreach. No grant is inferred.
INSERT INTO OutreachPolicy (id) VALUES (1);

-- Retain existing contact limits and refusals even if a member is later purged.
UPDATE AiCall a JOIN Member m ON m.id = a.memberId
SET a.contactKey = SHA2(CONCAT('wechat|', m.phone), 256)
WHERE m.phone REGEXP '^1[3-9][0-9]{9}$';

INSERT INTO OutreachConsentEvent
  (contactKey, subjectKey, action, happenedAt, recordedBy, channel, purpose, noticeVersion, allowedInfo, source)
SELECT SHA2(IF(m.phone REGEXP '^1[3-9][0-9]{9}$', CONCAT('wechat|',m.phone), CONCAT('unverified|',m.id)),256),
  SHA2(CONCAT('member|',m.id),256), 'STOP', COALESCE(p.consentAt,p.updatedAt), p.updatedBy,
  'WECHAT','FOLLOWUP','legacy','NONE','LEGACY'
FROM MemberOutreach p JOIN Member m ON m.id = p.memberId WHERE p.consent = 'OPTED_OUT';

-- Legacy grants lack the reviewed scope and consent timestamp. Require renewed evidence.
UPDATE MemberOutreach SET consent='UNKNOWN', consentAt=NULL, consentSource=NULL,
  evidenceRef=NULL, noticeVersion=NULL, revision=revision+1 WHERE consent='OPTED_IN';
