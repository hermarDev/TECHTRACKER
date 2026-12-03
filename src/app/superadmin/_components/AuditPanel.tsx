"use client";

import { AuditLogView } from "@/components/shell/AuditLogView";

export function AuditPanel() {
  return (
    <AuditLogView
      endpoint="/api/superadmin/audit"
      exportEndpoint="/api/superadmin/audit/export"
      heading="Full system audit trail"
      caption="Full system audit entries"
      exportFilename="techtracker-audit-log.csv"
      exportLabel="Export CSV"
    />
  );
}
