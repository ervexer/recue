CREATE TABLE users (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name varchar(120) NOT NULL DEFAULT 'Guest',
    email varchar(254),
    password_hash varchar(255),
    role varchar(24) NOT NULL DEFAULT 'guest' CHECK (role IN ('guest', 'member', 'admin')),
    collections_revision integer NOT NULL DEFAULT 0 CHECK (collections_revision >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (role = 'guest' OR email IS NOT NULL)
);

CREATE UNIQUE INDEX users_email_ci ON users (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE browser_sessions (
    id uuid PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX browser_sessions_user ON browser_sessions (user_id);

CREATE TABLE videos (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id bigint REFERENCES users (id) ON DELETE CASCADE,
    source_key text NOT NULL,
    title varchar(255) NOT NULL,
    video_type varchar(16) NOT NULL CHECK (video_type IN ('film', 'series', 'episode', 'upload')),
    duration_ms bigint CHECK (duration_ms > 0),
    file_url text,
    processing_status varchar(24) NOT NULL DEFAULT 'pending'
        CHECK (processing_status IN ('pending', 'uploading', 'processing', 'ready', 'failed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, source_key),
    UNIQUE (owner_id, id)
);
CREATE UNIQUE INDEX videos_public_source ON videos (source_key) WHERE owner_id IS NULL;
CREATE INDEX videos_public_title ON videos (lower(title)) WHERE owner_id IS NULL;

CREATE TABLE genres (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name varchar(80) NOT NULL UNIQUE
);

CREATE TABLE difficulty_levels (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code varchar(8) NOT NULL UNIQUE,
    sort_order smallint NOT NULL UNIQUE
);

CREATE TABLE catalog_entries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    video_id bigint NOT NULL UNIQUE REFERENCES videos (id) ON DELETE CASCADE,
    genre_id bigint REFERENCES genres (id),
    level_id bigint REFERENCES difficulty_levels (id),
    description text,
    cover_url text,
    release_year smallint CHECK (release_year BETWEEN 1880 AND 2200),
    release_end_year smallint,
    seasons smallint CHECK (seasons > 0),
    sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
    publication_status varchar(24) NOT NULL DEFAULT 'draft'
        CHECK (publication_status IN ('draft', 'published', 'archived')),
    CHECK (release_end_year IS NULL OR (
        release_year IS NOT NULL AND release_end_year BETWEEN release_year AND 2200
    ))
);
CREATE INDEX catalog_publication_order ON catalog_entries (publication_status, sort_order, id);
CREATE INDEX catalog_difficulty ON catalog_entries (level_id);

CREATE TABLE catalog_entry_genres (
    catalog_entry_id bigint NOT NULL REFERENCES catalog_entries (id) ON DELETE CASCADE,
    genre_id bigint NOT NULL REFERENCES genres (id),
    PRIMARY KEY (catalog_entry_id, genre_id)
);
CREATE INDEX catalog_entry_genres_genre ON catalog_entry_genres (genre_id, catalog_entry_id);

CREATE TABLE viewing_progress (
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    video_id bigint NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
    position_ms bigint NOT NULL DEFAULT 0 CHECK (position_ms >= 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, video_id)
);
CREATE INDEX viewing_progress_video ON viewing_progress (video_id);

CREATE TABLE saved_videos (
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    video_id bigint NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
    saved_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, video_id)
);
CREATE INDEX saved_videos_video ON saved_videos (video_id);

CREATE TABLE upload_sessions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL,
    video_id bigint NOT NULL,
    received_parts jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(received_parts) = 'array'),
    status varchar(24) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'uploading', 'processing', 'complete', 'failed', 'cancelled')),
    error_message text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, video_id) REFERENCES videos (owner_id, id) ON DELETE CASCADE
);
CREATE INDEX upload_sessions_video ON upload_sessions (user_id, video_id);

CREATE TABLE scenes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    video_id bigint NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
    title varchar(255) NOT NULL,
    start_ms bigint NOT NULL CHECK (start_ms >= 0),
    end_ms bigint NOT NULL CHECK (end_ms > start_ms)
);
CREATE INDEX scenes_video_timing ON scenes (video_id, start_ms);

