-- Repairs NULL token fields that can make Supabase Auth password login return
-- HTTP 500. This is safe to run regardless of whether the lifecycle sync ran:
-- it does not delete users or replace triggers/functions.

DO $$
DECLARE
  token_column text;
BEGIN
  FOR token_column IN
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'auth'
      AND table_name = 'users'
      AND column_name IN (
        'confirmation_token',
        'recovery_token',
        'email_change',
        'email_change_token_new',
        'email_change_token_current',
        'phone_change',
        'phone_change_token',
        'reauthentication_token'
      )
      AND data_type IN ('text', 'character varying', 'character')
  LOOP
    EXECUTE format(
      'ALTER TABLE auth.users ALTER COLUMN %I SET DEFAULT %L',
      token_column,
      ''
    );
    EXECUTE format(
      'UPDATE auth.users SET %1$I = %2$L WHERE %1$I IS NULL',
      token_column,
      ''
    );
  END LOOP;
END;
$$;

-- A zero here confirms that none of the known token fields remain NULL.
SELECT count(*) AS auth_rows_with_null_tokens
FROM auth.users
WHERE confirmation_token IS NULL
   OR recovery_token IS NULL
   OR email_change IS NULL
   OR email_change_token_new IS NULL
   OR email_change_token_current IS NULL
   OR phone_change IS NULL
   OR phone_change_token IS NULL
   OR reauthentication_token IS NULL;
