"use client";

import * as React from "react";

export interface PaginatedFetcher {
  fetchJson<T>(
    url: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; status: number; body: T & { error?: string } }>;
}

export async function jsonFetch<T>(
  url: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; body: T & { error?: string } }> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { ok: res.ok, status: res.status, body };
}

export const httpPaginatedFetcher: PaginatedFetcher = {
  fetchJson: <T,>(url: string, signal?: AbortSignal) => jsonFetch<T>(url, { signal }),
};

export function buildPaginatedUrl(
  endpoint: string,
  page: number,
  pageSize: number,
  filters: Record<string, string>,
): string {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  for (const [key, value] of Object.entries(filters)) {
    const trimmed = value.trim();
    if (trimmed) params.set(key, trimmed);
  }
  return `${endpoint}?${params.toString()}`;
}

export function usePaginatedResource<
  TRow,
  TFilters extends Record<string, string>,
  TResponse extends { data?: TRow[]; total?: number } = { data?: TRow[]; total?: number },
>({
  endpoint,
  initialFilters,
  initialPageSize = 15,
  debounceMs = 300,
  enabled = true,
  fallbackError = "Data could not be loaded.",
  fetcher = httpPaginatedFetcher,
}: {
  endpoint: string;
  initialFilters: TFilters;
  initialPageSize?: number;
  debounceMs?: number;
  enabled?: boolean;
  fallbackError?: string;
  fetcher?: PaginatedFetcher;
}) {
  const [rows, setRows] = React.useState<TRow[]>([]);
  const [response, setResponse] = React.useState<TResponse | null>(null);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSizeState] = React.useState(initialPageSize);
  const [total, setTotal] = React.useState(0);
  const [filters, setFilters] = React.useState<TFilters>(initialFilters);
  const [debouncedFilters, setDebouncedFilters] = React.useState<TFilters>(initialFilters);
  const [loadedKey, setLoadedKey] = React.useState<string>("");
  const [error, setError] = React.useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = React.useState(0);

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedFilters(filters);
    }, debounceMs);
    return () => window.clearTimeout(timer);
  }, [filters, debounceMs]);

  const requestUrl = buildPaginatedUrl(endpoint, page, pageSize, debouncedFilters);
  const requestKey = `${requestUrl}::${reloadNonce}`;
  const loading = enabled && loadedKey !== requestKey;

  React.useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const run = async () => {
      try {
        const { ok, body } = await fetcher.fetchJson<TResponse>(requestUrl, controller.signal);
        if (controller.signal.aborted) return;
        if (!ok) {
          setError(body.error ?? fallbackError);
          return;
        }
        setError(null);
        setResponse(body);
        setRows(Array.isArray(body.data) ? body.data : []);
        setTotal(typeof body.total === "number" ? body.total : 0);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : fallbackError);
        }
      } finally {
        if (!controller.signal.aborted) setLoadedKey(requestKey);
      }
    };
    void run();
    return () => controller.abort();
  }, [requestUrl, requestKey, enabled, fallbackError, fetcher]);

  const setFilter = React.useCallback(<K extends keyof TFilters>(key: K, value: TFilters[K]) => {
    setPage(1);
    setFilters((prev) => ({ ...prev, [key]: value }));
  }, []);

  const setPageSize = React.useCallback((size: number) => {
    setPage(1);
    setPageSizeState(size);
  }, []);

  const reload = React.useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  return {
    rows,
    response,
    page,
    pageSize,
    total,
    filters,
    debouncedFilters,
    loading,
    error,
    setPage,
    setPageSize,
    setFilter,
    reload,
  };
}

export async function downloadCsvFromEndpoint(
  url: string,
  filename: string,
  fallbackError: string,
): Promise<void> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    const message = await response.text();
    let reason = fallbackError;
    try {
      const body = JSON.parse(message) as { error?: string };
      if (body.error) reason = body.error;
    } catch {
      if (message.trim()) reason = message;
    }
    throw new Error(reason);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}
