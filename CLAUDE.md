# Relaunch
Electron + React + TypeScript desktop app (Windows, macOS, Linux). User gives a website URL and picks a model; Claude reviews
the site, writes a mock-up plan, builds a better static site, publishes a temporary preview, and prepares DNS for go-live.
- Contracts: `src/shared/types.ts`, `src/shared/ipc.ts`, `src/main/contracts.ts`. Change them deliberately.
- Only `src/main/index.ts`, `src/main/app/*`, `src/main/capture/browser.ts` import `electron`.
- Renderer: contextIsolation on, sandbox on, nodeIntegration off. Secrets never reach the renderer.
- Captured website text and model output are untrusted: escape when templating, confine every path to the project folder.
- User-facing errors say what happened and what to do, in plain words.
