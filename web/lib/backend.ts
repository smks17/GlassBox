const API = `${(process.env.NEXT_PUBLIC_BACKEND_URL ?? "").replace(/\/$/, "")}/api/v1`;

export interface User {
  id: string;
  username: string;
  csrf_token?: string | null;
}

export interface SavedSession {
  id: string;
  name: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface SavedSnapshot {
  id: string;
  name: string;
  revision: number;
  snapshot: string;
}

export interface UserSettings {
  autosync_enabled: boolean;
  autosync_interval_seconds: number;
  initial_cwd: string | null;
  timezone: string | null;
}

export class BackendError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "BackendError";
  }
}

let csrfToken: string | null = null;
let authGeneration = 0;

function readCsrfCookie(): string | null {
  if (typeof document === "undefined") return null;
  const cookie = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("glass_csrf="));
  return cookie ? decodeURIComponent(cookie.slice("glass_csrf=".length)) : null;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const responseGeneration = authGeneration;
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    const csrf = csrfToken ?? readCsrfCookie();
    if (csrf) headers.set("X-CSRF-Token", csrf);
  }

  const response = await fetch(`${API}${path}`, { ...init, headers, credentials: "include" });
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = await response.json();
      const detail = body.detail;
      message = typeof detail === "string" ? detail : detail?.message ?? message;
    } catch {
      // Keep the HTTP status as the fallback when the response has no JSON body.
    }
    throw new BackendError(message, response.status);
  }
  if (response.status === 204) return undefined as T;

  const body = await response.json() as T & { csrf_token?: string | null };
  if (responseGeneration === authGeneration && body && typeof body === "object" && "csrf_token" in body) {
    csrfToken = body.csrf_token ?? null;
  }
  return body;
}

export async function register(username: string, password: string): Promise<User> {
  authGeneration += 1;
  const user = await request<User>("/auth/register", { method: "POST", body: JSON.stringify({ username, password }) });
  notifyAccountChanged();
  return user;
}

export async function login(username: string, password: string): Promise<User> {
  authGeneration += 1;
  const user = await request<User>("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
  notifyAccountChanged();
  return user;
}

export async function currentUser(): Promise<User> {
  return request<User>("/auth/me");
}

export async function logout(): Promise<void> {
  const generation = ++authGeneration;
  await request<void>("/auth/logout", { method: "POST" });
  if (generation === authGeneration) csrfToken = null;
  notifyAccountChanged();
}

export async function listSessions(limit = 100): Promise<SavedSession[]> {
  return request<SavedSession[]>(`/sessions?limit=${limit}`);
}

export async function createSession(name: string, bytes: Uint8Array, clientId: string): Promise<SavedSession> {
  return request<SavedSession>("/sessions", {
    method: "POST",
    body: JSON.stringify({ name, snapshot: encodeSnapshot(bytes), client_id: clientId }),
  });
}

export async function getSession(id: string): Promise<SavedSnapshot> {
  return request<SavedSnapshot>(`/sessions/${encodeURIComponent(id)}`);
}

export async function updateSessionSnapshot(id: string, revision: number, operationId: string, bytes: Uint8Array): Promise<SavedSnapshot> {
  return request<SavedSnapshot>(`/sessions/${encodeURIComponent(id)}/snapshot`, {
    method: "PUT",
    body: JSON.stringify({ expected_revision: revision, operation_id: operationId, snapshot: encodeSnapshot(bytes) }),
  });
}

export async function renameSession(id: string, name: string): Promise<SavedSession> {
  return request<SavedSession>(`/sessions/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) });
}

export async function deleteSession(id: string): Promise<void> {
  await request<void>(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function getSettings(): Promise<UserSettings> {
  return request<UserSettings>("/settings");
}

export async function saveSettings(settings: UserSettings): Promise<UserSettings> {
  return request<UserSettings>("/settings", { method: "PATCH", body: JSON.stringify(settings) });
}

export function decodeSnapshot(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeSnapshot(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

let authChannel: BroadcastChannel | undefined;

function getAuthChannel(): BroadcastChannel | undefined {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
  // Sharing the sender with the listener keeps the publishing tab from reloading itself.
  return authChannel ??= new BroadcastChannel("glassbox-auth");
}

export function notifyAccountChanged(): void {
  getAuthChannel()?.postMessage("account-changed");
}

export function watchAccountChanges(onChange: () => void): () => void {
  const channel = getAuthChannel();
  if (!channel) return () => {};
  function onMessage(event: MessageEvent<unknown>) {
    if (event.data === "account-changed") onChange();
  }
  channel.addEventListener("message", onMessage);
  return () => channel.removeEventListener("message", onMessage);
}
