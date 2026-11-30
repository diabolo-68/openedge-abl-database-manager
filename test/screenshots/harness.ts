/**
 * Shared helpers of the README screenshots: start the VS Code test build on a prepared workspace (fixture project +
 * fresh sports2020 copy), drive it with Playwright, capture PNG screenshots and animated GIFs.
 */
import type { ElectronApplication, FrameLocator, Locator, Page } from '@playwright/test';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { _electron as electron } from 'playwright';
import { PNG } from 'pngjs';
import { prepare } from '../e2e/prepare';
import { repoRoot } from '../support/oe';

export const WIDTH = 1440;
export const HEIGHT = 900;
/** Shared pictures repository (one folder per extension), next to this repository */
export const OUT_DIR = process.env.SCREENSHOT_DIR ?? path.resolve(repoRoot, '..', 'vscode-extension-pictures', 'openedge-abl-database-manager');

export interface Session {
  app: ElectronApplication;
  page: Page;
  workspace: string;
  close(): Promise<void>;
}

function resolveVSCode(): string {
  if (process.env.VSCODE_PATH) return process.env.VSCODE_PATH;
  const testDir = path.join(repoRoot, '.vscode-test');
  const dirs = fs.existsSync(testDir) ? fs.readdirSync(testDir).filter((d) => d.startsWith(`vscode-${process.platform}`)).sort().reverse() : [];
  for (const d of dirs) for (const exe of ['Code.exe', 'code']) if (fs.existsSync(path.join(testDir, d, exe))) return path.join(testDir, d, exe);
  throw new Error('Run the e2e tests once (downloads VS Code into .vscode-test) or set VSCODE_PATH');
}

