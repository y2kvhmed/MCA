-- =============================================================================
-- ALLOW MULTIPLE ASSISTANTS TO CREATE ATTENDANCE SHEETS (ONSITE + ONLINE)
-- =============================================================================
-- WHY
--   attendance_sheets had UNIQUE(teacher_id, school_id, date), which blocked:
--     (a) an online sheet when an onsite sheet already existed for the same
--         teacher/school/date, and
--     (b) two assistants creating sheets for the same school/date (when sharing
--         an account or needing parallel sheets).
--   The online-attendance migration added a partial unique index for online
--   sheets but never relaxed the original constraint, so creating an online
--   sheet threw: duplicate key value violates unique constraint
--   "attendance_sheets_teacher_id_school_id_date_key".
--
-- WHAT THIS DOES
--   1. Drops the blanket UNIQUE(teacher_id, school_id, date) constraint.
--   2. Does NOT replace it for ONSITE sheets — any number of onsite sheets may
--      exist for the same (teacher, school, date) so multiple assistants can
--      take attendance in parallel.
--   3. Keeps attendance_sheets_one_online_per_day (one online sheet per school
--      per day) untouched — the Join logic requires exactly one online sheet.
--
-- SAFETY
--   No data is modified. Existing rows are unaffected.
--
-- ROLLBACK (bottom of file)
-- =============================================================================

-- Drop the old all-session-types unique constraint.
ALTER TABLE public.attendance_sheets
  DROP CONSTRAINT IF EXISTS attendance_sheets_teacher_id_school_id_date_key;

-- -----------------------------------------------------------------------------
-- ROLLBACK — run this block manually only if you need to undo the above.
-- -----------------------------------------------------------------------------
-- ALTER TABLE public.attendance_sheets
--   ADD CONSTRAINT attendance_sheets_teacher_id_school_id_date_key
--   UNIQUE (teacher_id, school_id, date);
