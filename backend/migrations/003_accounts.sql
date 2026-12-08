ALTER TABLE browser_sessions ADD COLUMN claimed_at timestamptz;

CREATE TABLE account_sessions (
    token_hash bytea PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);

CREATE INDEX account_sessions_user ON account_sessions (user_id);
CREATE INDEX account_sessions_expiry ON account_sessions (expires_at);
