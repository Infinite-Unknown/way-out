// Launches a local Chromium for checks and recordings. Never touches the system keychain.
import { chromium } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function findChromium() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (existsSync(cache)) {
    const dirs = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
    for (const d of dirs) {
      const p = join(cache, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
      if (existsSync(p)) return p;
    }
  }
  return undefined; // fall back to playwright's own lookup
}

export function launch({ headless = true, scale = 0 } = {}) {
  return chromium.launch({
    headless,
    executablePath: findChromium(),
    args: ['--use-mock-keychain', '--password-store=basic', '--disable-features=Translate,MediaRouter', ...(scale ? [`--force-device-scale-factor=${scale}`] : [])],
  });
}
