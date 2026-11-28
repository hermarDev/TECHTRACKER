export function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; body: T & { error?: string } }> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { ok: res.ok, body };
}
