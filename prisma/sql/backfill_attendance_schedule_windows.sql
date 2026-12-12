-- Run after adding the nullable snapshot columns, before enabling Schedule edits.
UPDATE "AttendanceLog" AS a
SET "scheduleStartTime" = s."startTime",
    "scheduleEndTime" = s."endTime",
    "scheduleGraceMinutes" = s."graceMinutes"
FROM "Schedule" AS s
WHERE a."scheduleId" = s.schedule_id
  AND a."scheduleStartTime" IS NULL
  AND a."scheduleEndTime" IS NULL
  AND a."scheduleGraceMinutes" IS NULL;
