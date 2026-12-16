ALTER TABLE viewing_progress
    ADD COLUMN watched boolean NOT NULL DEFAULT false,
    ADD COLUMN client_time bigint NOT NULL DEFAULT 0;

ALTER TABLE vocabulary_cards
    ADD COLUMN transcription text,
    ADD COLUMN examples text;
