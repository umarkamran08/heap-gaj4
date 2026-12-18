/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  ADAPT THIS FILE — 1 of 3
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Who this project is: which CopilotKit integration it tests, where its docs
 * live, and how its two services are reached and started.
 *
 * Everything else derives from this. Doc and demo URLs are built from
 * `docBaseUrl` and `frontendUrl`, so a page never repeats them and no page can
 * point at a different framework's docs by accident.
 *
 * `npm run doctor` rejects any field still set to REPLACE_ME, so a half-done
 * adaptation cannot pass as finished.
 */

/** Sentinel for values an adaptation must supply. Doctor fails while any remain. */
export const REPLACE_ME = 'REPLACE_ME' as const;

export interface ProjectConfig {
  /**
   * Doc slug, exactly as it appears in the URL:
   * `https://docs.copilotkit.ai/<framework>/...`
   * e.g. 'ms-agent-python', 'ms-agent-dotnet', 'agno', 'langgraph'.
   */
  framework: string;

  /** Human name for logs and the README, e.g. 'Microsoft Agent Framework (Python)'. */
  frameworkLabel: string;

  /**
   * Filename prefix for exported videos. Files are named
   * `<videoPrefix>-<NN>-<videoName>.webm`, the index coming from page order.
   * e.g. 'MSPY-react', 'MSNET-react', 'AGNO-angular'.
   */
  videoPrefix: string;

  /** Doc root this repo tracks. Every page's docPath is appended to it. */
  docBaseUrl: string;

  /** Where the app runs. Every page's route is appended to it. */
  frontendUrl: string;

  /** Where the agent runs. Used only for the pre-flight health check. */
  backendUrl: string;

  /** Health path on the backend. The check falls back to `/docs` then `/`. */
  backendHealthPath: string;

  /** Printed verbatim when the pre-flight check fails, so the fix is copy-pasteable. */
  frontendStartCmd: string;
  backendStartCmd: string;

  /**
   * Appended to each page's route to reach the chrome-free demo.
   * Set to '' if this project's demos live directly on the route.
   */
  demoSuffix: string;

  /**
   * Project-wide overrides of the recorder's fixed waits. Optional; the
   * defaults in `core/timeouts.ts` suit a warm Next.js dev server. Raise
   * `demoNavMs` for a stack whose first request compiles the route.
   */
  timeouts?: Partial<import('../core/types').RecorderTimeouts>;

  /**
   * Frontend path the browser calls to reach the agent, relative to
   * `frontendUrl` — e.g. '/api/copilotkit'.
   *
   * Hit once before the first prompt of every recording. A dev server compiles
   * API routes lazily and only on first request, so without this the *page* is
   * ready while the endpoint behind it is not: the first POST then spends its
   * time compiling instead of answering, and the recorder reports that the agent
   * never replied. Measured here at 59s of compile inside a 74s request.
   *
   * The request is expected to fail (a GET against a POST-only route answers
   * 405); compiling it is the whole point. Set to '' to skip.
   */
  runtimeWarmPath: string;

  /** Look B: the demo opens as the Android emulator's window over VS Code, not in the browser (core/overlays/emulator-window.ts). */
  demoWindow?: 'android-emulator';
}

export const PROJECT: ProjectConfig = {
  framework: 'react-native/google-adk-js',
  frameworkLabel: 'Google ADK JS + React Native',
  videoPrefix: 'ADKJS-rn',

  docBaseUrl: 'https://docs.copilotkit.ai/react-native/google-adk-js',

  // HARNESS: the demo "frontend" is the device mirror (actions/android-mirror.ts), started by
  // `npm run record` itself. The app runs on the emulator (ANDROID_SERIAL, default emulator-5554).
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:8382',
  // The doc's Copilot Runtime (server.ts on :8381); the quickstart has no agent server of its own.
  backendUrl: process.env.BACKEND_URL || 'http://localhost:8381',
  backendHealthPath: '/api/copilotkit/info',

  frontendStartCmd: 'npm run record starts the device mirror on :8382 itself; emulator + app: bash start-all.sh',
  backendStartCmd: 'bash start-all.sh   (Metro 8380, runtime 8381, NO_EMU=1 for servers only)',

  demoSuffix: '',

  // The runtimes are separate servers the app calls from the device; nothing to warm in the browser.
  runtimeWarmPath: '',

  demoWindow: 'android-emulator',

  // HARNESS: docs.copilotkit.ai answers in 20-40 s from this network (2026-11-18); 25 s cut the doc segment.
  timeouts: { docNavMs: 90_000 },
};

/** Absolute doc URL for a page's `docPath`. */
export function docUrlFor(docPath: string): string {
  const base = PROJECT.docBaseUrl.replace(/\/$/, '');
  return docPath ? `${base}/${docPath.replace(/^\//, '')}` : base; // quickstart = the section root
}

/** Absolute demo URL for a page's `route`. */
export function demoUrlFor(route: string): string {
  return `${PROJECT.frontendUrl.replace(/\/$/, '')}/${route.replace(/^\//, '')}${PROJECT.demoSuffix}`;
}
