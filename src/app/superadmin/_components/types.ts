import type { Role } from "@/lib/types";

export type AdminRow = {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  status: string;
  createdAt: string;
  coordinatedBatches: number;
  assignedRooms: number;
};

export type Config = {
  requiredPreOjtHours: number;
  taskCategories: string[];
  taskTemplates: TaskTemplate[];
  creditRoundingRule: string;
  autoApproveCleanAttendance: boolean;
  allowSelfRegistration: boolean;
  allowStudentSelfTasks: boolean;
  autoAcceptSelfTasks: boolean;
  requireSelfTaskEvidence: boolean;
  requireActiveShiftForUnassigned: boolean;
  allowOpenLabInspections: boolean;
  updatedAt: string;
};
export type TaskTemplate = { title: string; category: string; instructions: string };

export type BatchRow = {
  id: string;
  name: string;
  section: string;
  academicYear: string;
  isActive: boolean;
  createdAt: string;
  technicalStaff: { fullName: string } | null;
  students: { id: string }[];
};

export type EscalationRow = {
  id: string;
  sourceType: "ATTENDANCE" | "TASK_REVIEW";
  sourceId: string;
  summary: string;
  policyDetails: string;
  status: string;
  rulingNote: string | null;
  ruledAt: string | null;
  createdAt: string;
  student: { id: string; fullName: string; email: string; studentIdNo: string | null };
  raisedBy: { fullName: string; role: string } | null;
  ruledBy: { fullName: string } | null;
};

export type AuditRow = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  details: unknown;
  createdAt: string;
  actor: { fullName: string; email: string; role: string } | null;
};

export type RoomUnit = {
  id: string;
  unitCode: string;
  specs: string;
  condition: string;
  lastInspectedAt: string | null;
};

export type Room = {
  id: string;
  name: string;
  building: string;
  capacity: number;
  isActive: boolean;
  units: RoomUnit[];
};

export type Overview = {
  usersByRole: { role: Role; _count: { id: number } }[];
  batchCount: number;
  escalationsByStatus: { status: string; _count: { id: number } }[];
  inspectionCount: number;
  unreadNotifications: number;
  systemUnreadNotifications?: number;
  personalUnreadNotifications?: number;
  priorDayOpenCount?: number;
};
