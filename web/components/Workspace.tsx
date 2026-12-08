"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import SessionControls from "@/components/SessionControls";
import Terminal from "@/components/Terminal";
import {
  BackendError,
  createSession,
  currentUser,
  decodeSnapshot,
  deleteSession,
  getSession,
  getSettings,
  listSessions,
  login,
  logout,
  register,
  renameSession,
  saveSettings,
  updateSessionSnapshot,
  watchAccountChanges,
  type SavedSession,
  type User,
  type UserSettings,
} from "@/lib/backend";
import {
  loadEngine,
  loadSessionPrivate,
  setStartupDefaults,
  setAccountHome,
  snapshotPrivate,
  snapshotReady,
} from "@/lib/wasm-bridge";

const DEFAULT_SETTINGS: UserSettings = {
  autosync_enabled: true,
  autosync_interval_seconds: 30,
  initial_cwd: null,
  timezone: null,
};

interface SnapshotOperation {
  bytes: Uint8Array;
  sessionId: string | null;
  name: string;
  operationId: string;
  createClientId: string;
  authGeneration: number;
  machineGeneration: number;
}

function sameBytes(left: Uint8Array | null, right: Uint8Array): boolean {
  if (!left || left.length !== right.length) return false;
  return left.every((byte, index) => byte === right[index]);
}

function conflictCopyName(name: string): string {
  const suffix = ` (conflict ${new Date().toLocaleString()})`;
  return `${name.slice(0, Math.max(1, 120 - suffix.length))}${suffix}`;
}

async function getSignedInUser() {
  try {
    return await currentUser();
  } catch (error) {
    if (error instanceof BackendError && error.status === 401) return null;
    throw error;
  }
}

