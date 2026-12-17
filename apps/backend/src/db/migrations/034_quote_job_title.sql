-- Optional short job title for quote cards, draft header, PDF, and approval page.
-- Strictly additive and nullable so older clients (mobile) keep working unchanged.

ALTER TABLE quotes
  ADD COLUMN IF NOT EXISTS job_title VARCHAR(200);

COMMENT ON COLUMN quotes.job_title IS
  'Optional short job title shown on quote cards, draft header, PDF, and approval page. Null when blank.';
