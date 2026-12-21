# FINDINGS: Google ADK JS, React Native

Open doc defects on the React Native section of the Google ADK JS docs (Android emulator; iOS not testable on Windows). Only the quickstart is tested (owner 2026-12-18): it gives no ADK JS setup, so the guide pages are blocked and not tested.

Stack: @copilotkit/react-native 1.93.1, @copilotkit/runtime 1.93.1 (npm latest, CI 2026-12-21), react-native 0.89.1 (fresh `@react-native-community/cli@latest init`), react 19.3.0, zod 3.25.76, react-native-get-random-values 2.1.0, tsx, typescript · Node 26.7.0, npm 11 · Windows 11 Pro, Android emulator API 36 x86_64 · docs https://docs.copilotkit.ai/react-native/google-adk-js, snapshot 2026-12-18

### [React Native (Quickstart)](https://docs.copilotkit.ai/react-native/google-adk-js)

**Dev blockers**

**#1 The ADK JS quickstart has no ADK JS agent.** The page sits under Google ADK JS, but its only runtime registers CopilotKit's built-in OpenAI agent; no tab (iOS / Android, npm / pnpm / yarn) installs `@google/adk`, defines an ADK JS agent or connects one to the runtime. The linked "Build with agents" and "Copilot Runtime" pages don't either. Already reported by the QA team (quickstart ❌, guide rows blocked).
- **Doc:** `default: new BuiltInAgent({ model: "openai:gpt-6-luna", ... })` in `server.ts`; "The runtime from the quickstart hosts a `BuiltInAgent`".
- **Result:** following the page gives a chat on the built-in OpenAI agent, not on ADK JS: `/api/copilotkit/info` lists only `default` (`className: BuiltInAgent`, `identity: built-in`), and the emulator's prompt runs on that agent's OpenAI model.

**Minor notes**
- #2 With today's `init` (React Native 0.89.1) the first bundle fails: `node_modules/zod/v4/classic/external.js: Export namespace should be first transformed by @babel/plugin-transform-export-namespace-from` (red screen, no chat). The page has no Babel step; adding that plugin to `babel.config.js` (already installed via `@babel/preset-env`) fixes it (HARNESS `ADDED:` line).
