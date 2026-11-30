-- =============================================================================
-- AUTH-LIFECYCLE-AND-LOGIN-FIX.sql
--
-- Run this single file in Supabase SQL Editor to:
--   1. Repair NULL Auth token fields and set defaults for future Auth inserts.
--   2. Ensure the existing app_users -> auth.users create trigger is attached.
--   3. Install app_users deletion -> Auth account deletion synchronization.
--   4. Report the resulting state without deleting any existing accounts.
--
-- This intentionally does NOT replace sync_app_user_to_auth(), delete
-- orphaned Auth users, or remove an Auth account that happens to share an
-- email. Those operations could affect valid accounts and should be reviewed
-- separately if the verification reports mismatches.
--
-- Safe to re-run. No app deploy is needed.
-- =============================================================================


-- ###########################################################################
-- PART 1 — REPAIR EXISTING AUTH TOKEN FIELDS
-- ###########################################################################
-- GoTrue can return HTTP 500 while scanning auth.users if these string fields
-- Do not ALTER auth.users: Supabase owns this managed table. The bridge below
-- explicitly supplies token values for future inserts.

UPDATE auth.users
   SET confirmation_token = COALESCE(confirmation_token, ''),
       recovery_token = COALESCE(recovery_token, ''),
       email_change = COALESCE(email_change, ''),
       email_change_token_new = COALESCE(email_change_token_new, ''),
       email_change_token_current = COALESCE(email_change_token_current, ''),
       phone_change = COALESCE(phone_change, ''),
       phone_change_token = COALESCE(phone_change_token, ''),
       reauthentication_token = COALESCE(reauthentication_token, '')
 WHERE confirmation_token IS NULL
    OR recovery_token IS NULL
    OR email_change IS NULL
    OR email_change_token_new IS NULL
    OR email_change_token_current IS NULL
    OR phone_change IS NULL
    OR phone_change_token IS NULL
    OR reauthentication_token IS NULL;


-- ###########################################################################
-- PART 2 — HARDEN AND ATTACH THE CREATE/UPDATE BRIDGE
-- ###########################################################################
-- Explicitly writes the token fields so future bridged accounts don't rely on
-- defaults on Supabase's managed auth.users table. It does not delete an
-- existing Auth account to resolve an email collision.

CREATE OR REPLACE FUNCTION public.sync_app_user_to_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_hash text;
  v_email text;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.password_hash IS NOT DISTINCT FROM OLD.password_hash
     AND NEW.email IS NOT DISTINCT FROM OLD.email THEN
    RETURN NEW;
  END IF;

  v_email := lower(trim(NEW.email));

  IF NEW.password_hash IS NULL OR NEW.password_hash = '' THEN
    RETURN NEW;
  ELSIF NEW.password_hash LIKE '$2%' THEN
    v_hash := NEW.password_hash;
  ELSE
    v_hash := crypt(NEW.password_hash, gen_salt('bf'));
  END IF;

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
        email = EXCLUDED.email,
        updated_at = NOW(),
        confirmation_token = COALESCE(u.confirmation_token, ''),
        recovery_token = COALESCE(u.recovery_token, ''),
        email_change = COALESCE(u.email_change, ''),
        email_change_token_new = COALESCE(u.email_change_token_new, ''),
        email_change_token_current = COALESCE(u.email_change_token_current, ''),
        phone_change = COALESCE(u.phone_change, ''),
        phone_change_token = COALESCE(u.phone_change_token, ''),
        reauthentication_token = COALESCE(u.reauthentication_token, '');

  INSERT INTO auth.identities
    (id, user_id, identity_data, provider, provider_id,
     last_sign_in_at, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.id,
    jsonb_build_object('sub', NEW.id::text, 'email', v_email, 'email_verified', true),
    'email',
    NEW.id::text,
    NOW(),
    NOW(),
    NOW()
  )
  ON CONFLICT DO NOTHING;

  IF NEW.password_hash NOT LIKE '$2%' THEN
    UPDATE public.app_users
       SET password_hash = v_hash
     WHERE id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_app_user_to_auth ON public.app_users;
CREATE TRIGGER trg_sync_app_user_to_auth
AFTER INSERT OR UPDATE OF password_hash, email ON public.app_users
FOR EACH ROW EXECUTE FUNCTION public.sync_app_user_to_auth();


-- ###########################################################################
-- PART 3 — INSTALL DELETE LIFECYCLE SYNC
-- ###########################################################################
-- Deleting an app_users profile also removes only its matching Auth identity
-- and account. No unrelated or unmatched Auth rows are touched.

CREATE OR REPLACE FUNCTION public.delete_app_user_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
BEGIN
  DELETE FROM auth.identities WHERE user_id = OLD.id;
  DELETE FROM auth.users WHERE id = OLD.id;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_delete_app_user_auth ON public.app_users;
CREATE TRIGGER trg_delete_app_user_auth
AFTER DELETE ON public.app_users
FOR EACH ROW EXECUTE FUNCTION public.delete_app_user_auth();


-- ###########################################################################
-- PART 4 — VERIFICATION
-- ###########################################################################
-- NULL-token count and missing mappings should be 0. Orphaned Auth rows are
-- reported only; this script deliberately does not delete them.

SELECT
  EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_sync_app_user_to_auth'
      AND tgrelid = 'public.app_users'::regclass
      AND NOT tgisinternal
  ) AS create_trigger_attached,
  EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_delete_app_user_auth'
      AND tgrelid = 'public.app_users'::regclass
      AND NOT tgisinternal
  ) AS delete_trigger_attached,
  (SELECT count(*)
     FROM public.app_users u
    WHERE NOT EXISTS (SELECT 1 FROM auth.users a WHERE a.id = u.id))
      AS app_users_missing_auth_accounts,
  (SELECT count(*)
     FROM auth.users a
    WHERE NOT EXISTS (SELECT 1 FROM auth.identities i WHERE i.user_id = a.id))
      AS auth_accounts_missing_identities,
  (SELECT count(*)
     FROM auth.users a
    WHERE NOT EXISTS (SELECT 1 FROM public.app_users u WHERE u.id = a.id))
      AS unmatched_auth_accounts_review_only,
  (SELECT count(*)
     FROM auth.users
    WHERE confirmation_token IS NULL
       OR recovery_token IS NULL
       OR email_change IS NULL
       OR email_change_token_new IS NULL
       OR email_change_token_current IS NULL
       OR phone_change IS NULL
       OR phone_change_token IS NULL
       OR reauthentication_token IS NULL)
      AS auth_rows_with_null_tokens;
