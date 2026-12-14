-- Historical rows were written only after a response, so they are complete.
UPDATE `ActionLog` SET `completedAt` = `occurredAt` WHERE `completedAt` IS NULL AND `statusCode` <> 0;
