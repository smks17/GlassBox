export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  cwd: string;
  user: string;
  at: string; // the shell's clock when the line ran, "15:04:05"
}

declare global {
  interface Window {
    execute?: (input: string) => ExecResult;
    complete?: (line: string) => Completion;
    upload?: (path: string, data: Uint8Array) => ExecResult;
    download?: (path: string) => DownloadResult;
    snapshotReady?: () => SnapshotReadiness;
    setStartupDefaults?: (cwd: string, timezone: string) => StartupDefaultsResult;
    setAccountHome?: (accountID: string) => StartupDefaultsResult;
    // Browser sharing uses a snapshot without command history or account password hashes.
    snapshot?: () => Uint8Array | null;
    loadSession?: (data: Uint8Array) => boolean;
    // Local browser saves retain the private session history and account data.
    snapshotPrivate?: () => Uint8Array | null;
    loadSessionPrivate?: (data: Uint8Array) => boolean;
    shutdown?: () => Promise<boolean>;
    __engineReady?: boolean;
  }
}

declare class Go {
  importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void>;
}

let readyPromise: Promise<void> | null = null;

export function loadEngine(): Promise<void> {
  if (readyPromise) return readyPromise;

  readyPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/wasm_exec.js";
    script.onload = () => {
      const go = new Go();
      WebAssembly.instantiateStreaming(fetch("/engine.wasm"), go.importObject)
        .then((result) => {
          void go.run(result.instance);
          const deadline = Date.now() + 5000;
          const check = () => {
            if (window.__engineReady) {
              resolve();
              return;
            }
            if (Date.now() > deadline) {
              reject(new Error("engine loaded but execute was not registered"));
              return;
            }
            setTimeout(check, 10);
          };
          check();
        })
        .catch(reject);
    };
    script.onerror = () => reject(new Error("failed to load wasm_exec.js"));
    document.body.appendChild(script);
  });

  return readyPromise;
}

export function execute(input: string): ExecResult {
  if (!window.execute) {
    throw new Error("execute() called before the engine finished loading");
  }
  return window.execute(input);
}

type Completion = { before: string; matches: string[] };
export type DownloadResult = { exists: boolean; regular: boolean; data: Uint8Array | null; error: string };
export type SnapshotReadiness = { ready: boolean; reason: string };
export type StartupDefaultsResult = { ok: boolean; error: string };

export function complete(line: string): Completion {
  if (!window.complete) {
    throw new Error("complete() called before the engine finished loading");
  }
  return window.complete(line);
}

export function upload(path: string, data: Uint8Array): ExecResult {
  if (!window.upload) {
    throw new Error("upload() called before the engine finished loading");
  }
  return window.upload(path, data);
}

export function download(path: string): DownloadResult {
  if (!window.download) {
    throw new Error("download() called before the engine finished loading");
  }
  return window.download(path);
}

export function snapshotReady(): SnapshotReadiness {
  if (!window.snapshotReady) {
    throw new Error("snapshotReady() called before the engine finished loading");
  }
  return window.snapshotReady();
}

export function setStartupDefaults(cwd: string, timezone: string): StartupDefaultsResult {
  if (!window.setStartupDefaults) {
    throw new Error("setStartupDefaults() called before the engine finished loading");
  }
  return window.setStartupDefaults(cwd, timezone);
}

export function setAccountHome(accountID: string): StartupDefaultsResult {
  if (!window.setAccountHome) {
    throw new Error("setAccountHome() called before the engine finished loading");
  }
  return window.setAccountHome(accountID);
}

export function snapshot(): Uint8Array | null {
  if (!window.snapshot) {
    throw new Error("snapshot() called before the engine finished loading");
  }
  return window.snapshot();
}

export function loadSession(data: Uint8Array): boolean {
  if (!window.loadSession) {
    throw new Error("loadSession() called before the engine finished loading");
  }
  return window.loadSession(data);
}

export function snapshotPrivate(): Uint8Array | null {
  if (!window.snapshotPrivate) {
    throw new Error("snapshotPrivate() called before the engine finished loading");
  }
  return window.snapshotPrivate();
}

export function loadSessionPrivate(data: Uint8Array): boolean {
  if (!window.loadSessionPrivate) {
    throw new Error("loadSessionPrivate() called before the engine finished loading");
  }
  return window.loadSessionPrivate(data);
}

// Hosts may explicitly release machine resources before discarding the engine.
export function shutdown(): Promise<boolean> {
  if (!window.shutdown) {
    throw new Error("shutdown() called before the engine finished loading");
  }
  return window.shutdown();
}
