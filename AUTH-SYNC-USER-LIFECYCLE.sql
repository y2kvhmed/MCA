-- =============================================================================
-- AUTH-SYNC-USER-LIFECYCLE.sql
-- Keeps public.app_users and Supabase Auth (auth.users / auth.identities)
-- in sync for CREATE / EDIT / DELETE of users.
--
-- WHY THIS EXISTS
-- ---------------
-- The admin "Add user" and "Edit user" screens already write to Supabase Auth:
-- every INSERT/UPDATE on public.app_users fires trg_sync_app_user_to_auth,
-- which mirrors the row into auth.users with a bcrypt hash. That part works.
--
-- The problem is DELETE. Deleting a user only removed the public.app_users row
-- (both the in-app delete and earlier dashboard deletes), leaving an ORPHANED
-- auth.users row behind. When you then try to create a new user whose email is
-- the same as that orphan, the bridge's INSERT INTO auth.users hits the UNIQUE
-- email constraint (same email, different id) and throws, so the whole
-- transaction rolls back and NOTHING is created.
--
-- WHAT THIS DOES
-- --------------
--  PART 0  Normalize the Auth token columns + set empty-string defaults.
--  PART 1  AFTER DELETE trigger -> remove the Auth account + identity too.
--  PART 2  Harden the bridge: absorb a stale email owner, and always write the
--          Auth token columns so new accounts can never be created broken.
--  PART 3  One-time cleanup of orphaned Auth rows that already exist.
--  PART 4  Verification query.
--
-- THE TOKEN BUG (HTTP 500 on login)
-- ---------------------------------
-- GoTrue scans auth.users token/change columns (confirmation_token, etc.) as
-- strings and returns HTTP 500 "Database error querying schema" when any is
-- NULL. The bridge INSERT used to omit them, so SQL-created accounts could be
-- born broken. PART 0 repairs existing rows; the hardened PART 2 trigger makes
-- every future account write them explicitly.
--
-- ROLLBACK (restores the previous behaviour)
-- ------------------------------------------
--   DROP TRIGGER  IF EXISTS trg_delete_app_user_auth ON public.app_users;
--   DROP FUNCTION IF EXISTS public.delete_app_user_auth();
--   (PART 2 keeps the same function name; re-run SECURITY-FIX-ALL-IN-ONE.sql
--    PART 1 to restore the original sync_app_user_to_auth body if needed.)
--
-- Safe to re-run (idempotent).
-- =============================================================================


-- ###########################################################################
-- PART 0 / 5 — NORMALIZE NULL AUTH TOKEN COLUMNS  (fixes the login HTTP 500)
-- ###########################################################################
-- Idempotent. Sets empty-string defaults and rewrites NULLs to '' on every
-- auth.users string token column GoTrue scans. Fixes accounts that are already
-- broken and stops future ones relying on column defaults.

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
    EXECUTE format('ALTER TABLE auth.users ALTER COLUMN %I SET DEFAULT %L', token_column, '');
    EXECUTE format('UPDATE auth.users SET %1$I = %2$L WHERE %1$I IS NULL', token_column, '');
  END LOOP;
END;
$$;


-- ###########################################################################
-- PART 1 / 5 — DELETE STOPS LEAVING ORPHANS
-- ###########################################################################

CREATE OR REPLACE FUNCTION public.delete_app_user_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  DELETE FROM auth.identities WHERE user_id = OLD.id;
  DELETE FROM auth.users      WHERE id      = OLD.id;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_delete_app_user_auth ON public.app_users;
CREATE TRIGGER trg_delete_app_user_auth
AFTER DELETE ON public.app_users
FOR EACH ROW EXECUTE FUNCTION public.delete_app_user_auth();


-- ###########################################################################
-- PART 2 / 5 — BRIDGE ABSORBS A STALE EMAIL OWNER INSTEAD OF CRASHING
-- ###########################################################################
-- Same body as SECURITY-FIX-ALL-IN-ONE.sql PART 1, plus: before inserting the
-- Auth row, any leftover auth.users row that holds this email under a DIFFERENT
-- id is removed. That turns the old "unique email violation -> rollback" into a
-- successful create. It also writes the Auth token columns explicitly so a new
-- account can never be born with NULL tokens (the HTTP 500 login bug).