export default function Workspace() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authChecking, setAuthChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [terminalReady, setTerminalReady] = useState(false);
  const [engineVersion, setEngineVersion] = useState(0);
  const [sessions, setSessions] = useState<SavedSession[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<SavedSession | null>(null);
  const [sessionName, setSessionName] = useState("My session");
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const userRef = useRef<User | null>(null);
  const authReadyRef = useRef(false);
  const activeSessionRef = useRef<SavedSession | null>(null);
  const authGeneration = useRef(0);
  const machineGeneration = useRef(0);
  const settingsRef = useRef(DEFAULT_SETTINGS);
  const lastSnapshot = useRef<Uint8Array | null>(null);
  const pendingSnapshot = useRef<Uint8Array | null>(null);
  const queuedLatest = useRef<SnapshotOperation | null>(null);
  const saveInFlight = useRef(false);
  const autosyncDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosyncInterval = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    authReadyRef.current = authReady;
  }, [authReady]);

  const assignUser = useCallback((nextUser: User | null) => {
    authGeneration.current += 1;
    userRef.current = nextUser;
    setUser(nextUser);
    activeSessionRef.current = null;
    setActiveSession(null);
    pendingSnapshot.current = null;
    queuedLatest.current = null;
    if (autosyncDebounce.current) clearTimeout(autosyncDebounce.current);
    autosyncDebounce.current = null;
    if (autosyncInterval.current) clearInterval(autosyncInterval.current);
    autosyncInterval.current = null;
  }, []);

  const reloadFreshMachine = useCallback(() => {
    machineGeneration.current += 1;
    window.location.replace(window.location.pathname);
  }, []);

  useEffect(() => {
    let cancelled = false;

    function removeOldSessionLink() {
      const url = new URL(window.location.href);
      if (!url.searchParams.has("session")) return;
      url.searchParams.delete("session");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }

    async function verifyAccount() {
      if (document.visibilityState !== "visible" || !authReadyRef.current) return;
      setAuthChecking(true);
      try {
        const current = await getSignedInUser();
        if (current?.id !== userRef.current?.id) reloadFreshMachine();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setAuthChecking(false);
      }
    }

    function onVisibility() {
      if (document.visibilityState !== "visible") setAuthChecking(true);
      else void verifyAccount();
    }

    function onFocus() {
      void verifyAccount();
    }

    async function loadAccountWorkspace(account: User) {
      userRef.current = account;
      setUser(account);
      const [savedSettings, savedSessions] = await Promise.all([getSettings(), listSessions()]);
      if (cancelled) return;

      settingsRef.current = savedSettings;
      setSettings(savedSettings);
      setSessions(savedSessions);

      const home = setAccountHome(account.username);
      if (!home.ok) throw new Error(home.error || "Could not create the account home directory.");
      const defaults = setStartupDefaults(
        savedSettings.initial_cwd ?? "",
        savedSettings.timezone ?? "",
      );
      if (!defaults.ok) setError(defaults.error || "Could not apply machine defaults.");
      lastSnapshot.current = snapshotPrivate()?.slice() ?? null;
    }

    async function startWorkspace() {
      try {
        await loadEngine();
        setTerminalReady(true);
        lastSnapshot.current = snapshotPrivate()?.slice() ?? null;
        const account = await getSignedInUser();
        if (!cancelled && account) await loadAccountWorkspace(account);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        if (!cancelled) setAuthReady(true);
      }
    }

    removeOldSessionLink();
    const stopWatching = watchAccountChanges(reloadFreshMachine);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    void startWorkspace();

    return () => {
      cancelled = true;
      stopWatching();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      if (autosyncDebounce.current) clearTimeout(autosyncDebounce.current);
      if (autosyncInterval.current) clearInterval(autosyncInterval.current);
    };
  }, [reloadFreshMachine]);

  async function refreshAccountData(generation: number) {
    const [savedSettings, savedSessions] = await Promise.all([getSettings(), listSessions()]);
    if (generation !== authGeneration.current) return;
    settingsRef.current = savedSettings;
    setSettings(savedSettings);
    setSessions(savedSessions);
  }

  const retry = useCallback(async <T,>(
    operation: () => Promise<T>,
    auth: number,
    machine: number,
  ): Promise<T | null> => {
    let delay = 1000;

    while (
      userRef.current &&
      auth === authGeneration.current &&
      machine === machineGeneration.current
    ) {
      try {
        return await operation();
      } catch (caught) {
        if (caught instanceof BackendError && (caught.status === 401 || caught.status === 403)) {
          setError("Your sign-in expired. Sign in again before saving changes.");
          return null;
        }
        if (caught instanceof BackendError && caught.status < 500 && caught.status !== 429) {
          throw caught;
        }

        await new Promise<void>((resolve) => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, 60_000);
      }
    }
    return null;
  }, []);

  const processSnapshot = useCallback(async (operation: SnapshotOperation) => {
    function isCurrent() {
      return operation.authGeneration === authGeneration.current &&
        operation.machineGeneration === machineGeneration.current;
    }

    function clearPending() {
      if (sameBytes(pendingSnapshot.current, operation.bytes)) pendingSnapshot.current = null;
    }

    async function saveNewSession() {
      const created = await retry(
        () => createSession(operation.name, operation.bytes, operation.createClientId),
        operation.authGeneration,
        operation.machineGeneration,
      );
      if (!created) {
        clearPending();
        return;
      }
      if (!isCurrent()) return;

      activeSessionRef.current = created;
      setActiveSession(created);
      setSelectedSessionId(created.id);
      setSessions((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      lastSnapshot.current = operation.bytes.slice();
      clearPending();
      setMessage(`Saved ${created.name}.`);
    }

    async function saveExistingSession(active: SavedSession) {
      const expectedRevision = active.revision;
      const saved = await retry(
        () => updateSessionSnapshot(
          active.id,
          expectedRevision,
          operation.operationId,
          operation.bytes,
        ),
        operation.authGeneration,
        operation.machineGeneration,
      );
      if (!saved) {
        clearPending();
        return;
      }
      if (!isCurrent() || activeSessionRef.current?.id !== active.id) return;

      const updated = { ...active, revision: saved.revision, updated_at: new Date().toISOString() };
      activeSessionRef.current = updated;
      setActiveSession(updated);
      setSessions((current) => current.map((item) => item.id === updated.id ? updated : item));
      lastSnapshot.current = operation.bytes.slice();
      clearPending();
      setMessage(`Saved ${updated.name}.`);
    }

    async function saveConflictCopy(active: SavedSession) {
      try {
        const copyName = conflictCopyName(active.name);
        const copyId = crypto.randomUUID();
        const copy = await retry(
          () => createSession(copyName, operation.bytes, copyId),
          operation.authGeneration,
          operation.machineGeneration,
        );
        if (copy && isCurrent()) {
          activeSessionRef.current = null;
          setActiveSession(null);
          setSessions((current) => [copy, ...current.filter((item) => item.id !== copy.id)]);
          setSelectedSessionId(copy.id);
          lastSnapshot.current = operation.bytes.slice();
          setMessage(
            `A newer version existed. Saved this snapshot as ${copy.name}; ` +
            "open it to continue autosync.",
          );
        }
        clearPending();
      } catch (copyError) {
        if (!isCurrent()) return;
        clearPending();
        setError(copyError instanceof Error ? copyError.message : String(copyError));
      }
    }

    if (!userRef.current || !isCurrent()) return;

    const active = activeSessionRef.current;
    if (operation.sessionId && active?.id !== operation.sessionId) {
      clearPending();
      return;
    }

    try {
      if (active) await saveExistingSession(active);
      else await saveNewSession();
    } catch (caught) {
      if (!isCurrent()) return;

      const current = activeSessionRef.current;
      if (
        caught instanceof BackendError &&
        caught.status === 409 &&
        current &&
        current.id === operation.sessionId
      ) {
        await saveConflictCopy(current);
      } else {
        clearPending();
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    }
  }, [retry]);

  const saveQueuedSnapshots = useCallback(async (first: SnapshotOperation) => {
    saveInFlight.current = true;
    try {
      let next: SnapshotOperation | null = first;
      while (next) {
        await processSnapshot(next);
        next = queuedLatest.current;
        queuedLatest.current = null;
      }
    } finally {
      saveInFlight.current = false;
    }
  }, [processSnapshot]);

  const enqueueSnapshot = useCallback((
    bytes: Uint8Array,
    target: SavedSession | null,
    name: string,
  ) => {
    const operation: SnapshotOperation = {
      bytes: bytes.slice(),
      sessionId: target?.id ?? null,
      name,
      operationId: crypto.randomUUID(),
      createClientId: crypto.randomUUID(),
      authGeneration: authGeneration.current,
      machineGeneration: machineGeneration.current,
    };
    pendingSnapshot.current = operation.bytes.slice();
    if (saveInFlight.current) {
      queuedLatest.current = operation;
      return;
    }
    void saveQueuedSnapshots(operation);
  }, [saveQueuedSnapshots]);

  const flushAutosync = useCallback(() => {
    const active = activeSessionRef.current;
    if (!userRef.current || !active || busy || authChecking) return;
    if (!settingsRef.current.autosync_enabled) return;

    const readiness = snapshotReady();
    if (!readiness.ready) return;
    const bytes = snapshotPrivate();
    if (!bytes) return;
    if (sameBytes(lastSnapshot.current, bytes) || sameBytes(pendingSnapshot.current, bytes)) return;

    enqueueSnapshot(bytes, active, active.name);
  }, [authChecking, busy, enqueueSnapshot]);

  const markDirty = useCallback(() => {
    if (!activeSessionRef.current || busy || authChecking) return;
    if (!settingsRef.current.autosync_enabled) return;

    if (autosyncDebounce.current) clearTimeout(autosyncDebounce.current);
    autosyncDebounce.current = setTimeout(flushAutosync, 5000);
  }, [authChecking, busy, flushAutosync]);

  useEffect(() => {
    if (!user || !settings.autosync_enabled) return;
    const interval = settings.autosync_interval_seconds * 1000;
    autosyncInterval.current = setInterval(flushAutosync, interval);

    return () => {
      if (autosyncInterval.current) clearInterval(autosyncInterval.current);
      autosyncInterval.current = null;
    };
  }, [user, settings.autosync_enabled, settings.autosync_interval_seconds, flushAutosync]);

  async function handleAuth(mode: "login" | "register", username: string, password: string) {
    setBusy(true);
    setError(null);
    try {
      const signIn = mode === "register" ? register : login;
      const next = await signIn(username, password);

      assignUser(next);
      const home = setAccountHome(next.username);
      if (!home.ok) throw new Error(home.error || "Could not create the account home directory.");
      setEngineVersion((version) => version + 1);
      const generation = authGeneration.current;
      await refreshAccountData(generation);
      setMessage(`${mode === "register" ? "Created account" : "Signed in"} as ${next.username}.`);
      markDirty();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    if (!confirmDiscard("Log out and discard changes that have not finished saving?")) return;

    setBusy(true);
    setError(null);
    try {
      await logout();
      reloadFreshMachine();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setBusy(false);
    }
  }

  async function openSelectedSession() {
    if (!selectedSessionId || !userRef.current) throw new Error("Select a saved session first");

    const currentReadiness = snapshotReady();
    if (!currentReadiness.ready) {
      throw new Error(currentReadiness.reason || "Stop active jobs before opening a saved session");
    }
    if (!confirmDiscard("Open this saved session and discard current machine changes?")) return;

    const generation = authGeneration.current;
    const machine = ++machineGeneration.current;
    queuedLatest.current = null;
    pendingSnapshot.current = null;
    const previousActive = activeSessionRef.current;
    setBusy(true);
    try {
      const saved = await getSession(selectedSessionId);
      if (generation !== authGeneration.current || machine !== machineGeneration.current) return;

      const readiness = snapshotReady();
      if (!readiness.ready) {
        throw new Error(readiness.reason || "The current machine still has active jobs");
      }
      if (!loadSessionPrivate(decodeSnapshot(saved.snapshot))) {
        throw new Error("The saved session could not be opened");
      }

      const row = sessions.find((item) => item.id === saved.id) ?? {
        id: saved.id,
        name: saved.name,
        revision: saved.revision,
        created_at: "",
        updated_at: "",
      };
      const opened = { ...row, name: saved.name, revision: saved.revision };
      activeSessionRef.current = opened;
      setActiveSession(opened);
      setSessionName(opened.name);
      setSelectedSessionId(opened.id);
      lastSnapshot.current = snapshotPrivate()?.slice() ?? null;
      pendingSnapshot.current = null;
      setEngineVersion((version) => version + 1);
      setMessage(`Opened ${opened.name}.`);
    } catch (caught) {
      if (generation === authGeneration.current && machine === machineGeneration.current) {
        activeSessionRef.current = previousActive;
        setActiveSession(previousActive);
      }
      throw caught;
    } finally {
      if (generation === authGeneration.current && machine === machineGeneration.current) {
        setBusy(false);
      }
    }
  }

  function saveCurrentSession() {
    if (!userRef.current) throw new Error("Sign in to save sessions");
    const readiness = snapshotReady();
    if (!readiness.ready) throw new Error(readiness.reason || "Pause jobs before saving");
    const bytes = snapshotPrivate();
    if (!bytes) throw new Error("The current machine cannot be saved");
    const active = activeSessionRef.current;
    const name = (active?.name ?? sessionName).trim();
    if (!name) throw new Error("Enter a name for this session");
    enqueueSnapshot(bytes, active, name);
  }

  async function renameSelectedSession() {
    if (!selectedSessionId) throw new Error("Select a saved session first");
    const generation = authGeneration.current;
    const updated = await renameSession(selectedSessionId, sessionName.trim());
    if (generation !== authGeneration.current) return;
    setSessions((current) => current.map((item) => item.id === updated.id ? updated : item));
    if (activeSessionRef.current?.id === updated.id) {
      activeSessionRef.current = updated;
      setActiveSession(updated);
    }
    setMessage(`Renamed session to ${updated.name}.`);
  }

  async function deleteSelectedSession() {
    if (!selectedSessionId) throw new Error("Select a saved session first");
    const target = sessions.find((item) => item.id === selectedSessionId);
    if (!target || !window.confirm(`Delete “${target.name}” and its private snapshot?`)) return;
    const generation = authGeneration.current;
    if (activeSessionRef.current?.id === target.id) {
      machineGeneration.current += 1;
      activeSessionRef.current = null;
      setActiveSession(null);
      pendingSnapshot.current = null;
      queuedLatest.current = null;
      lastSnapshot.current = snapshotPrivate()?.slice() ?? null;
    }
    await deleteSession(target.id);
    if (generation !== authGeneration.current) return;
    setSessions((current) => current.filter((item) => item.id !== target.id));
    setSelectedSessionId(null);
    setMessage(`Deleted ${target.name}.`);
  }

  async function persistSettings() {
    const generation = authGeneration.current;
    const saved = await saveSettings(settings);
    if (generation !== authGeneration.current) return;
    settingsRef.current = saved;
    setSettings(saved);
    setMessage("Preferences saved. Initial directory and timezone apply to new machines.");
  }

  function updateSettings(value: UserSettings) {
    settingsRef.current = value;
    setSettings(value);
  }

  function hasUnsavedMachineChanges(): boolean {
    if (saveInFlight.current || queuedLatest.current || pendingSnapshot.current) return true;
    if (!snapshotReady().ready) return true;
    const bytes = snapshotPrivate();
    return bytes !== null && !sameBytes(lastSnapshot.current, bytes);
  }

  function confirmDiscard(message: string) {
    if (!hasUnsavedMachineChanges()) return true;
    return window.confirm(message);
  }

  function startNewMachine() {
    if (!confirmDiscard("Start a fresh machine and discard unsaved changes?")) return;
    reloadFreshMachine();
  }

  async function runAction(action: () => void | Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  function changeSelection(id: string | null) {
    setSelectedSessionId(id);
    const selected = sessions.find((item) => item.id === id);
    setSessionName(selected?.name ?? "My session");
  }

  const controlsBusy = busy || authChecking;
  const terminalDisabled = !terminalReady || !authReady || controlsBusy;

  return (
    <main className="workspace">
      <SessionControls
        user={user}
        authReady={authReady}
        busy={controlsBusy}
        sessions={sessions}
        activeSessionId={activeSession?.id ?? null}
        selectedSessionId={selectedSessionId}
        sessionName={sessionName}
        settings={settings}
        message={message}
        error={error}
        onAuth={handleAuth}
        onLogout={handleLogout}
        onSave={() => void runAction(saveCurrentSession)}
        onOpen={() => void runAction(openSelectedSession)}
        onRename={() => void runAction(renameSelectedSession)}
        onDelete={() => void runAction(deleteSelectedSession)}
        onNewMachine={startNewMachine}
        onSessionChange={changeSelection}
        onNameChange={setSessionName}
        onSettingsChange={updateSettings}
        onSaveSettings={() => void runAction(persistSettings)}
      />
      <Terminal
        key={engineVersion}
        authenticated={Boolean(user)}
        disabled={terminalDisabled}
        onDirty={markDirty}
        onError={setError}
      />
    </main>
  );
}
