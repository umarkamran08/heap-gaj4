/**
 * One entry per recorded page of https://docs.copilotkit.ai/react-native/google-adk-js.
 * Clips: ADKJS-rn-<NN>-<videoName>.
 *
 * Owner 2026-12-18: only the quickstart is built and recorded. It gives no ADK JS agent (the runtime
 * registers only a BuiltInAgent), so every guide page is blocked and stays untested: those pages are in
 * assignment.json with `notTested: true` and have no entry here, so nothing films them.
 *
 * Demo: `route` is the device mirror's query (`/?page=<id>`); the take opens the app on the emulator by
 * deep link copilotqa://page/<id> (the AndroidManifest HARNESS intent filter; the app itself is the
 * doc's App.tsx) and drives it through adb (actions/android.actions.ts). The prompt and the send button
 * label come from tools/probe-prompts.json at take time; `prompt` here is only the fallback.
 */
import { definePages } from '../core/types';

/** Registered but not recorded, with the reason printed on every run. */
export const SKIP_RECORDING: Record<string, string> = {};

export const PAGES = definePages([
  {
    id: 'quickstart', look: 'b', shape: 'doc', // doc-only (owner 2026-12-21): the page has no ADK JS agent to run
    name: "Quickstart (React Native)",
    videoName: 'Quickstart',
    docPath: '',
    route: '?page=quickstart',
    ideFile: 'MyCopilotApp/server.ts',
    startLine: 1,
    endLine: 26,
    extraTabs: [
      { filePath: 'MyCopilotApp/App.tsx', startLine: 1, endLine: 17 },
      { filePath: 'MyCopilotApp/src/ChatScreen.tsx', startLine: 1, endLine: 82 },
      { filePath: 'MyCopilotApp/index.js', startLine: 1, endLine: 8 },
    ],
    // Look B always records on the v2 finding flow (AUTORECORDER §2c).
    findingFlow: 'v2',
    // Overridden per take by tools/probe-prompts.json when it has this page.
    prompt: "Say hello in one short sentence",
  },
]);
