//go:build js && wasm

package main

import (
	"context"
	"fmt"
	"glass/internal/engine"
	"glass/internal/engine/user"
	"sync"
	"syscall/js"
)

// reply is the shape the browser reads every command through.
func reply(r engine.Result) map[string]any {
	return map[string]any{
		"stdout":   r.Stdout,
		"stderr":   r.Stderr,
		"exitCode": r.ExitCode,
		"cwd":      r.Cwd,
		"user":     r.User,
		"at":       r.At,
	}
}

// fail is the same shape for what never reached the engine.
func fail(app *engine.App, message string) map[string]any {
	return reply(engine.Result{Stderr: message, ExitCode: 2, Cwd: app.Cwd(), User: app.User(), At: app.Now()})
}

func main() {
	app := engine.NewApp()
	if err := app.Login(user.RootName, user.RootName); err != nil {
		js.Global().Get("console").Call("error", fmt.Sprintf("GlassBox login: %v", err))
		return
	}
	shutdown := sync.OnceValue(func() bool {
		return app.Close(context.Background()) == nil
	})
	// TODO(stream-io): the engine can already stream output and be cancelled,
	// but nothing here uses it yet. To connect it:
	//   - app.SetYield with a function that parks on a MessageChannel, so a
	//     loop that never blocks still lets the page deliver a keypress.
	//   - execute returns a Promise and takes an onChunk callback, calling
	//     app.ExecuteStream on a goroutine instead of the blocking app.Execute.
	//   - an interrupt() global that cancels the context ExecuteStream was given.
	//   - Terminal.tsx and wasm-bridge.ts change with it: they move together.
	js.Global().Set("execute", js.FuncOf(func(this js.Value, args []js.Value) (result any) {
		if len(args) < 1 || args[0].Type() != js.TypeString {
			return fail(app, "execute: expected a string")
		}
		defer func() {
			if r := recover(); r != nil {
				result = fail(app, fmt.Sprintf("internal error: %v", r))
			}
		}()
		return reply(app.Execute(args[0].String()))
	}))

	js.Global().Set("complete", js.FuncOf(func(this js.Value, args []js.Value) (result any) {
		if len(args) < 1 || args[0].Type() != js.TypeString {
			return map[string]any{"before": "", "matches": []any{}}
		}
		defer func() {
			if recover() != nil {
				result = map[string]any{"before": "", "matches": []any{}}
			}
		}()
		before, matches := app.CompleteLine(args[0].String())
		out := make([]any, len(matches))
		for i, m := range matches {
			out[i] = m
		}
		return map[string]any{"before": before, "matches": out}
	}))

	js.Global().Set("upload", js.FuncOf(func(this js.Value, args []js.Value) (result any) {
		if len(args) < 2 || args[0].Type() != js.TypeString {
			return fail(app, "upload: expected a path and bytes")
		}
		defer func() {
			if r := recover(); r != nil {
				result = fail(app, fmt.Sprintf("internal error: %v", r))
			}
		}()
		length := args[1].Get("byteLength").Int()
		if length < 0 || length > engine.MaxManagedFileBytes {
			return fail(app, "upload: file exceeds 5 MiB limit")
		}
		data := make([]byte, length)
		js.CopyBytesToGo(data, args[1])
		return reply(app.UploadManaged(args[0].String(), data))
	}))

	js.Global().Set("download", js.FuncOf(func(this js.Value, args []js.Value) (result any) {
		if len(args) < 1 || args[0].Type() != js.TypeString {
			return map[string]any{"exists": false, "regular": false, "data": js.Null(), "error": "download: expected a path"}
		}
		defer func() {
			if r := recover(); r != nil {
				result = map[string]any{"exists": false, "regular": false, "data": js.Null(), "error": fmt.Sprintf("internal error: %v", r)}
			}
		}()
		file := app.Download(args[0].String())
		var data any = js.Null()
		if file.Data != nil {
			bytes := js.Global().Get("Uint8Array").New(len(file.Data))
			js.CopyBytesToJS(bytes, file.Data)
			data = bytes
		}
		return map[string]any{"exists": file.Exists, "regular": file.Regular, "data": data, "error": file.Error}
	}))

	js.Global().Set("snapshotReady", js.FuncOf(func(this js.Value, args []js.Value) any {
		ready, reason := app.SnapshotReady()
		return map[string]any{"ready": ready, "reason": reason}
	}))

	js.Global().Set("setStartupDefaults", js.FuncOf(func(this js.Value, args []js.Value) any {
		cwd, timezone := "", ""
		if len(args) > 0 && args[0].Type() == js.TypeString {
			cwd = args[0].String()
		}
		if len(args) > 1 && args[1].Type() == js.TypeString {
			timezone = args[1].String()
		}
		if err := app.SetStartupDefaults(cwd, timezone); err != nil {
			return map[string]any{"ok": false, "error": err.Error()}
		}
		return map[string]any{"ok": true, "error": ""}
	}))

	js.Global().Set("setAccountHome", js.FuncOf(func(this js.Value, args []js.Value) any {
		if len(args) < 1 || args[0].Type() != js.TypeString {
			return map[string]any{"ok": false, "error": "account name is required"}
		}
		if err := app.SetAccountHome(args[0].String()); err != nil {
			return map[string]any{"ok": false, "error": err.Error()}
		}
		return map[string]any{"ok": true, "error": ""}
	}))

	js.Global().Set("snapshot", js.FuncOf(func(this js.Value, args []js.Value) (result any) {
		defer func() {
			if recover() != nil {
				result = js.Null()
			}
		}()
		data, err := app.SnapshotManaged(true)
		if err != nil {
			return js.Null()
		}
		out := js.Global().Get("Uint8Array").New(len(data))
		js.CopyBytesToJS(out, data)
		return out
	}))

	js.Global().Set("loadSession", js.FuncOf(func(this js.Value, args []js.Value) (result any) {
		if len(args) < 1 {
			return false
		}
		defer func() {
			if recover() != nil {
				result = false
			}
		}()
		length := args[0].Get("byteLength").Float()
		if length > engine.MaxSnapshotBytes {
			return false
		}
		data := make([]byte, int(length))
		js.CopyBytesToGo(data, args[0])
		return app.RestoreManaged(data, true) == nil
	}))

	js.Global().Set("snapshotPrivate", js.FuncOf(func(this js.Value, args []js.Value) (result any) {
		defer func() {
			if recover() != nil {
				result = js.Null()
			}
		}()
		data, err := app.SnapshotManaged(false)
		if err != nil {
			return js.Null()
		}
		out := js.Global().Get("Uint8Array").New(len(data))
		js.CopyBytesToJS(out, data)
		return out
	}))

	js.Global().Set("loadSessionPrivate", js.FuncOf(func(this js.Value, args []js.Value) (result any) {
		if len(args) < 1 {
			return false
		}
		defer func() {
			if recover() != nil {
				result = false
			}
		}()
		length := args[0].Get("byteLength").Float()
		if length > engine.MaxSnapshotBytes {
			return false
		}
		data := make([]byte, int(length))
		js.CopyBytesToGo(data, args[0])
		return app.RestoreManaged(data, false) == nil
	}))

	// Explicit shutdown is asynchronous so the browser event loop stays free
	// while background commands and WebAssembly programs finish cancelling.
	js.Global().Set("shutdown", js.FuncOf(func(this js.Value, args []js.Value) any {
		executor := js.FuncOf(func(this js.Value, args []js.Value) any {
			resolve := args[0]
			go func() {
				resolve.Invoke(shutdown())
			}()
			return nil
		})
		defer executor.Release()
		return js.Global().Get("Promise").New(executor)
	}))
	js.Global().Set("__engineReady", js.ValueOf(true))
	select {}
}
