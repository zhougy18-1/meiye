-- Roll application code back without removing the new tables or these guards.
INSERT INTO OutreachPolicy (id) VALUES (1)
  ON DUPLICATE KEY UPDATE enabled=FALSE, modelEnabled=FALSE, revision=revision+1;
ALTER TABLE Service ADD COLUMN outreachApprovedName VARCHAR(64) NULL;
ALTER TABLE AiCall ADD COLUMN dismissedBy VARCHAR(191) NULL, ADD COLUMN dismissReason VARCHAR(32) NULL;
ALTER TABLE MemberOutreach ADD COLUMN reverifyAfter DATETIME(3) NULL;

-- The previous build cannot prove that a profile was never deactivated.
UPDATE MemberOutreach SET consent='UNKNOWN', consentAt=NULL, consentSource=NULL,
  evidenceRef=NULL, noticeVersion=NULL, grantId=NULL, reverifyAfter=UTC_TIMESTAMP(3),
  revision=revision+1, updatedAt=UTC_TIMESTAMP(3) WHERE consent='OPTED_IN';

-- Keep this trigger last, without a trailing delimiter. Verified via mysqldump restore.
CREATE TRIGGER outreach_identity_changed AFTER UPDATE ON Member FOR EACH ROW
  UPDATE MemberOutreach SET consent='UNKNOWN', consentAt=NULL, consentSource=NULL,
    evidenceRef=NULL, noticeVersion=NULL, grantId=NULL, reverifyAfter=UTC_TIMESTAMP(3),
    revision=revision+1, updatedAt=UTC_TIMESTAMP(3)
  WHERE memberId=NEW.id AND consent<>'OPTED_OUT'
    AND (NOT (BINARY OLD.phone <=> BINARY NEW.phone) OR OLD.status<>NEW.status)
