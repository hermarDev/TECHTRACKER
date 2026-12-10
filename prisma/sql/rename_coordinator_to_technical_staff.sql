BEGIN;

SELECT pg_advisory_xact_lock(hashtext('techtracker.rename_coordinator_to_technical_staff'));

DO $$
DECLARE
    old_exists boolean;
    new_exists boolean;
BEGIN
    SELECT count(*) FILTER (WHERE column_name = 'coordinatorId') = 1,
           count(*) FILTER (WHERE column_name = 'technical_staff_id') = 1
    INTO old_exists, new_exists
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'Batch'
      AND column_name IN ('coordinatorId', 'technical_staff_id');

    IF old_exists = new_exists THEN
        RAISE EXCEPTION 'Expected exactly one of coordinatorId and technical_staff_id on public.Batch';
    END IF;

    IF old_exists THEN
        ALTER TABLE public."Batch"
            RENAME COLUMN "coordinatorId" TO technical_staff_id;
        ALTER TABLE public."Batch"
            RENAME CONSTRAINT "Batch_coordinatorId_fkey" TO "Batch_technical_staff_id_fkey";
        ALTER TABLE public."Batch"
            ALTER COLUMN technical_staff_id DROP NOT NULL;
        CREATE INDEX "Batch_technical_staff_id_idx" ON public."Batch" (technical_staff_id);
    END IF;
END
$$;

COMMIT;