CREATE TABLE subtitle_languages (
    code varchar(16) PRIMARY KEY,
    name varchar(80) NOT NULL
);

CREATE TABLE subtitle_tracks (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    video_id bigint NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
    language_code varchar(16) NOT NULL REFERENCES subtitle_languages (code),
    file_format varchar(8) NOT NULL CHECK (file_format IN ('srt', 'vtt')),
    file_url text,
    offset_ms integer NOT NULL DEFAULT 0,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (video_id, language_code, version)
);
CREATE INDEX subtitle_tracks_language ON subtitle_tracks (language_code);

CREATE TABLE subtitle_cues (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    track_id bigint NOT NULL REFERENCES subtitle_tracks (id) ON DELETE CASCADE,
    position integer NOT NULL CHECK (position >= 0),
    cue_text text NOT NULL,
    start_ms bigint NOT NULL CHECK (start_ms >= 0),
    end_ms bigint NOT NULL CHECK (end_ms > start_ms),
    UNIQUE (track_id, position)
);
CREATE INDEX subtitle_cues_timing ON subtitle_cues (track_id, start_ms);

CREATE TABLE phrase_analyses (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    cue_id bigint NOT NULL REFERENCES subtitle_cues (id) ON DELETE CASCADE,
    expression text NOT NULL,
    target_language_code varchar(16) NOT NULL REFERENCES subtitle_languages (code),
    translation text NOT NULL,
    explanation text NOT NULL,
    usage_example text,
    source varchar(24) NOT NULL,
    model text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (cue_id, expression, target_language_code, source, model)
);

CREATE TABLE word_collections (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    client_id text NOT NULL,
    title text NOT NULL,
    description text,
    source_key text,
    sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, client_id),
    UNIQUE (user_id, id)
);
CREATE INDEX word_collections_order ON word_collections (user_id, sort_order);

CREATE TABLE vocabulary_cards (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    video_id bigint NOT NULL REFERENCES videos (id) DEFERRABLE INITIALLY DEFERRED,
    cue_id bigint REFERENCES subtitle_cues (id) ON DELETE SET NULL,
    client_id text NOT NULL,
    source_key text NOT NULL,
    source_title text NOT NULL,
    expression text NOT NULL,
    translation text,
    source_text text NOT NULL,
    source_ms bigint NOT NULL CHECK (source_ms >= 0),
    next_review_on date,
    sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    archived_at timestamptz,
    UNIQUE (user_id, client_id),
    UNIQUE (user_id, id)
);
CREATE INDEX vocabulary_cards_video ON vocabulary_cards (video_id);
CREATE INDEX vocabulary_cards_cue ON vocabulary_cards (cue_id) WHERE cue_id IS NOT NULL;
CREATE INDEX vocabulary_cards_review ON vocabulary_cards (user_id, next_review_on)
    WHERE archived_at IS NULL AND next_review_on IS NOT NULL;
CREATE INDEX vocabulary_cards_order ON vocabulary_cards (user_id, sort_order)
    WHERE archived_at IS NULL;

CREATE TABLE collection_items (
    user_id bigint NOT NULL,
    collection_id bigint NOT NULL,
    card_id bigint NOT NULL,
    is_primary boolean NOT NULL DEFAULT false,
    added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (collection_id, card_id),
    FOREIGN KEY (user_id, collection_id) REFERENCES word_collections (user_id, id) ON DELETE CASCADE,
    FOREIGN KEY (user_id, card_id) REFERENCES vocabulary_cards (user_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX collection_items_primary ON collection_items (card_id) WHERE is_primary;
CREATE INDEX collection_items_card ON collection_items (card_id);
CREATE INDEX collection_items_user ON collection_items (user_id) WHERE is_primary;

CREATE TABLE review_results (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    card_id bigint NOT NULL REFERENCES vocabulary_cards (id) ON DELETE CASCADE,
    reviewed_at timestamptz NOT NULL DEFAULT now(),
    rating smallint NOT NULL CHECK (rating BETWEEN 0 AND 5),
    interval_days integer NOT NULL CHECK (interval_days >= 0)
);
CREATE INDEX review_results_card_time ON review_results (card_id, reviewed_at DESC);