export async function launch(settings: Record<string, unknown> = {}): Promise<Session> {
  const { workspace } = prepare('screens');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-screens-'));
  fs.mkdirSync(path.join(userDataDir, 'User'), { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir, 'User', 'settings.json'),
    JSON.stringify(
      {
        'workbench.colorTheme': 'Default Dark Modern',
        'window.titleBarStyle': 'custom',
        'window.menuStyle': 'custom',
        // native dialogs (Windows) cannot be seen or clicked by Playwright: the run would wait for a manual click
        'window.dialogStyle': 'custom',
        'window.restoreWindows': 'none',
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'workbench.layoutControl.enabled': false,
        'chat.disableAIFeatures': true,
        'chat.commandCenter.enabled': false,
        'editor.minimap.enabled': false,
        'editor.fontSize': 14,
        'extensions.ignoreRecommendations': true,
        'update.mode': 'none',
        'telemetry.telemetryLevel': 'off',
        'security.workspace.trust.enabled': false,
        'git.enabled': false,
        ...settings,
      },
      null,
      2,
    ),
  );
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const app = await electron.launch({
    executablePath: resolveVSCode(),
    args: [
      workspace,
      `--extensionDevelopmentPath=${repoRoot}`,
      '--disable-extensions',
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu',
      '--no-sandbox',
      // workspace trust stays off unless a test turns it on (Restricted Mode screenshots)
      ...(settings['security.workspace.trust.enabled'] === true ? [] : ['--disable-workspace-trust']),
      '--skip-release-notes',
      '--skip-welcome',
      '--locale=en',
    ],
    env: Object.fromEntries(
      Object.entries({ ...process.env, LANG: 'en_US.UTF-8' }).filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined),
    ),
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => document.querySelector('.part.statusbar') !== null, null, { timeout: 60_000 });
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.unmaximize();
      win.setContentSize(size.w, size.h);
      win.center();
    },
    { w: WIDTH, h: HEIGHT },
  );
  let last = '';
  for (let stable = 0, i = 0; stable < 4 && i < 40; i++) {
    await page.waitForTimeout(400);
    const size = await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`);
    stable = size === last ? stable + 1 : 0;
    last = size;
  }
  const session = {
    app,
    page,
    workspace,
    async close() {
      await app.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
  // e.g. "All installed extensions are temporarily disabled"
  await page.waitForTimeout(1500);
  await command(session, 'Notifications: Clear All Notifications');
  return session;
}

export type Rect = { x: number; y: number; width: number; height: number };

/** Window capture through Electron (no flicker, unlike page.screenshot) */
export async function capturePng(s: Session, rect?: Rect): Promise<Buffer> {
  const r = rect && { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  const base64 = await s.app.evaluate(async ({ BrowserWindow }, area) => {
    const win = BrowserWindow.getAllWindows()[0];
    const image = await win.webContents.capturePage(area);
    const width = area?.width ?? win.getContentSize()[0];
    const scaled = image.getSize().width > width ? image.resize({ width, quality: 'best' }) : image;
    return scaled.toPNG().toString('base64');
  }, r);
  return Buffer.from(base64, 'base64');
}

export async function shot(s: Session, name: string, target?: Locator | Rect): Promise<string> {
  await s.page.waitForTimeout(500);
  const rect = !target ? undefined : 'boundingBox' in target ? ((await target.boundingBox()) ?? undefined) : target;
  const file = path.join(OUT_DIR, `${name}.png`);
  fs.writeFileSync(file, await capturePng(s, rect));
  console.log(`  saved ${file}`);
  return file;
}

/** Records frames while `act` runs and writes an animated GIF */
export async function gif(s: Session, name: string, rect: Rect, act: (frame: () => Promise<void>) => Promise<void>, delayMs = 120): Promise<string> {
  const frames: { data: Uint8Array; width: number; height: number; delay: number }[] = [];
  const frame = async (hold = 1) => {
    const png = PNG.sync.read(await capturePng(s, rect));
    frames.push({ data: new Uint8Array(png.data), width: png.width, height: png.height, delay: delayMs * hold });
  };
  await act(async () => frame());
  await frame(12); // hold the last frame
  const enc = GIFEncoder();
  for (const f of frames) {
    const palette = quantize(f.data, 256);
    enc.writeFrame(applyPalette(f.data, palette), f.width, f.height, { palette, delay: f.delay });
  }
  enc.finish();
  const file = path.join(OUT_DIR, `${name}.gif`);
  fs.writeFileSync(file, enc.bytes());
  console.log(`  saved ${file} (${frames.length} frames)`);
  return file;
}

/** Bounding box of several locators, padded and clamped to the window */
export async function unionBox(s: Session, locators: Locator[], pad = 8): Promise<Rect> {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const l of locators) {
    const b = await l.boundingBox();
    if (!b) continue;
    x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.width); y2 = Math.max(y2, b.y + b.height);
  }
  x1 = Math.max(0, Math.floor(x1 - pad)); y1 = Math.max(0, Math.floor(y1 - pad));
  x2 = Math.min(WIDTH, Math.ceil(x2 + pad)); y2 = Math.min(HEIGHT, Math.ceil(y2 + pad));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** Runs a command through the command palette */
export async function command(s: Session, title: string): Promise<void> {
  await s.page.keyboard.press('F1');
  const input = s.page.locator('.quick-input-widget input');
  const opened = await input
    .waitFor({ state: 'visible', timeout: 3000 })
    .then(() => true)
    .catch(() => false);
  if (!opened) {
    // a focused webview keeps F1: take the focus back to the workbench and try again
    await s.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await s.page.keyboard.press('F1');
  }
  await input.waitFor({ state: 'visible' });
  await input.fill(`>${title}`);
  await s.page.waitForTimeout(400);
  await s.page.keyboard.press('Enter');
  await s.page.waitForTimeout(600);
}

/** The inner frame of the first webview whose content matches `selector` */
export async function webview(s: Session, selector: string, timeoutMs = 30_000): Promise<FrameLocator> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await s.page.locator('iframe.webview').count();
    for (let i = 0; i < count; i++) {
      const inner = s.page.frameLocator(`iframe.webview >> nth=${i}`).frameLocator('#active-frame');
      if ((await inner.locator(selector).count().catch(() => 0)) > 0) return inner;
    }
    await s.page.waitForTimeout(400);
  }
  throw new Error(`No webview contains ${selector}`);
}

/** Tree row of the ABL Database Manager view with the given label */
export function treeItem(s: Session, label: string): Locator {
  return s.page.locator(`.monaco-list-row[aria-label^="${label}"]`).first();
}

/** Expands a tree row (click on its twistie, so a table row does not open its data panel) */
export async function expand(s: Session, label: string): Promise<void> {
  const row = treeItem(s, label);
  await row.waitFor();
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.locator('.monaco-tl-twistie').click();
  await s.page.waitForTimeout(500);
}

/** Closes notification toasts (no Escape: it would cancel a focused record editor) */
export async function dismissNotifications(s: Session): Promise<void> {
  const clear = s.page.locator('.notifications-toasts .codicon-notifications-clear-all, .notification-toast .codicon-close');
  for (const b of await clear.all()) await b.click().catch(() => undefined);
}
