DROP TABLE epic_device_local;
DROP INDEX tasks_epic_id;
UPDATE meta SET value = MAX(CAST(value AS INTEGER), 6) WHERE key = 'min_migration';