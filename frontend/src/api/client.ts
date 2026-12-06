// SPDX-License-Identifier: AGPL-3.0-only
import { readSecure, removeSecure, writeSecure } from '../lib/secure-storage.js';

const STORAGE_KEY = 'dominus_api_key';
const DEVICE_KEY = 'dominus_device_token';
/**
 * A bundled Capacitor app does not share the web origin: `/api/v1` would
 * resolve against `capacitor://localhost`. The build sets an absolute API
 * origin; the web build keeps the relative, same-origin default.
 */
const BASE_URL = import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, '') || '/api/v1';
/** Store builds hide every price and purchase path (ADR-0114, ADR-0117). */
export const IS_STORE_BUILD = import.meta.env.VITE_APP_VARIANT === 'store';

export function getStoredApiKey(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(DEVICE_KEY);
  } catch {
    return null;
  }
}

/** A long-lived device credential (ADR-0116), distinct from a session API key. */
export function storeDeviceToken(token: string): void {
  try {
    localStorage.setItem(DEVICE_KEY, token);
  } catch {
    /* non-fatal */
  }
  void writeSecure(DEVICE_KEY, token);
}

export function clearDeviceToken(): void {
  try {
    localStorage.removeItem(DEVICE_KEY);
  } catch {
    /* non-fatal */
  }
  void removeSecure(DEVICE_KEY);
}

export function getStoredDeviceToken(): string | null {
  try {
    return localStorage.getItem(DEVICE_KEY);
  } catch {
    return null;
  }
}

/** Native secure storage wins when a Capacitor plugin is installed. */
export async function getStoredCredential(): Promise<string | null> {
  const secure = await readSecure(DEVICE_KEY);
  return secure ?? getStoredApiKey();
}

export function storeApiKey(key: string): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, key);
  } catch {
    /* non-fatal */
  }
}

export function clearApiKey(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* non-fatal */
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const USAGE_LABELS: Record<string, string> = {
  domains_tracked: 'tracked domains',
  candidates_scored: 'scored candidates per month',
  api_calls: 'API calls per month',
};

function usageLimitMessage(usage?: { feature?: string; limitValue?: number | null }): string {
  const what = USAGE_LABELS[usage?.feature ?? ''] ?? 'this feature';
  const limit = usage?.limitValue;
  return limit != null
    ? `Your plan allows ${limit} ${what}. Upgrade on the Billing page to continue.`
    : 'You reached the limit of your plan. Upgrade on the Billing page to continue.';
}

export function isUsageLimitError(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'USAGE_LIMIT_EXCEEDED';
}

let onUnauthorized: (() => void) | null = null;

export function setOnUnauthorized(handler: () => void): void {
  onUnauthorized = handler;
}

/**
 * The anonymous public namespace (shareable scores, ADR-0030) is mounted at the
 * server root as `/public/*`, not under the authenticated `/api/v1` prefix.
 */
export function resolveUrl(path: string): string {
  const absolute = /^https?:\/\//.test(BASE_URL);
  if (path.startsWith('/public/')) {
    // In a bundled Capacitor app the webview origin is not the API origin.
    // Legal documents and share links live under /public/*, so they need the
    // same absolute base as authenticated calls (ADR-0030, ADR-0114).
    return absolute ? `${BASE_URL}${path}` : path;
  }
  return path.startsWith('/') ? `${BASE_URL}${path}` : `${BASE_URL}/${path}`;
}

/** Only the session-scoped API key is safe to put in an EventSource URL. */
export function getStoredSessionApiKey(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const apiKey = await getStoredCredential();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const outerSignal = options.signal as AbortSignal | undefined;

  const url = resolveUrl(path);

  const res = await fetch(url, { ...options, signal: outerSignal, headers });

  if (res.status === 401) {
    clearApiKey();
    // A revoked device token must not leave the UI "signed in" with every
    // request failing (ADR-0116).
    clearDeviceToken();
    onUnauthorized?.();
    throw new ApiError(res.status, 'UNAUTHORIZED', 'Authentication required');
  }

  // 403 means "authenticated but not allowed" (e.g. role-gated admin
  // routes). The session is still valid, so the key must NOT be cleared —
  // clearing it would log the user out for a role problem, not a session
  // problem. The server error body carries the structured code/message.
  if (res.status === 403) {
    const body = await res
      .json()
      .catch(() => ({ error: { code: 'FORBIDDEN', message: res.statusText } }));
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'FORBIDDEN',
      body?.error?.message ?? 'Forbidden',
    );
  }

  if (!res.ok) {
    const body = await res
      .json()
      .catch(() => ({ error: { code: 'UNKNOWN', message: res.statusText } }));
    // A plan limit is a product moment, not a failure: say what the plan
    // allows and where to change it, instead of "50 + 1 > 50".
    if (res.status === 429 && body?.error?.code === 'USAGE_LIMIT_EXCEEDED') {
      throw new ApiError(res.status, 'USAGE_LIMIT_EXCEEDED', usageLimitMessage(body?.usage));
    }
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'UNKNOWN',
      body?.error?.message ?? res.statusText,
    );
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal): Promise<T> => request<T>(path, { signal }),
  post: <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined, signal }),
  put: <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> =>
    request<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined, signal }),
  patch: <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> =>
    request<T>(path, { method: 'PATCH', body: body ? JSON.stringify(body) : undefined, signal }),
  delete: <T>(path: string, signal?: AbortSignal): Promise<T> =>
    request<T>(path, { method: 'DELETE', signal }),
  /** DELETE with a JSON body, required by the typed erasure confirmation. */
  deleteWithBody: <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> =>
    request<T>(path, {
      method: 'DELETE',
      body: body ? JSON.stringify(body) : undefined,
      signal,
    }),
};
