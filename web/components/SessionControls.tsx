"use client";

import { useState } from "react";
import type { SavedSession, User, UserSettings } from "@/lib/backend";
import { version } from "@/package.json";
import styles from "@/components/SessionControls.module.css";

export interface SessionControlsProps {
  user: User | null;
  authReady: boolean;
  busy: boolean;
  sessions: SavedSession[];
  activeSessionId: string | null;
  selectedSessionId: string | null;
  sessionName: string;
  settings: UserSettings;
  message: string | null;
  error: string | null;
  onAuth: (mode: "login" | "register", username: string, password: string) => void;
  onLogout: () => void;
  onSave: () => void;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
  onNewMachine: () => void;
  onSessionChange: (id: string | null) => void;
  onNameChange: (name: string) => void;
  onSettingsChange: (settings: UserSettings) => void;
  onSaveSettings: () => void;
}

export default function SessionControls(props: SessionControlsProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const creatingAccount = mode === "register";
  const openedSession = props.sessions.find((session) => session.id === props.activeSessionId);

  function submitAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    props.onAuth(mode, username, password);
    setPassword("");
  }

  function changeAutosyncInterval(event: React.ChangeEvent<HTMLInputElement>) {
    const seconds = Number(event.target.value) || 10;
    const interval = Math.max(10, Math.min(300, seconds));
    props.onSettingsChange({ ...props.settings, autosync_interval_seconds: interval });
  }

  function toggleAutosync(event: React.ChangeEvent<HTMLInputElement>) {
    props.onSettingsChange({ ...props.settings, autosync_enabled: event.target.checked });
  }

  function changeInitialDirectory(event: React.ChangeEvent<HTMLInputElement>) {
    props.onSettingsChange({ ...props.settings, initial_cwd: event.target.value || null });
  }

  function changeTimezone(event: React.ChangeEvent<HTMLInputElement>) {
    props.onSettingsChange({ ...props.settings, timezone: event.target.value || null });
  }

  return (
    <section className={styles.controls} aria-label="Account and saved sessions">
      <div className={styles.topRow}>
        <span className={styles.brand}>
          GlassBox <span className={styles.version}>v{version}</span>
        </span>

        {props.user ? (
          <>
            <span className={styles.identity}>
              signed in as <strong>{props.user.username}</strong>
            </span>
            <button className={styles.button} disabled={props.busy} onClick={props.onLogout}>
              log out
            </button>
          </>
        ) : (
          <form className={styles.authForm} onSubmit={submitAuth}>
            <label>
              <span className={styles.srOnly}>Username</span>
              <input
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                minLength={3}
                maxLength={64}
                required
                placeholder="username"
              />
            </label>
            <label>
              <span className={styles.srOnly}>Password</span>
              <input
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                type="password"
                autoComplete={creatingAccount ? "new-password" : "current-password"}
                minLength={10}
                maxLength={256}
                required
                placeholder="password (10+ characters)"
              />
            </label>
            <button className={styles.button} disabled={props.busy || !props.authReady}>
              {creatingAccount ? "create account" : "sign in"}
            </button>
            <button
              className={styles.linkButton}
              type="button"
              onClick={() => setMode(creatingAccount ? "login" : "register")}
            >
              {creatingAccount ? "sign in" : "create account"}
            </button>
          </form>
        )}
      </div>

      {props.user && (
        <>
          <div className={styles.row}>
            <label className={styles.field}>
              <span>saved session</span>
              <select
                value={props.selectedSessionId ?? ""}
                onChange={(event) => props.onSessionChange(event.target.value || null)}
              >
                <option value="">current machine</option>
                {props.sessions.map((session) => (
                  <option key={session.id} value={session.id}>
                    {session.name}
                  </option>
                ))}
              </select>
            </label>

            <label className={styles.field}>
              <span>name</span>
              <input
                value={props.sessionName}
                maxLength={120}
                onChange={(event) => props.onNameChange(event.target.value)}
              />
            </label>

            <button className={styles.button} disabled={props.busy} onClick={props.onSave}>
              save
            </button>
            {props.selectedSessionId && (
              <>
                <button className={styles.button} disabled={props.busy} onClick={props.onOpen}>
                  open
                </button>
                <button className={styles.button} disabled={props.busy} onClick={props.onRename}>
                  rename
                </button>
                <button className={styles.button} disabled={props.busy} onClick={props.onDelete}>
                  delete
                </button>
              </>
            )}
            {props.activeSessionId && (
              <span className={styles.opened}>
                opened: {openedSession?.name ?? "saved session"}
              </span>
            )}
            <button className={styles.button} disabled={props.busy} onClick={props.onNewMachine}>
              new machine
            </button>
          </div>

          <details className={styles.preferences}>
            <summary>preferences</summary>
            <div className={styles.row}>
              <label className={styles.checkField}>
                <input
                  type="checkbox"
                  checked={props.settings.autosync_enabled}
                  onChange={toggleAutosync}
                />
                autosync
              </label>
              <label className={styles.field}>
                <span>interval (10–300 seconds)</span>
                <input
                  type="number"
                  min={10}
                  max={300}
                  value={props.settings.autosync_interval_seconds}
                  onChange={changeAutosyncInterval}
                />
              </label>
              <label className={styles.field}>
                <span>initial directory</span>
                <input
                  value={props.settings.initial_cwd ?? ""}
                  maxLength={512}
                  placeholder="default"
                  onChange={changeInitialDirectory}
                />
              </label>
              <label className={styles.field}>
                <span>timezone</span>
                <input
                  value={props.settings.timezone ?? ""}
                  maxLength={128}
                  placeholder="default"
                  onChange={changeTimezone}
                />
              </label>
              <button
                className={styles.button}
                disabled={props.busy}
                onClick={props.onSaveSettings}
              >
                save preferences
              </button>
            </div>
          </details>
        </>
      )}

      {(props.message || props.error) && (
        <p
          role={props.error ? "alert" : "status"}
          className={props.error ? styles.error : styles.message}
        >
          {props.error ?? props.message}
        </p>
      )}
    </section>
  );
}
