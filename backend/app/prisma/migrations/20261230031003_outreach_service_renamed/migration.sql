-- Keep this trigger last, without a trailing delimiter. Verified via mysqldump restore.
CREATE TRIGGER outreach_service_renamed BEFORE UPDATE ON Service FOR EACH ROW
  SET NEW.outreachApprovedName=IF(BINARY NEW.name=BINARY OLD.name,NEW.outreachApprovedName,NULL)
