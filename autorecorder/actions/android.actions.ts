/**
 * Demo segment on the Android emulator. The recorder's browser shows the device mirror
 * (android-mirror.ts); everything the "person" does goes to the device through adb:
 * open the page by deep link, tap the composer, type the prompt at a human pace, tap send,
 * wait for the screen to settle. The cursor glides to the matching spot on the mirrored
 * screen before each tap, so the clip reads like someone clicking in the emulator window.
 *
 * Same verdicts as tools/probe-android.mts: red box, app died, no reply -> ctx.fail.
 * The device's logcat for the take is appended to <repo>/ci-logs/android-logcat.log, so the
 * failure terminal (core/failure-terminal.ts reads <repo>/logs) can show it.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from 'playwright';
import { type ActionContext, type PageActionHandler, type PageRecordConfig } from '../core/types';
import { humanClick, humanGlide, sleep } from '../core/overlays/cursor';
import { checkpoint, logAction, mark } from '../core/timeline';
import { voiceGate, voiceHoldMs } from '../core/voice';
import { beforeNotepad, isFlowV2, V2_TIMING } from '../core/finding-flow';
import { registerDocEvidence } from '../core/doc-evidence';
import { loadFindings } from '../core/findings';
import { closeNotepad, openNotepad, typeInNotepad } from '../core/overlays/notepad';
import { humanizeNote } from '../core/overlays/note-style';
import { typedPrompt } from '../core/prompt-style';
import {
  appAlive, byLabel, center, dump, inputText, isRedbox, logcat, openDeepLink, sh, tapXY, texts, withDeviceLock,
  type UiNode,
} from './adb';

/**
 * Finding clips (❌/⚠️, level 1): doc highlight before the IDE, Notepad after the demo. Level 2
 * (KNOWN_ISSUE, already reported): clip ends after the demo. The notes and evidence live on each
 * page's `finding` record in assignment.json (core/findings.ts).
 */
export const { FINDING_NOTES, FINDING_EVIDENCE, KNOWN_ISSUE } = loadFindings();
registerDocEvidence(FINDING_EVIDENCE, { skip: KNOWN_ISSUE });

/** Pages whose composer is the doc's own ChatScreen with a "Send" button; the rest use CopilotChat's "↑". */
const SEND_LABEL: Record<string, string> = {
  quickstart: 'Send',
};

/** Steps after the reply settles: tap a node by its text, wait N seconds, or wait until a text shows up. */
type ThenStep = { tap?: string; wait?: number; waitfor?: string; timeout?: number; /** device px: x1,y1,x2,y2 */ swipe?: [number, number, number, number];
  /** HARNESS: press Back only while the soft keyboard is up (it covered the swipe area) */ hideKeyboard?: boolean;
  /** HARNESS: swipe the sheet up (up to N times) until a text field shows; CI's emulator is slower and smaller than the local one */ revealInput?: number; /** see runStep */ voiceLeft?: number; /** see runStep */ result?: boolean;
  /** HARNESS: tap `open`, pick `pick` in the system picker, wait up to `settle` s for the chip; no chip -> reopen the page and pick again (`retries`) */
  attach?: { open: string; pick: string; retries?: number; settle?: number } };
type PromptCfg = { prompt?: string; tap?: string; settle?: number; timeout?: number; noInput?: boolean; then?: ThenStep[];
  /** steps before typing (e.g. open a modal) */ before?: ThenStep[]; /** which text field is the chat composer */ input?: 'first' | 'last';
  /** HARNESS: hide the soft keyboard before tapping Send (the doc's composer sits under the keyboard; a person closes it first) */ hideKeyboardBeforeSend?: boolean };

/**
 * HARNESS (recorder): screen texts that can count as the agent's reply. Run 47351624680 (2026-12-04): the
 * `reply` checkpoint passed on "Type a message..." alone. The baseline is taken while the prompt sits in the
 * composer, so once Send clears it uiautomator reports the empty EditText's placeholder as its text, which
 * looked new. A text field's own text (placeholder, hint or what was typed) is never a reply, and neither are
 * the dev build's overlays (LogBox warning toast and its count badge, the Fast Refresh banner).
 */
const DEV_OVERLAY = /^(!|\d{1,3}|!, Open debugger to view warnings\.?|Open debugger to view warnings\.?|Dismiss|Fast Refresh disconnected.*)$/i;
export function replyTexts(nodes: UiNode[]): string[] {
  return texts(nodes.filter((n) => !n.cls.endsWith('EditText'))).filter((t) => !DEV_OVERLAY.test(t.trim()));
}

