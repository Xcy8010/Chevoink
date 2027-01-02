-- A revision signal is part of the same commit as the manuscript. Never copy
-- chapter text or lock the assistant account on an author's write path.
CREATE TABLE ink_chapter_saves (
  chapter_id varchar(64) PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
  owner varchar(64) NOT NULL,
  novel_id varchar(64) NOT NULL,
  epoch integer NOT NULL,
  revision integer NOT NULL,
  saved_at timestamp(3) NOT NULL,
  ticket bigint GENERATED ALWAYS AS IDENTITY,
  due_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ink_chapter_saves_due ON ink_chapter_saves(due_at, ticket);

CREATE FUNCTION capture_ink_chapter_save() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Restore tools, legacy binaries, and stopped workers never create new work.
  IF current_setting('chevoink.capture_ink_saves', true) IS DISTINCT FROM 'on'
     OR NEW.archived_at IS NOT NULL OR NEW.content = '' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.content IS NOT DISTINCT FROM NEW.content THEN
    RETURN NULL;
  END IF;

  INSERT INTO ink_chapter_saves(chapter_id, owner, novel_id, epoch, revision, saved_at)
    SELECT NEW.id, NEW.author_id, NEW.novel_id, (a.data->>'epoch')::integer, NEW.revision, NEW.updated_at
    FROM ink_assistant_accounts a
    WHERE a.owner = NEW.author_id AND a.data->>'profile' IS NOT NULL
      AND a.data->'contact'->>'mode' IS DISTINCT FROM 'paused'
  ON CONFLICT (chapter_id) DO UPDATE SET
    owner = EXCLUDED.owner, novel_id = EXCLUDED.novel_id, epoch = EXCLUDED.epoch,
    revision = EXCLUDED.revision, saved_at = EXCLUDED.saved_at,
    ticket = DEFAULT, due_at = EXCLUDED.due_at;
  RETURN NULL;
END
$$;

CREATE TRIGGER ink_chapter_content_saved
  AFTER INSERT OR UPDATE OF content ON chapters
  FOR EACH ROW EXECUTE FUNCTION capture_ink_chapter_save();
