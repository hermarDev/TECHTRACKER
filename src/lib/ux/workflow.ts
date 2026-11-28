export function isActiveAccountStatus(status: string | null | undefined): boolean {
  return status === "ACTIVE";
}

export function canSubmitTaskStatus(status: string): boolean {
  return status === "IN_PROGRESS" || status === "RETURNED";
}

export function mergePageById<T extends { id: string }>(
  current: readonly T[],
  incoming: readonly T[],
  page: number,
): T[] {
  if (page <= 1) return [...incoming];
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) byId.set(item.id, item);
  return [...byId.values()];
}

export function mergeThreadMessages<T extends { id: string; createdAt: string }>(
  current: readonly T[],
  incoming: readonly T[],
): T[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