/** HARNESS (recorder): an attachment chip in the composer row: "Uploading...", a file name, or an image just above the text field. */
function attachmentShown(nodes: UiNode[], pick: string): boolean {
  const input = nodes.find((n) => n.cls.endsWith('EditText'));
  if (!input) return false;
  const top = input.bounds[1], band = Math.max(80, Math.round(deviceSize(nodes).h * 0.15));
  return nodes.some((n) => {
    const above = n.bounds[3] <= top + 4 && n.bounds[3] >= top - band && n.bounds[2] > n.bounds[0];
    if (!above) return false;
    const t = (n.text || n.desc).trim();
    return /image/i.test(n.cls) || t === 'Uploading...' || (!!t && t.toLowerCase() === pick.toLowerCase());
  });
}
/** Compact dump of the lower part of the screen (class, bounds, text), for the take's log. */
function bottomNodes(nodes: UiNode[]): string[] {
  const h = deviceSize(nodes).h;
  return nodes.filter((n) => n.bounds[1] >= h * 0.6 && n.bounds[2] > n.bounds[0])
    .map((n) => `${n.cls.split('.').pop()}[${n.bounds.join(',')}]${n.text || n.desc ? ` "${(n.text || n.desc).slice(0, 40)}"` : ''}`).slice(0, 30);
}

/**
 * HARNESS (recorder): where to tap a button so the dev LogBox toast's container doesn't take the tap. Run 47359588563
 * (2026-12-04, Multimodal): the debug app lost Metro while the system picker was open ("Cannot connect to Metro"), so a
 * yellow LogBox warning toast came back with the app. Its container (RN 0.88 `LogBoxNotificationContainer`, a
 * `SafeAreaView` styled `pointerEvents: 'box-none'`) is a native `ReactSafeAreaView` on Android, a plain ViewGroup that
 * isn't a `ReactPointerEventsView`, so `TouchTargetHelper` treats it as `auto` and it becomes the JS touch target over
 * its whole box (y 519-620 on CI's 320x640 screen). The doc's Send `Pressable` sat inside that box: every tap was
 * swallowed (the EditText still focused, it gets native touch dispatch). The toast is left on screen as it is; the tap
 * goes to a strip of the button the container doesn't cover. Returns null when nothing overlaps (tap the center).
 */
const LOGBOX_TOAST = /^(!, )?Open debugger to view (warnings|errors)\.?$/i;
export function tapPointClearOfLogBox(nodes: UiNode[], btn: UiNode): { at: [number, number]; box: UiNode['bounds'] } | null {
  const toast = nodes.find((n) => LOGBOX_TOAST.test((n.desc || n.text).trim()));
  if (!toast) return null;
  const w = deviceSize(nodes).w;
  const [tx1, ty1, tx2, ty2] = toast.bounds;
  // The container: the largest box around the toast that is not a full-width app view.
  const boxes = nodes.map((n) => n.bounds).filter(([x1, y1, x2, y2]) =>
    x1 <= tx1 && y1 <= ty1 && x2 >= tx2 && y2 >= ty2 && !(x1 <= 0 && x2 >= w));
  const box = boxes.sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]))[0] ?? toast.bounds;
  const [bx1, by1, bx2, by2] = btn.bounds;
  const [cx, cy] = center(btn);
  const inside = (x: number, y: number) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
  if (!inside(cx, cy)) return null;
  const mid = (a: number, b: number) => Math.round((a + b) / 2);
  // Strips of the button outside the box, 1 px in from both edges: below, right, above, left.
  const strips: [number, number][] = [];
  if (by2 - 1 > box[3] + 1) strips.push([cx, mid(box[3] + 1, by2 - 1)]);
  if (bx2 - 1 > box[2] + 1) strips.push([mid(box[2] + 1, bx2 - 1), cy]);
  if (by1 + 1 < box[1] - 1) strips.push([cx, mid(by1 + 1, box[1] - 1)]);
  if (bx1 + 1 < box[0] - 1) strips.push([mid(bx1 + 1, box[0] - 1), cy]);
  return strips.length ? { at: strips[0], box } : null;
}

/**
 * HARNESS (recorder): the dev build's "Fast Refresh disconnected. Reload app to reconnect. [Dismiss ×]" banner. Run
 * 47365886912 (2026-12-04, Multimodal): Metro dropped while the system picker was open and the banner came back over
 * the top of the chat, half-hiding the agent's reply. It is the debug build's own Metro notice (RN DevLoadingView),
 * not the page's code, so its own Dismiss button is tapped. The LogBox warning toast is left alone. The banner is a
 * PopupWindow: when uiautomator's dump doesn't include it, its window frame comes from `dumpsys window` and the tap
 * goes to the Dismiss button's spot on its right side. Returns true when a tap was made.
 */
