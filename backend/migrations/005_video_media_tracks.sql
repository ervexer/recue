ALTER TABLE videos
    ADD COLUMN IF NOT EXISTS media_tracks jsonb NOT NULL DEFAULT '{}'::jsonb;
