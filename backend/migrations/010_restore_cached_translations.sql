-- Earlier clients allowed saving a word before its analysis finished.
-- Reuse only exact Russian matches, keeping existing user edits and archived cards intact.
WITH repaired AS (
    UPDATE vocabulary_cards AS card
    SET translated_expression = left(cache.result->>'translation', 160),
        translation = COALESCE(NULLIF(card.translation, ''), cache.result->>'context_translation'),
        examples = COALESCE(NULLIF(card.examples, ''), cache.result->>'example'),
        transcription = COALESCE(NULLIF(card.transcription, ''), cache.result->>'transcription')
    FROM ai_phrase_cache AS cache
    WHERE card.archived_at IS NULL AND COALESCE(card.translated_expression, '') = ''
      AND cache.target_language = 'ru' AND length(trim(cache.result->>'translation')) > 0
      AND cache.expression_norm = trim(regexp_replace(lower(card.expression), '\s+', ' ', 'g'))
      AND cache.context_hash = encode(sha256(convert_to(
          trim(regexp_replace(lower(COALESCE(NULLIF(trim(card.source_text), ''), card.expression)), '\s+', ' ', 'g')),
          'UTF8')), 'hex')
    RETURNING card.user_id
)
UPDATE users SET collections_revision = collections_revision + 1
WHERE id IN (SELECT user_id FROM repaired);
