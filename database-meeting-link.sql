-- ============================================================
--  Athenaeum — Live Classes: teacher-supplied meeting link
--  Run this once in the Supabase SQL editor.
-- ============================================================
--
--  Classes are no longer hosted on an embedded Jitsi room. The teacher pastes
--  the Google Meet link when scheduling, and students open it from Join Class.
--
--  Nullable on purpose: classes scheduled before this change have no link, and
--  the UI shows "link not posted yet" for those rather than breaking.

ALTER TABLE live_classes
  ADD COLUMN IF NOT EXISTS meeting_link text;

COMMENT ON COLUMN live_classes.meeting_link IS
  'Google Meet (or other) URL pasted by the teacher when scheduling the class.';

--  jitsi_room_name was created as UNIQUE NOT NULL. Nothing generates one any more,
--  so scheduling a class would fail on the not-null constraint. The column has been
--  dropped; live-class.html now resolves a class by its id. IF EXISTS keeps this
--  script re-runnable.
ALTER TABLE live_classes
  DROP COLUMN IF EXISTS jitsi_room_name;
