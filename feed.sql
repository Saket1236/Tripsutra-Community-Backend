-- Run on the same Neon branch as DATABASE_URL. Existing tables and rows are retained.
BEGIN;
CREATE TABLE IF NOT EXISTS tripsutra_likes (
  spot_id integer NOT NULL REFERENCES spots(id) ON DELETE CASCADE,
  uid text NOT NULL,
  created_at timestamptz DEFAULT now(),
  PRIMARY KEY (spot_id,uid)
);
CREATE TABLE IF NOT EXISTS tripsutra_comments (
  id bigserial PRIMARY KEY,
  spot_id integer NOT NULL REFERENCES spots(id) ON DELETE CASCADE,
  uid text NOT NULL,
  author text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tripsutra_comment_order ON tripsutra_comments(spot_id,id DESC);
COMMIT;
SELECT id, title FROM spots WHERE status='approved' ORDER BY id DESC LIMIT 3;
