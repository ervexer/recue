CREATE TABLE IF NOT EXISTS ai_phrase_cache (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    expression_norm text NOT NULL,
    context_hash text NOT NULL,
    target_language varchar(16) NOT NULL DEFAULT 'ru',
    model text NOT NULL DEFAULT '',
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (expression_norm, context_hash, target_language)
);
CREATE INDEX IF NOT EXISTS ai_phrase_cache_lookup
    ON ai_phrase_cache (expression_norm, context_hash, target_language);
