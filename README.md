# Google ADK JS + React Native: docs QA harness

Docs: https://docs.copilotkit.ai/react-native/google-adk-js · Android emulator (iOS is not testable on Windows).

Only the quickstart is built (owner 2026-12-18). It registers only CopilotKit's `BuiltInAgent`, with no ADK JS agent,
so the quickstart is reported as blocked and every guide page is `notTested` in `assignment.json` (never filmed).

- `MyCopilotApp/`: the quickstart, verbatim (`npx @react-native-community/cli@latest init` + the page's steps).
  HARNESS: runtime port 8381 in `App.tsx`, a deep-link intent filter in `AndroidManifest.xml`, Gradle x86_64 only,
  and the Babel plugin `@babel/plugin-transform-export-namespace-from` (RN 0.89.1 bundle error, FINDINGS.md #2).
- `bash start-all.sh`: Metro :8380, the doc's `server.ts` on :8381 (`OPENAI_API_KEY` from `runtime.env`, gitignored),
  emulator + app. `NO_EMU=1` for servers only. APK: `bash tools/build-apk.sh` (short-path copy in `C:\rnadk`).
- Probe: `npx tsx tools/probe-android.mts quickstart`. Recorder: `autorecorder/` (`npm run record -- quickstart`).
- Findings: `FINDINGS.md`; statuses: `assignment.json`.
