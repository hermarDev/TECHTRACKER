import "dotenv/config";
import { PrismaClient } from "@prisma/client";

/**
 * Raw SQL that Prisma schema cannot express. Run after `prisma db push`.
 * Replace the open-punch index atomically to update existing databases.
 */
const prisma = new PrismaClient();

async function main() {
  await prisma.$transaction([
    prisma.$executeRaw`DROP INDEX IF EXISTS "AttendanceLog_one_open_per_student_day"`,
    prisma.$executeRaw`
      CREATE UNIQUE INDEX IF NOT EXISTS "AttendanceLog_one_open_per_student_day"
      ON "AttendanceLog" ("studentId", ("shiftDate"::date))
      WHERE "timeOut" IS NULL AND status = 'PENDING';
    `,
  ]);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RateLimitHit" (
      "rate_limit_hit_id" TEXT NOT NULL,
      "bucketKey" TEXT NOT NULL,
      "attemptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "RateLimitHit_pkey" PRIMARY KEY ("rate_limit_hit_id")
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "RateLimitHit_bucketKey_attemptedAt_idx"
    ON "RateLimitHit" ("bucketKey", "attemptedAt");
  `);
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
