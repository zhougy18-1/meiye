-- Keep this trigger last, without a trailing delimiter. Verified via mysqldump restore.
CREATE TRIGGER outreach_purge_preference AFTER UPDATE ON Member FOR EACH ROW
  DELETE FROM MemberOutreach WHERE memberId=NEW.id AND NEW.status='DELETED'
    AND NEW.phone IS NULL AND NEW.name LIKE '已删除会员-%'
