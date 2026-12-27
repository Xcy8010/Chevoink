CREATE TABLE ink_assistant_accounts (
  owner varchar(64) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  review_at timestamptz,
  due_at timestamptz
);
CREATE INDEX ink_assistant_review ON ink_assistant_accounts (review_at, owner) WHERE review_at IS NOT NULL;
CREATE INDEX ink_assistant_due ON ink_assistant_accounts (due_at, owner) WHERE due_at IS NOT NULL;

CREATE TABLE ink_assistant_turns (
  owner varchar(64) NOT NULL REFERENCES ink_assistant_accounts(owner) ON DELETE CASCADE,
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  attachment bytea CHECK (octet_length(attachment) BETWEEN 1 AND 10485760),
  secondary bytea CHECK (secondary IS NULL OR (attachment IS NOT NULL AND octet_length(secondary) BETWEEN 1 AND 10485760)),
  recheck_at timestamptz,
  checks int NOT NULL DEFAULT 0,
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (owner, id)
);
CREATE INDEX ink_assistant_pending ON ink_assistant_turns (recheck_at, owner, id) WHERE recheck_at IS NOT NULL;
CREATE UNIQUE INDEX ink_assistant_scroll ON ink_assistant_turns (owner, seq DESC);

-- A transcript reset never releases provider dispatch IDs or known debits.
-- Keep the original idempotency and debit witness independent of editable
-- profile data. No prompt, reply or artwork belongs in these two tables.
CREATE TABLE ink_assistant_issued (
  owner varchar(64) NOT NULL,
  request_id uuid NOT NULL,
  PRIMARY KEY (owner, request_id)
);
CREATE TABLE ink_assistant_charges (
  owner varchar(64) NOT NULL,
  request_id uuid NOT NULL,
  receipt varchar(256) NOT NULL,
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (owner, request_id),
  UNIQUE (owner, receipt),
  FOREIGN KEY (owner, request_id) REFERENCES ink_assistant_issued(owner, request_id) ON DELETE RESTRICT
);

-- A pending drawing exists before image_operations is created. No provider
-- URL, signed bearer link, model prompt or credentials are stored here.
CREATE TABLE ink_assistant_drawings (
  owner varchar(64) NOT NULL REFERENCES ink_assistant_accounts(owner) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  operation_id varchar(100) NOT NULL UNIQUE,
  asset_id uuid UNIQUE,
  pixels bytea,
  digest varchar(64),
  dismissed boolean NOT NULL DEFAULT false,
  applied boolean NOT NULL DEFAULT false,
  created timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, request_id),
  FOREIGN KEY (owner, request_id) REFERENCES ink_assistant_issued(owner, request_id) ON DELETE RESTRICT,
  CHECK (pixels IS NULL OR octet_length(pixels) BETWEEN 1 AND 10485760),
  CHECK ((asset_id IS NULL) = (digest IS NULL)),
  CHECK ((pixels IS NOT NULL) = (asset_id IS NOT NULL AND (NOT dismissed OR applied))),
  CHECK (NOT applied OR asset_id IS NOT NULL)
);
CREATE INDEX ink_assistant_drawings_active ON ink_assistant_drawings (owner) WHERE NOT dismissed;

-- Device subscriptions are bound to the authenticated session, never to a
-- device id supplied by a notification client. Only encrypted destinations.
CREATE TABLE ink_assistant_devices (
  owner varchar(64) NOT NULL REFERENCES ink_assistant_accounts(owner) ON DELETE CASCADE,
  device varchar(64) NOT NULL REFERENCES account_device_sessions(id) ON DELETE CASCADE,
  version integer NOT NULL,
  endpoint_key varchar(64) UNIQUE,
  secret text,
  PRIMARY KEY (owner, device),
  CHECK ((secret IS NULL) = (endpoint_key IS NULL))
);
CREATE TABLE ink_assistant_notices (
  owner varchar(64) NOT NULL,
  device varchar(64) NOT NULL,
  turn_id uuid NOT NULL,
  is_push boolean NOT NULL,
  ready_at timestamptz NOT NULL DEFAULT now(),
  queued_at timestamptz NOT NULL DEFAULT now(),
  attempts smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, device, turn_id),
  FOREIGN KEY (owner, device) REFERENCES ink_assistant_devices(owner, device) ON DELETE CASCADE,
  FOREIGN KEY (owner, turn_id) REFERENCES ink_assistant_turns(owner, id) ON DELETE CASCADE
);
CREATE INDEX ink_assistant_notices_ready ON ink_assistant_notices (is_push, ready_at);
