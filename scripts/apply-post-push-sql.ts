import "dotenv/config";
import { readFile } from "node:fs/promises";
import { PrismaClient } from "@prisma/client";

/**
 * Raw SQL that Prisma schema cannot express. Run after `prisma db push`.
 * Replace the open-punch index atomically to update existing databases.
 */
const prisma = new PrismaClient();

async function main() {
  const backfillWindows = await readFile(
    new URL("../prisma/sql/backfill_attendance_schedule_windows.sql", import.meta.url),
    "utf8",
  );
  await prisma.$transaction([
    prisma.$executeRawUnsafe(backfillWindows),
    prisma.$executeRaw`DROP INDEX IF EXISTS "AttendanceLog_one_open_per_student_day"`,
    prisma.$executeRaw`
      CREATE UNIQUE INDEX IF NOT EXISTS "AttendanceLog_one_open_per_student_day"
      ON "AttendanceLog" ("studentId", ("shiftDate"::date))
      WHERE "timeOut" IS NULL AND status = 'PENDING';
    `,
    prisma.$executeRaw`
      CREATE INDEX IF NOT EXISTS "AttendanceLog_photoInKey_present_idx"
      ON "AttendanceLog" ("photoInKey") WHERE "photoInKey" IS NOT NULL;
    `,
    prisma.$executeRaw`
      CREATE INDEX IF NOT EXISTS "AttendanceLog_photoOutKey_present_idx"
      ON "AttendanceLog" ("photoOutKey") WHERE "photoOutKey" IS NOT NULL;
    `,
    prisma.$executeRaw`
      CREATE INDEX IF NOT EXISTS "InspectionItem_photoKey_present_idx"
      ON "InspectionItem" ("photoKey") WHERE "photoKey" IS NOT NULL;
    `,
    prisma.$executeRaw`
      CREATE INDEX IF NOT EXISTS "Message_attachmentKey_present_idx"
      ON "Message" ("attachmentKey") WHERE "attachmentKey" IS NOT NULL;
    `,
    prisma.$executeRaw`
      CREATE INDEX IF NOT EXISTS "EmailOutbox_createdAt_unsent_idx"
      ON "EmailOutbox" ("createdAt") WHERE "sentAt" IS NULL;
    `,
    prisma.$executeRaw`
      CREATE INDEX IF NOT EXISTS "Notification_userId_unread_idx"
      ON "Notification" ("userId") WHERE "isRead" = false;
    `,
  ]);
  console.log("Post-push SQL applied.");
}

main()
  .catch((error: unknown) => {
    console.error("Post-push SQL failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
