-- Unassign booked shifts that finished without a check-in.
-- Run this once in the Supabase SQL editor.
--
-- Only shifts starting on or after 2 January 2027 are affected, so history before
-- that date is left alone.
--
-- A missed shift is freed by marking it canceled with canceled_by_admin = true:
--   • the slot becomes available again (status is no longer 'booked')
--   • the row is kept for history
--   • the user is not emailed (notify_shift_cancellation ignores admin cancellations)
--   • the cancellation is not counted against the user in stats
--   • the 48-hour cancellation cutoff does not apply (no auth.uid() in cron jobs)
--
-- Shift dates/times are stored as UK local time. A shift whose end_time is not
-- after its start_time (e.g. 21:00–01:00) finishes on the following day.

CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE OR REPLACE FUNCTION unassign_missed_shifts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  affected integer;
BEGIN
  UPDATE bookings AS b
  SET status            = 'canceled',
      canceled_at       = now(),
      canceled_by_admin = TRUE
  WHERE b.status = 'booked'
    AND b.date >= DATE '2027-01-02'   -- only shifts starting from 2 January 2027 onwards
    AND b.checked_in_at IS NULL
    AND (
      CASE
        WHEN b.end_time > b.start_time THEN b.date + b.end_time
        ELSE b.date + 1 + b.end_time
      END
    ) AT TIME ZONE 'Europe/London' < now();

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;

-- Only the scheduler should run this, not API callers.
REVOKE EXECUTE ON FUNCTION unassign_missed_shifts() FROM PUBLIC, anon, authenticated;

-- Run at the top of every hour.
SELECT cron.schedule(
  'unassign-missed-shifts',
  '0 * * * *',
  $$SELECT unassign_missed_shifts();$$
);

-- To check the job ran:   SELECT * FROM cron.job_run_details ORDER BY start_time DESC LIMIT 10;
-- To remove the job:      SELECT cron.unschedule('unassign-missed-shifts');
-- To test by hand:        SELECT unassign_missed_shifts();
