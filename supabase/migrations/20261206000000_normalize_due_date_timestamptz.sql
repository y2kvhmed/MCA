-- Normalize assignments.due_date to TIMESTAMPTZ.
--
-- Due dates are written as UTC ISO strings (JS `toISOString()`), e.g.
-- "2026-12-10T18:00:00.000Z". If the column is a bare `timestamp` (no time
-- zone), Postgres drops the offset and stores the naive value; clients then
-- re-parse it in each device's local timezone, so the same due date becomes a
-- different instant per device and can appear overdue ~an hour early for some
-- students. Converting the column to `timestamptz` (interpreting the existing
-- naive values as UTC — exactly how they were written) fixes this at the source.
--
-- Safe to run repeatedly: it is skipped when the column is already timestamptz.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'assignments'
      AND column_name = 'due_date'
      AND data_type = 'timestamp without time zone'
  ) THEN
    ALTER TABLE public.assignments
      ALTER COLUMN due_date TYPE timestamptz
      USING due_date AT TIME ZONE 'UTC';
  END IF;
END $$;
