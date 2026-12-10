BEGIN;

SELECT pg_advisory_xact_lock(hashtext('techtracker.migrate_duty_hours_to_minutes'));

DO $$
DECLARE
    old_count integer;
    new_count integer;
BEGIN
    SELECT count(*) FILTER (WHERE column_name IN ('recordedHours', 'creditedHours')),
           count(*) FILTER (WHERE column_name IN ('recordedMinutes', 'creditedMinutes'))
    INTO old_count, new_count
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'AttendanceLog'
      AND column_name IN ('recordedHours', 'creditedHours', 'recordedMinutes', 'creditedMinutes');

    IF old_count = 0 AND new_count = 2 THEN
        RETURN;
    END IF;

    IF old_count <> 2 THEN
        RAISE EXCEPTION 'Unexpected AttendanceLog duty-time columns (old=%, new=%)', old_count, new_count;
    END IF;

    IF new_count = 0 THEN
        ALTER TABLE public."AttendanceLog"
            ADD COLUMN "recordedMinutes" INTEGER NOT NULL DEFAULT 0,
            ADD COLUMN "creditedMinutes" INTEGER NOT NULL DEFAULT 0;
    END IF;

    UPDATE public."AttendanceLog"
    SET "recordedMinutes" = GREATEST(0, ROUND("recordedHours" * 60)::integer),
        "creditedMinutes" = GREATEST(0, ROUND("creditedHours" * 60)::integer);

    ALTER TABLE public."AttendanceLog"
        DROP COLUMN "recordedHours",
        DROP COLUMN "creditedHours";
END
$$;

COMMIT;
