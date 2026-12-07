-- =============================================================================
-- NOTIFICATIONS-SETUP.sql  —  run this once in the Supabase SQL editor
-- =============================================================================
-- What this does:
--   1. Creates notification_dispatches — an idempotency guard so students get
--      exactly ONE "new assignment" notification, whether it came from the web
--      app or from the database trigger below.
--   2. Keeps push_subscriptions working (Web Push subscriptions are written by
--      the browser with the public anon key, so RLS must not block them).
--   3. Adds a trigger on assignments INSERT that calls the Vercel endpoint
--      /api/notify-assignment via pg_net. This fires the moment the row is
--      created, even if the teacher's browser is already closed.
--
-- BEFORE RUNNING:
--   Replace  saddam-khatir.vercel.app  below with your real Vercel domain
--   (no trailing slash). If you use a custom domain, use that instead.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1) Idempotency table (one row per assignment ever dispatched)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_dispatches (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Server (service role) writes this; no client access needed.
ALTER TABLE public.notification_dispatches ENABLE ROW LEVEL SECURITY;
-- No policies = nobody but the service role can read/write. That's intended.


-- -----------------------------------------------------------------------------
-- 2) push_subscriptions: make sure the table exists and is writable by the app.
--    (If you later run SECURITY-FIX-4-RLS-LOCKDOWN.sql, it would otherwise add an
--     auth.uid()-based policy that blocks the browser from saving subscriptions.)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id           UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id      UUID NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  endpoint     TEXT NOT NULL UNIQUE,
  p256dh_key   TEXT NOT NULL,
  auth_key     TEXT NOT NULL,
  created_at   TIMESTAMPTZ DEFAULT now(),
  updated_at   TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON public.push_subscriptions(user_id);

DROP POLICY IF EXISTS push_subscriptions_own ON public.push_subscriptions;
ALTER TABLE public.push_subscriptions DISABLE ROW LEVEL SECURITY;


-- -----------------------------------------------------------------------------
-- 3) Server-side trigger: on every new assignment, call the Vercel endpoint.
--    pg_net is asynchronous, so it will not slow down the insert.
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE OR REPLACE FUNCTION public.notify_new_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, net
AS $$
BEGIN
  PERFORM net.http_post(
    url     := 'https://saddam-khatir.vercel.app/api/notify-assignment',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body    := jsonb_build_object('assignment_id', NEW.id)
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_new_assignment ON public.assignments;
CREATE TRIGGER trg_notify_new_assignment
  AFTER INSERT ON public.assignments
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_new_assignment();


-- =============================================================================
-- VERIFY (optional)
-- =============================================================================
-- New assignments should create rows here once delivered:
--   SELECT dedupe_key, created_at
--   FROM public.notification_dispatches
--   ORDER BY created_at DESC LIMIT 20;
--
-- Errors from pg_net (e.g. wrong domain) show up here:
--   SELECT id, status_code, content, error_msg, created
--   FROM net._http_response
--   ORDER BY created DESC LIMIT 20;
--
-- -----------------------------------------------------------------------------
-- ROLLBACK (if you ever want to remove the server trigger)
-- -----------------------------------------------------------------------------
-- DROP TRIGGER IF EXISTS trg_notify_new_assignment ON public.assignments;
-- DROP FUNCTION IF EXISTS public.notify_new_assignment();
-- =============================================================================
