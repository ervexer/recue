ALTER TABLE users
    ADD COLUMN english_level varchar(8) REFERENCES difficulty_levels (code),
    ADD COLUMN subtitle_language varchar(16) DEFAULT 'en' REFERENCES subtitle_languages (code);

ALTER TABLE vocabulary_cards ADD COLUMN translated_expression text;
