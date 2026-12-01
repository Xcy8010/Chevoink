ALTER TABLE admin_email_templates ADD COLUMN event_key TEXT, ADD COLUMN library_settings JSONB;
CREATE UNIQUE INDEX admin_email_templates_event_key_key ON admin_email_templates(event_key);
ALTER TABLE governance_mail ADD COLUMN template_snapshot JSONB;
