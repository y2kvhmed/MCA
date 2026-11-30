-- =============================================================================
-- SECURITY FIX 1: Password hashing + secure login function
-- =============================================================================
-- What this does:
--   1. Enables pgcrypto (bcrypt).
--   2. Hashes every plaintext password in app_users.password_hash.
--      (Skips values that already look like bcrypt hashes: $2a$, $2b$, $2y$.)
--   3. Creates a SECURITY DEFINER login_user(email, password) function that
--      verifies the password server-side and returns the user row WITHOUT the
--      hash. The hash never reaches the client again.
--   4. Revokes SELECT on the password_hash column from anon/authenticated,
--      and revokes INSERT/UPDATE/DELETE on app_users from anon/authenticated
--      so students cannot self-promote to admin via the public anon key.
--
-- IMPORTANT: After running this, the app MUST call login_user RPC instead of
-- reading app_users directly and comparing passwords client-side.
-- auth.ts signIn() is updated alongside this migration.
--
-- ROLLBACK (run only if login breaks):
--   REVOKE ALL ON app_users FROM anon, authenticated;
--   GRANT SELECT, INSERT, UPDATE, DELETE ON app_users TO anon, authenticated;
--   GRANT SELECT (password_hash) ON app_users TO anon, authenticated;
--   DROP FUNCTION IF EXISTS login_user(text, text);
-- =============================================================================

-- 1. pgcrypto for bcrypt
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2. Hash any plaintext passwords. bcrypt hashes start with $2a$ / $2b$ / $2y$.
UPDATE app_users
SET password_hash = crypt(password_hash, gen_salt('bf', 8))
WHERE password_hash NOT LIKE '$2a$%'
  AND password_hash NOT LIKE '$2b$%'
  AND password_hash NOT LIKE '$2y$%';

-- 3. Secure login function. SECURITY DEFINER lets it read the hashed column
--    even though the caller (anon) cannot. search_path fixed to prevent
--    search-path hijacking (one of the advisor warnings).
CREATE OR REPLACE FUNCTION public.login_user(p_email text, p_password text)
RETURNS TABLE (
    id uuid,
    email varchar,
    name text,
    full_name text,
    role varchar,
    school_id uuid,
    grade_level varchar,
    phone varchar,
    parent_phone varchar,
    avatar_url text,
    push_token text,
    is_active boolean,
    linked_student_id uuid,
    created_at timestamptz,
    updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_hash text;
BEGIN
    -- Pull only the hash + active flag for the matching email.
    SELECT password_hash INTO v_hash
    FROM app_users
    WHERE lower(email) = lower(p_email);

    IF NOT FOUND THEN
        RETURN; -- no user -> no rows
    END IF;

    -- Verify the password against the stored bcrypt hash.
    IF v_hash IS NULL OR crypt(p_password, v_hash) <> v_hash THEN
        RETURN; -- wrong password -> no rows
    END IF;

    -- Return the full profile, never the hash.
    RETURN QUERY
    SELECT u.id, u.email, u.name, u.full_name, u.role, u.school_id,
           u.grade_level, u.phone, u.parent_phone, u.avatar_url,
           u.push_token, u.is_active, u.linked_student_id,
           u.created_at, u.updated_at
    FROM app_users u
    WHERE lower(u.email) = lower(p_email);
END;
$$;

-- Grant anon access to the login function (it's the only way to log in).
GRANT EXECUTE ON FUNCTION public.login_user(text, text) TO anon, authenticated;

-- 4. Lock down app_users columns.
--    anon/authenticated can still SELECT non-sensitive columns (the app reads
--    user profiles everywhere), but can NEVER read password_hash and can NEVER
--    write to app_users directly. User creation/edits must go through a
--    serverless function using the service role (see SECURITY-FIX-6).
REVOKE ALL ON app_users FROM anon, authenticated;

GRANT SELECT (
    id, email, name, full_name, role, school_id, grade_level,
    phone, parent_phone, avatar_url, push_token, is_active,
    linked_student_id, created_at, updated_at
) ON app_users TO anon, authenticated;