const FAST_REFRESH = /^Fast Refresh disconnected/i;
function fastRefreshPopup(): [number, number, number, number] | null {
  let out = '';
  try { out = sh('dumpsys window windows'); } catch { return null; }
  const blocks = out.split(/\n(?=\s*Window #\d+)/);
  for (const b of blocks) {
    if (!/PopupWindow/.test(b.split('\n')[0] ?? '') || !/com\.mycopilotapp/.test(b)) continue;
    if (/mHasSurface=false|isOnScreen=false|mViewVisibility=0x8/.test(b)) continue;
    const m = b.match(/\bframe=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/i);
    if (m) return [+m[1], +m[2], +m[3], +m[4]];
  }
  return null;
}
export function fastRefreshDismissNode(nodes: UiNode[]): UiNode | undefined {
  const banner = nodes.find((n) => FAST_REFRESH.test((n.text || n.desc).trim()));
  if (!banner) return undefined;
  const [, by1, , by2] = banner.bounds;
  // The Dismiss button sits beside the message on the same row (or a parent of the message spans both).
  return nodes.find((n) => /^Dismiss\b/i.test((n.text || n.desc).trim()) && n.bounds[2] > n.bounds[0]
    && n.bounds[3] >= by1 - 30 && n.bounds[1] <= by2 + 30);
}
async function dismissFastRefreshBanner(page: Page, when: string): Promise<boolean> {
  const nodes = dump().nodes;
  const { w, h } = deviceSize(nodes);
  const btn = fastRefreshDismissNode(nodes);
  if (btn) {
    await tapNode(page, btn, 'Dismiss (Fast Refresh banner)', w, h);
    logAction('check', `Fast Refresh banner ${when}`, 'dismissed', { button: btn.bounds });
    await sleep(1200);
    return true;
  }
  if (nodes.some((n) => FAST_REFRESH.test((n.text || n.desc).trim()))) {
    logAction('check', `Fast Refresh banner ${when}`, 'error', { error: 'banner text without a Dismiss node' });
    return false;
  }
  const f = fastRefreshPopup();
  // Only a banner-shaped popup at the top of the screen (the picker and other popups are left alone).
  if (!f || f[1] > h * 0.25 || f[3] - f[1] <= 0 || f[3] - f[1] > h * 0.2 || f[2] - f[0] < w * 0.8) return false;
  const at: [number, number] = [Math.round(f[0] + (f[2] - f[0]) * 0.835), Math.round((f[1] + f[3]) / 2)];
  await tapNode(page, { cls: '', text: 'Dismiss', desc: '', bounds: f } as UiNode, 'Dismiss (Fast Refresh banner)', w, h, at);
  logAction('check', `Fast Refresh banner ${when}`, 'dismissed', { popup: f, at });
  await sleep(1200);
  return true;
}
/**
 * HARNESS (recorder): after the banner is gone, make sure the agent's reply is on screen in full: when a new text
 * node is cut off at the top edge or runs below the composer, the chat is scrolled (up to twice) to show it.
 */
async function revealReply(baseline: string[], prompt: string | undefined): Promise<void> {
  for (let k = 0; k < 2; k++) {
    const nodes = dump().nodes;
    const { w, h } = deviceSize(nodes);
    const input = nodes.find((n) => n.cls.endsWith('EditText'));
    const bottom = input ? input.bounds[1] : h;
    const fresh = nodes.filter((n) => !n.cls.endsWith('EditText') && n.bounds[2] > n.bounds[0]
      && !!n.text && !DEV_OVERLAY.test(n.text.trim()) && !baseline.includes(n.text) && n.text !== prompt);
    const above = fresh.find((n) => n.bounds[1] <= 0); // uiautomator clips bounds to the screen: top 0 = cut off above
    const below = !above && fresh.find((n) => n.bounds[3] > bottom + 2);
    if (!above && !below) { if (k) logAction('check', 'reply on screen after scroll', 'ok'); return; }
    const x = Math.round(w / 2);
    const [y1, y2] = above ? [Math.round(h * 0.3), Math.round(h * 0.6)] : [Math.round(h * 0.6), Math.round(h * 0.3)];
    sh(`input swipe ${x} ${y1} ${x} ${y2} 600`);
    logAction('swipe', `reveal reply (${above ? 'clipped at the top' : 'below the composer'})`, 'ok', { node: ((above || below) as UiNode).bounds });
    await sleep(1500);
  }
}

/** First node whose text/desc equals the label, else the first one containing it (case-insensitive). */
function findText(nodes: UiNode[], label: string): UiNode | undefined {
  const l = label.trim().toLowerCase();
  return byLabel(nodes, label) ?? nodes.find((n) => (n.text || n.desc).toLowerCase().includes(l) && n.bounds[2] > n.bounds[0]);
}
async function waitForText(label: string, timeoutS: number): Promise<UiNode | undefined> {
  const end = Date.now() + timeoutS * 1000;
  for (;;) {
    const n = findText(dump().nodes, label);
    if (n || Date.now() > end) return n;
    await sleep(1500);
  }
}
/** One before/then step: wait for a text, tap a node by its text (glide-click on the mirror), or wait. */
async function runStep(page: Page, step: ThenStep, ctx: ActionContext, pageId = ''): Promise<void> {
  // Hold until at most this much of the `result` line and its `+` lines is left, so the tap lands under its own line.
  let tapped = false;
  if (step.voiceLeft) await sleep(Math.max(0, voiceHoldMs('result') - step.voiceLeft));
  if (step.attach) await attachFile(page, step.attach, ctx, pageId);
  if (step.waitfor) {
    const n = await waitForText(step.waitfor, step.timeout ?? 60);
    logAction('waitfor', step.waitfor, n ? 'ok' : 'timeout');
    if (!n) ctx.warn(`"${step.waitfor}" never showed up on screen`);
  }
  if (step.tap) {
    const n = await waitForText(step.tap, step.timeout ?? 10);
    if (n) {
      // HARNESS (recorder): run 49157463566 (2026-12-14, Multimodal): Attach at (29,614) sat inside the LogBox toast's
      // container [10,519,310,620], the tap was swallowed and the picker never opened (as heap-asp4 run 48270669438);
      // tap the strip of the button the container doesn't cover, as for Send.
      const nodes = dump().nodes, d = deviceSize(nodes), clear = tapPointClearOfLogBox(nodes, n);
      if (clear) logAction('check', `LogBox toast container over "${step.tap}"`, 'tap outside it', { box: clear.box, button: n.bounds, at: clear.at });
      await tapNode(page, n, step.tap, d.w, d.h, clear?.at); tapped = true;
    }
    else ctx.warn(`No "${step.tap}" on screen to tap`);
    await sleep(1500);
  }
  // The script's next `result#n` line (e.g. "nothing happens") starts only after this tap, never before it.
  if (step.result && tapped) { await voiceGate('result'); mark('result', step.tap ?? ''); }
  if (step.hideKeyboard && /mInputShown=true/.test(sh('dumpsys input_method'))) { sh('input keyevent 4'); logAction('key', 'back (hide keyboard)'); await sleep(1000); }
  if (step.swipe) { const [a, b, c, d] = toDevicePx(step.swipe); sh(`input swipe ${a} ${b} ${c} ${d} 600`); logAction('swipe', `${a},${b},${c},${d}`); await sleep(1500); }
  if (step.revealInput) {
    // HARNESS: the sheet opens half-way and its composer can sit below the fold; swipe up until a text field shows.
    for (let i = 0; i < step.revealInput && !dump().nodes.some((n) => n.cls.endsWith('EditText')); i++) {
      const [a, b, c, d] = toDevicePx([0.5, 0.8, 0.5, 0.15]);
      sh(`input swipe ${a} ${b} ${c} ${d} 600`); logAction('swipe', `reveal input ${i + 1}`); await sleep(2500);
    }
  }
  if (step.wait) await sleep(step.wait * 1000);
}
/**
 * HARNESS (recorder): the Attach -> system picker -> chip round trip, ported from heap-asp4 (its run 47351624680,
 * 2026-12-04: the photo was picked but no chip showed, and the debug app came back from the picker without Metro).
 * The chip is checked before going on; without one the page is reopened (fresh app, Metro reconnects) and the pick
 * is done once more. When the photo never shows in the picker, Back closes the picker so the take doesn't sit on it.
 * The lower screen is logged after every pick so the next run shows what was there.
 */
async function attachFile(page: Page, a: NonNullable<ThenStep['attach']>, ctx: ActionContext, pageId: string): Promise<void> {
  const tries = 1 + (a.retries ?? 1);
  for (let i = 0; i < tries; i++) {
    if (i) {
      logAction('check', 'no attachment chip after the pick', `reopen page, pick again (${i}/${tries - 1})`);
      if (pageId) { sh('input keyevent 3'); await sleep(1000); openDeepLink(pageId); }
      if (!(await waitForText(a.open, 90))) { ctx.warn(`No "${a.open}" after reopening the page`); return; }
      await sleep(3000);
    }
    await runStep(page, { tap: a.open }, ctx);
    if (!(await waitForText(a.pick, 20))) {
      logAction('screen', `picker ${i + 1}: no "${a.pick}"`, 'error', { texts: texts(dump().nodes).slice(0, 20) });
      ctx.warn(`"${a.pick}" never showed in the picker`);
      // close the picker; when it never opened (the page's own Attach still on screen), Back would leave the app
      if (!findText(dump().nodes, a.open)) { sh('input keyevent 4'); await sleep(1500); }
      continue;
    }
    await runStep(page, { tap: a.pick }, ctx);
    const until = Date.now() + (a.settle ?? 20) * 1000;
    let nodes = dump().nodes, ok = attachmentShown(nodes, a.pick);
    while (!ok && Date.now() < until) { await sleep(2000); nodes = dump().nodes; ok = attachmentShown(nodes, a.pick); }
    logAction('screen', `after pick ${i + 1}`, ok ? 'ok' : 'error', { attachment: ok, nodes: bottomNodes(nodes) });
    // HARNESS (recorder): back from the picker, the dev build's Fast Refresh banner may sit over the chat; tap its own Dismiss.
    if (ok) { await dismissFastRefreshBanner(page, 'after the pick'); return; }
  }
  ctx.warn(`No attachment chip after ${tries} pick(s) (harness trouble, see the "after pick" screen log)`);
}
/** Swipe coords: values <= 1 are fractions of the device screen (CI's emulator is 320x640, the local one 1080x2400). */
function toDevicePx(v: [number, number, number, number]): [number, number, number, number] {
  if (v.some((x) => x > 1)) return v;
  const { w, h } = deviceSize(dump().nodes);
  return [Math.round(v[0] * w), Math.round(v[1] * h), Math.round(v[2] * w), Math.round(v[3] * h)];
}
/** tools/probe-prompts.json (main session keeps it), read per take so edits apply without a restart. */
function promptFor(root: string, config: PageRecordConfig): PromptCfg {
  const file = join(root, 'tools', 'probe-prompts.json');
  let all: Record<string, PromptCfg> = {};
  try { if (existsSync(file)) all = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  const p = all[config.id] ?? {};
  return { ...p, prompt: p.prompt ? typedPrompt(p.prompt, config) : config.prompt, tap: p.tap ?? SEND_LABEL[config.id] ?? '↑' };
}

/** Device pixel -> viewport point on the mirrored screen (<img id="screen">, object-fit: contain). */
async function toViewport(page: Page, x: number, y: number, devW: number, devH: number): Promise<{ x: number; y: number } | null> {
  return page.evaluate(([dx, dy, dw, dh]) => {
    const img = document.getElementById('screen') as HTMLImageElement | null;
    if (!img) return null;
    const r = img.getBoundingClientRect();
    const s = Math.min(r.width / dw, r.height / dh);
    const ox = r.left + (r.width - dw * s) / 2, oy = r.top + (r.height - dh * s) / 2;
    return { x: ox + dx * s, y: oy + dy * s };
  }, [x, y, devW, devH]).catch(() => null);
}

/** Glide to a node on the mirrored screen, click (visual only), tap it on the device. */
async function tapNode(page: Page, node: UiNode, what: string, devW: number, devH: number, at?: [number, number]): Promise<void> {
  const [x, y] = at ?? center(node);
  mark('click', what);
  const pt = await toViewport(page, x, y, devW, devH);
  if (pt) { await humanGlide(page, pt.x, pt.y, 22); await humanClick(page); }
  tapXY(x, y);
  logAction('tap', what, 'ok', { x, y });
}

/** Human-paced typing through adb: 1-3 characters per `input text`, small pauses, a longer one now and then. */
async function typeHuman(prompt: string): Promise<void> {
  let i = 0;
  while (i < prompt.length) {
    const n = 1 + Math.floor(Math.random() * 3);
    const chunk = prompt.slice(i, i + n);
    i += n;
    inputText(chunk);
    await sleep(60 + Math.random() * 120 + (chunk.includes(' ') && Math.random() < 0.15 ? 350 : 0));
  }
}

/**
 * Prompt entry on React Native (owner, 2026-11-20): pasted in one go (a single adb `input text`),
 * no per-character typing effect. Set ANDROID_TYPE=human to get the old typeHuman pacing back.
 */
async function pastePrompt(prompt: string): Promise<void> {
  if (process.env.ANDROID_TYPE === 'human') return typeHuman(prompt);
  await sleep(300 + Math.random() * 300);
  inputText(prompt);
  await sleep(400);
}

/** Device size as the screenshots see it (uiautomator bounds use the same pixels). */
function deviceSize(nodes: UiNode[]): { w: number; h: number } {
  const root = nodes[0]?.bounds;
  return root && root[2] > 0 ? { w: root[2], h: root[3] } : { w: 1080, h: 2400 };
}

let prepared: string | null = null;
const LOADING = /^(Downloading|Loading from|Bundling)|cannot connect to metro|unable to load script/i;

/**
 * Called by the recorder when a take starts, while the doc and IDE are on screen: cold-starts the app on
 * this page and waits until the debug build has loaded its JS bundle, so the demo opens on the loaded page
 * instead of the "Downloading x%" banner. The take's own action skips the deep link when this ran.
 */
export async function prepareDemo(config: Pick<PageRecordConfig, 'id'>, root: string): Promise<void> {
  prepared = null;
  await withDeviceLock(root, async () => {
    sh('input keyevent 3'); await sleep(1000);
    openDeepLink(config.id);
    logAction('deeplink', `copilotqa://page/${config.id} (before the demo)`);
    const until = Date.now() + 150_000;
    let seen = 0;
    while (Date.now() < until) {
      await sleep(2000);
      const t = texts(dump().nodes);
      if (t.some((x) => LOADING.test(x))) { seen = 0; continue; }
      if (t.length >= 2 && ++seen >= 2) break; // two quiet dumps in a row with the page on screen
    }
    prepared = config.id;
  });
}

/**
 * The standard Android take: deep link, prompt, send, settle. Returns the final screen texts.
 * The device lock is held for the whole demo, so a probe on the same emulator waits.
 */
export async function runAndroidChat(page: Page, config: PageRecordConfig, root: string, ctx: ActionContext): Promise<string[]> {
  return withDeviceLock(root, async () => {
    const cfg = promptFor(root, config);
    const timeoutMs = (cfg.timeout ?? 120) * 1000;
    const settleMs = (cfg.settle ?? 12) * 1000;
    const t0 = Date.now();

    // HARNESS (recorder): go to the home screen first so the previous page's stale screen isn't on camera while the deep link loads.
    if (prepared === config.id) {
      logAction('deeplink', 'page already open (loaded before the demo)');
    } else {
      sh('input keyevent 3'); await sleep(1500);
      openDeepLink(config.id);
      logAction('deeplink', `copilotqa://page/${config.id}`);
      await sleep(6000);
    }
    prepared = null;

    // Optional steps before the prompt (tools/probe-prompts.json `before`), e.g. open a bottom sheet.
    for (const step of cfg.before ?? []) await runStep(page, step, ctx, config.id);
    if (cfg.before?.length) logAction('screen', 'after before-steps', 'ok', { texts: texts(dump().nodes).slice(0, 20) });

    let screen = dump();
    // HARNESS (recorder): CI's dev build sometimes can't reach Metro on the first load ("Cannot connect to Metro",
    // "Fast Refresh disconnected" over a blank screen). Wait and reopen the deep link, up to 3 times.
    for (let r = 0; r < 3 && texts(screen.nodes).some((t) => /cannot connect to metro|disconnected from metro|fast refresh disconnected/i.test(t)); r++) {
      logAction('check', 'metro not connected, reopening deep link', `retry ${r + 1}`);
      await sleep(5000);
      openDeepLink(config.id);
      await sleep(8000);
      screen = dump();
    }
    // The dev build loads its JS bundle from Metro first: wait (up to 60 s) for the page's composer to appear.
    if (cfg.prompt && !cfg.noInput) {
      const until = Date.now() + 60_000;
      while (!screen.nodes.some((n) => n.cls.endsWith('EditText')) && Date.now() < until) {
        await sleep(2000);
        screen = dump();
      }
    }
    // HARNESS (recorder): the Metro banner can also show up only after the composer did (bundle load timed out).
    // Settle a few seconds, then reopen the deep link and wait for the composer again, up to 2 times.
    if (cfg.prompt && !cfg.noInput) {
      for (let r = 0; r < 2; r++) {
        await sleep(4000);
        screen = dump();
        if (!texts(screen.nodes).some((t) => /cannot connect to metro|disconnected from metro|fast refresh disconnected/i.test(t))) break;
        logAction('check', 'metro disconnected after load, reopening deep link', `retry ${r + 1}`);
        sh('am force-stop com.mycopilotapp');
        await sleep(3000);
        openDeepLink(config.id);
        const until2 = Date.now() + 90_000;
        await sleep(8000);
        screen = dump();
        while (!screen.nodes.some((n) => n.cls.endsWith('EditText')) && Date.now() < until2) { await sleep(2000); screen = dump(); }
      }
    }
    const { w, h } = deviceSize(screen.nodes);
    let sentAt = 0;
    let afterSend: string[] = [];
    let sentMarkAt = 0; // when the `sent` mark fired (VOICE §4)

    if (cfg.prompt && !cfg.noInput) {
      const inputs = screen.nodes.filter((n) => n.cls.endsWith('EditText'));
      const input = cfg.input === 'last' ? inputs[inputs.length - 1] : inputs[0];
      if (!input) {
        ctx.fail('No text input on the app screen');
      } else {
        await tapNode(page, input, 'composer', w, h);
        await sleep(600);
        await voiceGate('action');
        mark('action', `type: ${cfg.prompt}`);
        await pastePrompt(cfg.prompt);
        await sleep(700);
        if (cfg.hideKeyboardBeforeSend && /mInputShown=true/.test(sh('dumpsys input_method'))) {
          sh('input keyevent 4'); logAction('key', 'back (hide keyboard before send)'); await sleep(1200);
        }
        screen = dump();
        const label = cfg.tap!;
        const btn = byLabel(screen.nodes, label) ?? byLabel(screen.nodes, label === 'Send' ? '↑' : 'Send');
        // Baseline = screen before sending: a fast reply can land within the 2 s below. Composer and dev
        // overlay texts are left out (replyTexts), so the cleared composer's placeholder never reads as a reply.
        afterSend = replyTexts(screen.nodes);
        const clear = btn ? tapPointClearOfLogBox(screen.nodes, btn) : null;
        if (btn && clear) logAction('check', 'LogBox toast container over the send button', 'tap outside it', { box: clear.box, button: btn.bounds, at: clear.at });
        if (btn) await tapNode(page, btn, `send (${label})`, w, h, clear?.at);
        else { sh('input keyevent 66'); logAction('key', 'enter (no send button)'); }
        sentAt = Date.now();
        await voiceGate('sent'); mark('sent'); sentMarkAt = Date.now();
        await sleep(2000);
        // HARNESS: if the prompt still sits in the composer, the Send tap didn't land (the doc's composer is at the
        // very bottom edge, next to the gesture bar on CI's small emulator): tap once more on the button's upper part.
        if (btn && cfg.hideKeyboardBeforeSend) {
          const now = dump().nodes;
          const still = now.some((n) => n.cls.endsWith('EditText') && n.text === cfg.prompt);
          const b2 = byLabel(now, label);
          logAction('check', 'prompt left in composer after send', still ? 'yes' : 'no', { texts: texts(now).slice(0, 12) });
          for (let k = 0; k < 3 && still && b2; k++) {
            if (k) { await sleep(3000); if (!dump().nodes.some((n) => n.cls.endsWith('EditText') && n.text === cfg.prompt)) break; }
            const c2 = tapPointClearOfLogBox(now, b2); // HARNESS: stay off the LogBox container (see tapPointClearOfLogBox)
            const [x, y] = c2?.at ?? [Math.round((b2.bounds[0] + b2.bounds[2]) / 2), b2.bounds[1] + Math.max(2, Math.round((b2.bounds[3] - b2.bounds[1]) / 4))];
            mark('click', `send again (${label})`); tapXY(x, y); logAction('tap', `send again (${label})`, 'ok', { x, y });
            await sleep(2000);
          }
        }
      }
    } else if (cfg.tap && cfg.noInput) {
      const btn = byLabel(screen.nodes, cfg.tap);
      if (btn) { await tapNode(page, btn, cfg.tap, w, h); await voiceGate('sent'); mark('sent'); sentMarkAt = Date.now(); }
      else ctx.warn(`No "${cfg.tap}" button on screen`);
    }

    // HARNESS (recorder): poll the screen with short gaps (one uiautomator dump is ~1-2 s on CI) so a reply is seen
    // within ~2-3 s of showing up. Run 47374899806 (2026-12-04): the reply was on screen at ~121 s but the old 3 s
    // poll took the settle baseline after it landed, so `waiting` fired at 125 s over the visible reply and `result`
    // only after the 12 s settle (140 s). Now VOICE §4's `result` is marked as soon as a fresh reply (replyTexts: no
    // composer/placeholder, no dev overlay, not the prompt, not in the pre-send baseline) is first seen; `waiting`
    // only while no reply has been seen; the settle (streaming end), banner dismissal and reveal come after the mark.
    const freshReply = (nodes: UiNode[]): boolean =>
      !!sentAt && replyTexts(nodes).some((t) => !afterSend.includes(t) && t !== cfg.prompt);
    let nodesNow = dump().nodes;
    let last = JSON.stringify(texts(nodesNow)), stableSince = Date.now();
    let waitingMarked = false, resultMarked = false, replySeenAt = 0;
    const onReply = async (): Promise<void> => {
      if (replySeenAt) return;
      replySeenAt = Date.now();
      logAction('check', 'reply first seen on screen', 'ok', { afterSendMs: sentMarkAt ? replySeenAt - sentMarkAt : null });
      if (sentMarkAt) { await voiceGate('result'); mark('result'); resultMarked = true; }
    };
    if (freshReply(nodesNow)) await onReply();
    while (Date.now() - t0 < timeoutMs) {
      // VOICE §4: one `waiting` mark ~8 s after the send, only while no reply has been seen. The gate can wait for
      // the `sent` line; the screen is checked again after it so `waiting` never plays over a visible reply.
      // v2 (AUTORECORDER §2c): ~7 s instead of 8 s, so the line covers more of the wait.
      if (sentMarkAt && !replySeenAt && !waitingMarked && Date.now() - sentMarkAt >= (isFlowV2() ? V2_TIMING.waitingAfterMs : 8000)) {
        waitingMarked = true;
        await voiceGate('waiting');
        nodesNow = dump().nodes;
        if (freshReply(nodesNow)) await onReply();
        else mark('waiting');
      } else {
        await sleep(replySeenAt ? 1500 : 400);
        nodesNow = dump().nodes;
        if (freshReply(nodesNow)) await onReply();
      }
      const now = JSON.stringify(texts(nodesNow));
      if (now !== last) { last = now; stableSince = Date.now(); }
      // v2 (AUTORECORDER §2c): once a reply is on screen it only has to stay still ~3.5 s, and the poll stops
      // while ~9 s of the `result` lines are left at the latest: the banner check, reveal, final dump and logcat
      // below (~8-11 s on CI) then run under the voice. The final dump still catches a late crash.
      else if (isFlowV2() && replySeenAt) {
        if (Date.now() - stableSince >= V2_TIMING.rnSettleMs || voiceHoldMs('result') < 9000) break;
      }
      // Settle: visible text stops changing for settleMs (after a reply: until streaming ends), or the timeout.
      else if (Date.now() - stableSince >= settleMs) break;
    }
    // HARNESS (recorder): the Fast Refresh banner can come back while the reply streams; dismiss it and make sure
    // the reply is fully on screen (dismissFastRefreshBanner, revealReply).
    if (isFlowV2() && replySeenAt) console.log(`   ⏱️ v2: poll ended ${((Date.now() - replySeenAt) / 1000).toFixed(1)}s after the reply, result voice left ${(voiceHoldMs('result') / 1000).toFixed(1)}s`);
    if (sentAt) { await dismissFastRefreshBanner(page, 'after the reply'); await revealReply(afterSend, cfg.prompt); }
    // VOICE §4: no reply seen before the screen settled or the timeout ran out: the `result` line is judged here.
    if (sentMarkAt && !resultMarked) { await voiceGate('result'); mark('result'); }

    // Optional follow-up steps (tools/probe-prompts.json `then`), each tap a glide-click on the mirror.
    // HARNESS (recorder): skipped when nothing new came after the prompt, so a failed take doesn't sit on a
    // still screen for minutes waiting for a card that never comes.
    const repliedYet = !sentAt || replyTexts(dump().nodes).some((t) => !afterSend.includes(t) && t !== cfg.prompt);
    if (cfg.then?.length && !repliedYet) logAction('check', 'no reply after the prompt', 'skip then-steps');
    else for (const step of cfg.then ?? []) await runStep(page, step, ctx, config.id);

    if (sentAt && await dismissFastRefreshBanner(page, 'before the final check')) await revealReply(afterSend, cfg.prompt);
    const finalNodes = dump().nodes;
    const finalTexts = texts(finalNodes);
    const alive = appAlive();
    const red = finalTexts.filter(isRedbox);
    const log = (() => { try { return logcat(); } catch { return ''; } })();
    try {
      const logs = join(root, 'ci-logs');
      mkdirSync(logs, { recursive: true });
      appendFileSync(join(logs, 'android-logcat.log'), `\n===== ${new Date().toISOString()} ${config.id} =====\n${log}`);
    } catch {}

    void checkpoint('app-alive', 'app process still running', () => alive);
    void checkpoint('no-redbox', 'no red box on screen', () => red.length === 0);
    if (!alive) ctx.fail('The app process died during the take (see ci-logs/android-logcat.log)');
    if (red.length) { mark('error', red[0]); ctx.fail(`Red box on screen: ${red.slice(0, 3).join(' | ')}`); }
    if (sentAt) {
      const fresh = replyTexts(finalNodes).filter((t) => !afterSend.includes(t) && t !== cfg.prompt);
      void checkpoint('reply', 'new text on screen after the prompt', () => fresh.join(' | ').slice(0, 300) || null);
      // HARNESS (recorder): the prompt still in the composer means the Send tap never went through (no request
      // left the app), which is a different verdict from "the agent never replied"; check the take before filing it.
      const stuck = !!cfg.prompt && finalNodes.some((n) => n.cls.endsWith('EditText') && n.text === cfg.prompt);
      if (!fresh.length && !red.length) {
        ctx.fail(stuck
          ? 'The Send tap never went through (the prompt is still in the composer, no request was sent)'
          : 'The agent never replied (screen unchanged after sending the prompt)');
      }
    }
    // The demo stays up until the `result` line (and its `+` lines) ended, then the take goes on.
    if (isFlowV2()) console.log(`   ⏱️ v2: post-reply checks done, result voice left ${(voiceHoldMs('result') / 1000).toFixed(1)}s`);
    // v2: only the line's hold, no fixed minimum.
    await sleep(isFlowV2() ? voiceHoldMs('result') : Math.max(1500, voiceHoldMs('result')));
    return finalTexts;
  });
}

const TYPING = { charDelayMs: 34, jitter: 0.65, thinkChance: 0.05 };


/** The Notepad note, with timeline marks (the doc highlight runs in the doc step, via core/doc-evidence). */
async function writeFindingNote(page: Page, note: string | undefined, fileName: string): Promise<void> {
  if (!note) return;
  await beforeNotepad(page); // v2 only: a server's error terminal, after `result` and before the note
  await voiceGate('notepad');
  mark('notepad');
  await openNotepad(page, fileName);
  await typeInNotepad(page, humanizeNote(note), TYPING);
  await closeNotepad(page, 4000);
  mark('notepad-closed');
}

export const runAndroidStandard: PageActionHandler = async (page, config, root, ctx) => {
  try {
    await runAndroidChat(page, config, root, ctx);
  } finally {
    if (FINDING_NOTES[config.id] && !KNOWN_ISSUE.has(config.id)) {
      await writeFindingNote(page, FINDING_NOTES[config.id], `finding-${config.id}.txt`);
    }
  }
};