CREATE OR REPLACE FUNCTION public.sync_app_user_to_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_hash  text;
  v_email text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.password_hash IS NOT DISTINCT FROM OLD.password_hash
       AND NEW.email IS NOT DISTINCT FROM OLD.email THEN
      RETURN NEW;
    END IF;
  END IF;

  v_email := lower(trim(NEW.email));

  IF NEW.password_hash IS NULL OR NEW.password_hash = '' THEN
    RETURN NEW;
  ELSIF NEW.password_hash LIKE '$2%' THEN
    v_hash := NEW.password_hash;
  ELSE
    v_hash := crypt(NEW.password_hash, gen_salt('bf'));
  END IF;

  -- Absorb a stale owner of this email (orphan from an old delete).
  DELETE FROM auth.identities
   WHERE user_id IN (SELECT id FROM auth.users
                      WHERE lower(email) = v_email AND id <> NEW.id);
  DELETE FROM auth.users
   WHERE lower(email) = v_email AND id <> NEW.id;

  INSERT INTO auth.users AS u (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, created_at, updated_at,
    raw_app_meta_data, raw_user_meta_data,
    confirmation_token, recovery_token, email_change,
    email_change_token_new, email_change_token_current,
    phone_change, phone_change_token, reauthentication_token
  ) VALUES (
    NEW.id,
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    v_email,
    v_hash,
    COALESCE(NEW.created_at, NOW()),
    COALESCE(NEW.created_at, NOW()),
    NOW(),
    jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'role', NEW.role),
    jsonb_build_object('role', NEW.role, 'name', NEW.name),
    '', '', '', '', '', '', '', ''
  )
  ON CONFLICT (id) DO UPDATE
    SET encrypted_password = EXCLUDED.encrypted_password,
        email              = EXCLUDED.email,
        updated_at         = NOW(),
        confirmation_token             = COALESCE(u.confirmation_token, ''),
        recovery_token                 = COALESCE(u.recovery_token, ''),
        email_change                   = COALESCE(u.email_change, ''),
        email_change_token_new         = COALESCE(u.email_change_token_new, ''),
        email_change_token_current     = COALESCE(u.email_change_token_current, ''),
        phone_change                   = COALESCE(u.phone_change, ''),
        phone_change_token             = COALESCE(u.phone_change_token, ''),
        reauthentication_token         = COALESCE(u.reauthentication_token, '');

  EXECUTE format(
    'INSERT INTO auth.identities
       (id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at)
     VALUES (%L, %L, %L::jsonb, %L, %L, NOW(), NOW(), NOW())
     ON CONFLICT DO NOTHING',
    NEW.id::text,
    NEW.id::text,
    json_build_object('sub', NEW.id::text, 'email', v_email, 'email_verified', true)::text,
    'email',
    NEW.id::text
  );

  IF NEW.password_hash NOT LIKE '$2%' THEN
    UPDATE public.app_users SET password_hash = v_hash WHERE id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_app_user_to_auth ON public.app_users;
CREATE TRIGGER trg_sync_app_user_to_auth
AFTER INSERT OR UPDATE OF password_hash, email ON public.app_users
FOR EACH ROW EXECUTE FUNCTION public.sync_app_user_to_auth();


-- ###########################################################################
-- PART 3 / 5 — ONE-TIME CLEANUP OF EXISTING ORPHANS
-- ###########################################################################
-- Removes Auth accounts that have no matching app_users profile. These are the
-- rows that block re-creating a user with the same email.

DELETE FROM auth.identities
 WHERE NOT EXISTS (SELECT 1 FROM public.app_users a WHERE a.id = auth.identities.user_id);

DELETE FROM auth.users
 WHERE NOT EXISTS (SELECT 1 FROM public.app_users a WHERE a.id = auth.users.id);


-- ###########################################################################
-- PART 4 / 5 — VERIFICATION  (all values should be 0)
-- ###########################################################################

SELECT
  (SELECT count(*) FROM public.app_users)                                             AS app_users_total,
  (SELECT count(*) FROM auth.users)                                                   AS auth_users_total,
  (SELECT count(*) FROM public.app_users u
     WHERE NOT EXISTS (SELECT 1 FROM auth.users a WHERE a.id = u.id))                 AS missing_auth_accounts,
  (SELECT count(*) FROM auth.users u
     WHERE NOT EXISTS (SELECT 1 FROM auth.identities i WHERE i.user_id = u.id))       AS identities_missing,
  (SELECT count(*) FROM auth.users u
     WHERE NOT EXISTS (SELECT 1 FROM public.app_users a WHERE a.id = u.id))           AS orphaned_auth_accounts,
  (SELECT count(*) FROM auth.users
     WHERE confirmation_token IS NULL OR recovery_token IS NULL OR email_change IS NULL
        OR email_change_token_new IS NULL OR email_change_token_current IS NULL
        OR phone_change IS NULL OR phone_change_token IS NULL
        OR reauthentication_token IS NULL)                                            AS auth_rows_with_null_tokens,
  (SELECT count(*) FROM public.app_users
     WHERE password_hash IS NOT NULL AND password_hash <> ''
       AND password_hash NOT LIKE '$2%')                                              AS plaintext_left;
