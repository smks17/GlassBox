"use client";

import { useEffect, useRef, useState } from "react";
import { complete, download, execute, upload, type ExecResult } from "@/lib/wasm-bridge";
import styles from "@/components/Terminal.module.css";

const MAX_ENTRIES = 500;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

interface Entry {
  at: string;
  user: string;
  cwd: string;
  line: string;
  stdout: string;
  stderr: string;
}

function promptFor(user: string, cwd: string) {
  return `${user}:${cwd} ${user === "root" ? "#" : "$"}`;
}

interface TerminalProps {
  authenticated: boolean;
  disabled: boolean;
  onDirty: () => void;
  onError: (message: string | null) => void;
}

export default function Terminal({ authenticated, disabled, onDirty, onError }: TerminalProps) {
  const [location, setLocation] = useState({ cwd: "/root", user: "root" });
  const { cwd, user } = location;
  const [entries, setEntries] = useState<Entry[]>([]);
  const [input, setInput] = useState("");

  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);

  const [completions, setCompletions] = useState<string[]>([]);

  const [dragActive, setDragActive] = useState(false);
  const [downloadPath, setDownloadPath] = useState("");

  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Reading a file takes time. Check this again before writing it to the machine.
  const transferAllowed = useRef(false);
  useEffect(() => {
    transferAllowed.current = authenticated && !disabled;
    return () => {
      transferAllowed.current = false;
    };
  }, [authenticated, disabled]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries, completions]);

  // autoFocus on the <input> only fires once, at mount — and the input is
  // still `disabled` at that point (the engine hasn't loaded yet), so
  // browsers skip it. Focus explicitly the moment it becomes usable instead.
  useEffect(() => {
    if (!disabled) {
      const { cwd, user } = execute("");
      // The prompt reads current WASM state after startup or restore.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLocation({ cwd, user });
      inputRef.current?.focus();
    }
  }, [disabled]);

  function addEntry(line: string, result: ExecResult) {
    const entry = { user, cwd, line, at: result.at, stdout: result.stdout, stderr: result.stderr };
    setEntries((previous) => [...previous, entry].slice(-MAX_ENTRIES));
  }

  function runLine(line: string) {
    const result = execute(line);
    // The entry keeps the prompt the line was typed at, so a `su` shows up
    // on the next line rather than rewriting its own.
    addEntry(line, result);
    setLocation({ cwd: result.cwd, user: result.user });
    setHistory((prev) => [...prev, line]);
    setHistoryIndex(null);
    if (line.trim()) onDirty();
  }

  function moveHistory(step: number) {
    if (history.length === 0) return;
    const current = historyIndex === null ? history.length : historyIndex;
    const next = current + step;

    if (next < 0 || next >= history.length) {
      setHistoryIndex(null);
      setInput("");
      return;
    }
    setHistoryIndex(next);
    setInput(history[next]);
  }

  function handleTab() {
    setCompletions([]);

    const { before, matches } = complete(input);
    if (matches.length === 0) return;
    if (matches.length === 1) {
      setInput(before + matches[0]);
      return;
    }
    setCompletions(matches);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Tab") {
      event.preventDefault();
      handleTab();
      return;
    }

    if (event.key === "Enter") {
      runLine(input);
      setInput("");
      setCompletions([]);
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveHistory(-1);
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveHistory(1);
    }
  }

  function changeInput(event: React.ChangeEvent<HTMLInputElement>) {
    setInput(event.target.value);
    setHistoryIndex(null);
    setCompletions([]);
  }

  function focusInput() {
    // A click that ends a text-drag-select still fires as a click; refocusing
    // unconditionally would collapse the selection the user just made.
    if (window.getSelection()?.toString()) return;
    inputRef.current?.focus();
  }

  function handleDragOver(event: React.DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    if (transferAllowed.current) setDragActive(true);
  }

  function handleDragLeave(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
  }

  function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (!authenticated) {
      onError("Sign in to upload files.");
      return;
    }
    void uploadFiles(Array.from(event.dataTransfer.files));
  }

  function pickFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    void uploadFiles(files);
  }

  async function uploadFiles(files: File[]) {
    onError(null);
    for (const file of files) {
      if (!transferAllowed.current) return;
      if (file.size > MAX_FILE_BYTES) {
        onError(`${file.name} exceeds the 5 MiB file limit.`);
        continue;
      }
      if (!file.name || file.name === "." || file.name === ".." || file.name.includes("/")) {
        onError("Choose a file with a valid name.");
        continue;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!transferAllowed.current) return;
        const result = upload(`${cwd}/${file.name}`, bytes);
        addEntry(`upload ${file.name}`, result);
        if (result.exitCode === 0) onDirty();
      } catch (error) {
        onError(error instanceof Error ? error.message : "Could not upload the file.");
      }
    }
  }

  function downloadFile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!transferAllowed.current || !downloadPath.trim()) return;
    onError(null);
    try {
      const file = download(downloadPath);
      if (file.error || !file.exists || !file.regular) {
        onError(file.error || "Choose a regular file in the current machine.");
        return;
      }
      const bytes = new Uint8Array(file.data ?? []);
      const url = URL.createObjectURL(new Blob([bytes]));
      const link = document.createElement("a");
      link.href = url;
      link.download = downloadPath.split("/").pop() || "download";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not download the file.");
    }
  }

  return (
    <div
      className={styles.terminal}
      onClick={focusInput}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {dragActive && (
        <div className={styles.dropOverlay} aria-hidden="true">
          Drop to upload to {cwd}
        </div>
      )}
      <div className={styles.scrollback} ref={scrollRef}>
        {entries.map((entry, i) => (
          <div key={i} className={styles.entry}>
            <div className={styles.promptLine}>
              {entry.at && <span className={styles.stamp}>[{entry.at}]</span>}
              <span className={styles.prompt}>{promptFor(entry.user, entry.cwd)}</span>{" "}
              <span>{entry.line}</span>
            </div>
            {entry.stdout && <pre className={styles.stdout}>{entry.stdout}</pre>}
            {entry.stderr && <pre className={styles.stderr}>{entry.stderr}</pre>}
          </div>
        ))}
        <div className={styles.promptLine}>
          <span className={styles.prompt}>{promptFor(user, cwd)}</span>
          <input
            ref={inputRef}
            className={styles.input}
            value={input}
            onChange={changeInput}
            onKeyDown={handleKeyDown}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            aria-label="terminal input"
          />
        </div>
        {completions.length > 0 && (
          <div className={styles.completions}>{completions.join("  ")}</div>
        )}
      </div>
      {authenticated && (
        <form
          className={styles.transfers}
          onSubmit={downloadFile}
          onClick={(event) => event.stopPropagation()}
        >
          <label>
            Upload file{" "}
            <input type="file" multiple disabled={disabled} onChange={pickFiles} />
          </label>
          <input
            aria-label="File path"
            placeholder="File path"
            value={downloadPath}
            disabled={disabled}
            onChange={(event) => setDownloadPath(event.target.value)}
          />
          <button type="submit" disabled={disabled || !downloadPath.trim()}>
            Download
          </button>
        </form>
      )}
    </div>
  );
}
