import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SCHEMA_PATH = resolve(process.cwd(), "prisma/schema.prisma");

function getModelBlock(schema: string, modelName: string): string {
  const match = schema.match(new RegExp(`model\\s+${modelName}\\s*\\{([\\s\\S]*?)\\n\\}`, "m"));
  if (!match) {
    throw new Error(`Model ${modelName} not found in prisma/schema.prisma`);
  }
  return match[1];
}

describe("Issue #24: Prisma schema indexes for hottest scope queries", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf8");

  it("defines @@index([batchId]) on User", () => {
    const userBlock = getModelBlock(schema, "User");
    expect(userBlock).toMatch(/@@index\(\[batchId\]\)/);
  });

  it("defines @@index([studentId, status]) on TaskAssignment", () => {
    const taskAssignmentBlock = getModelBlock(schema, "TaskAssignment");
    expect(taskAssignmentBlock).toMatch(/@@index\(\[studentId,\s*status\]\)/);
  });
});
