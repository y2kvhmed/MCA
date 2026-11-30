-- =============================================================================
-- FIX-AUTH-LOGIN-500.sql
-- Fixes "Invalid email or password" + HTTP 500 on the Supabase Auth token
-- endpoint for accounts created by the app's user bridge.
--
-- SYMPTOM
-- -------
-- You create a user in Admin (it appears under Authentication -> Users), but
-- logging in returns 500 and the browser console shows:
--   POST .../auth/v1/token?grant_type=password 500 (Internal Server Error)
--
-- CAUSE
-- -----
-- GoTrue scans auth.users token/change columns as strings. The bridge INSERT
-- omitted them, so they end up NULL, and GoTrue throws
-- "Database error querying schema" -> HTTP 500 (before it even checks the
-- password). Every SQL-created account can hit this.
--
-- WHAT THIS DOES
-- --------------
-- Safe to run whether or not you already ran AUTH-SYNC-USER-LIFECYCLE.sql.
-- It is idempotent and supersedes that file.
--
--   PART 0  Diagnostic: shows what is already installed + current NULL counts.
--   PART 1  Normalize NULL Auth token columns + set empty-string defaults.
--   PART 2  Install the hardened create trigger (always writes token columns).
--   PART 3  Install the delete trigger (deletes stop orphaning Auth accounts).
--   PART 4  Clean up orphaned Auth rows that already exist.
--   PART 5  Verify (every value should be 0).
--
-- ROLLBACK (only if needed)
-- -------------------------
--   DROP TRIGGER  IF EXISTS trg_delete_app_user_auth ON public.app_users;
--   DROP FUNCTION IF EXISTS public.delete_app_user_auth();
-- Do NOT revert the token normalization -- NULL tokens are what break login.
-- =============================================================================


-- ###########################################################################
-- PART 0 / 5 — DIAGNOSTIC: what is already installed?
-- ###########################################################################
-- Read-only. Tells you whether the sync was already applied and how many
-- accounts are currently broken.

SELECT
  CASE
    WHEN to_regprocedure('public.sync_app_user_to_auth()') IS NULL THEN 'MISSING'
    WHEN pg_get_functiondef(to_regprocedure('public.sync_app_user_to_auth()')) LIKE '%confirmation_token%'
      THEN 'INSTALLED (hardened - writes token columns)'
    ELSE 'INSTALLED (old version - does NOT write token columns)'
  END AS create_trigger_state,
  CASE
    WHEN to_regprocedure('public.delete_app_user_auth()') IS NULL THEN 'MISSING'
    ELSE 'INSTALLED'
  END AS delete_trigger_state,
  EXISTS (SELECT 1 FROM pg_trigger
           WHERE tgname = 'trg_sync_app_user_to_auth'
             AND tgrelid = 'public.app_users'::regclass) AS create_trigger_attached,
  EXISTS (SELECT 1 FROM pg_trigger
           WHERE tgname = 'trg_delete_app_user_auth'
             AND tgrelid = 'public.app_users'::regclass) AS delete_trigger_attached,
  (SELECT count(*) FROM auth.users
     WHERE confirmation_token IS NULL OR recovery_token IS NULL OR email_change IS NULL
        OR email_change_token_new IS NULL OR email_change_token_current IS NULL
        OR phone_change IS NULL OR phone_change_token IS NULL
        OR reauthentication_token IS NULL) AS auth_rows_with_null_tokens,
  (SELECT count(*) FROM auth.users u
     WHERE NOT EXISTS (SELECT 1 FROM public.app_users a WHERE a.id = u.id))
       AS orphaned_auth_accounts;


-- ###########################################################################
-- PART 1 / 5 — NORMALIZE NULL AUTH TOKEN COLUMNS  (fixes the HTTP 500)
-- ###########################################################################
-- Idempotent. Sets empty-string defaults and rewrites NULLs to '' on every
-- auth.users string token column GoTrue scans. Repairs accounts that are
-- already broken.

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
-- PART 2 / 5 — HARDENED CREATE TRIGGER
-- ###########################################################################
-- Mirrors public.app_users into auth.users with a bcrypt hash, absorbs a stale
-- owner of the email, and ALWAYS writes the token columns as '' so a new
-- account can never be born with NULL tokens.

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
-- PART 3 / 5 — DELETE TRIGGER (deletes stop orphaning Auth accounts)
-- ###########################################################################
-- Removes the matching auth.users + auth.identities rows when a profile is
-- deleted, so a later create with the same email is not blocked.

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
-- PART 4 / 5 — ONE-TIME CLEANUP OF EXISTING ORPHANS
-- ###########################################################################
-- Removes Auth accounts that have no matching app_users profile.

DELETE FROM auth.identities
 WHERE NOT EXISTS (SELECT 1 FROM public.app_users a WHERE a.id = auth.identities.user_id);

DELETE FROM auth.users
 WHERE NOT EXISTS (SELECT 1 FROM public.app_users a WHERE a.id = auth.users.id);


-- ###########################################################################
-- PART 5 / 5 — VERIFICATION  (every value should be 0)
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
