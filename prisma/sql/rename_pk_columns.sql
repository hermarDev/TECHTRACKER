BEGIN;

-- Serialize repeated invocations before inspecting the column names.
SELECT pg_advisory_xact_lock(hashtext('techtracker.rename_pk_columns'));

DO $$
DECLARE
    pk record;
    old_exists boolean;
    new_exists boolean;
BEGIN
    FOR pk IN
        SELECT * FROM (VALUES
        ('User', 'user_id'),
        ('PasswordResetToken', 'prt_id'),
        ('Batch', 'batch_id'),
        ('Schedule', 'schedule_id'),
        ('AttendanceLog', 'attendance_log_id'),
        ('Task', 'task_id'),
        ('TaskAssignment', 'task_assignment_id'),
        ('TaskSubmission', 'task_submission_id'),
        ('TaskRemark', 'task_remark_id'),
        ('LabRoom', 'lab_room_id'),
        ('ComputerUnit', 'computer_unit_id'),
        ('Inspection', 'inspection_id'),
        ('InspectionItem', 'inspection_item_id'),
        ('Conversation', 'conversation_id'),
        ('ConversationMember', 'conversation_member_id'),
        ('Message', 'message_id'),
        ('RateLimitHit', 'rate_limit_hit_id'),
        ('Notification', 'notification_id'),
        ('EscalationCase', 'escalation_case_id'),
        ('AuditLog', 'audit_log_id'),
        ('SystemConfig', 'system_config_id'),
        ('EmailOutbox', 'email_outbox_id')
        ) AS mapping(table_name, column_name)
    LOOP
        SELECT count(*) FILTER (WHERE c.column_name = 'id') = 1,
               count(*) FILTER (WHERE c.column_name = pk.column_name) = 1
        INTO old_exists, new_exists
        FROM information_schema.columns c
        WHERE c.table_schema = 'public'
          AND c.table_name = pk.table_name
          AND c.column_name IN ('id', pk.column_name);

        IF old_exists = new_exists THEN
            RAISE EXCEPTION 'Expected exactly one of id and % on public.%', pk.column_name, pk.table_name;
        END IF;

        IF old_exists THEN
            EXECUTE format('ALTER TABLE public.%I RENAME COLUMN id TO %I', pk.table_name, pk.column_name);
        END IF;
    END LOOP;
END
$$;

COMMIT;
