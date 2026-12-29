CREATE TABLE usage_device_local (
 device_id TEXT NOT NULL,
 hour INTEGER NOT NULL,
 provider TEXT NOT NULL,
 session_id TEXT NOT NULL,
 vendor TEXT NOT NULL,
 model TEXT NOT NULL,
 input_tokens INTEGER NOT NULL,
 cache_read_tokens INTEGER NOT NULL,
 cache_write_tokens INTEGER NOT NULL,
 output_tokens INTEGER NOT NULL,
 input_cost REAL,
 cache_read_cost REAL,
 cache_write_cost REAL,
 output_cost REAL,
 cache_savings REAL,
 PRIMARY KEY (device_id, hour, provider, session_id, vendor, model)
 ) STRICT, WITHOUT ROWID;