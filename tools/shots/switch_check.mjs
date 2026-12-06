/* Check that persona switching in one browser lands on the right team (journeys review). */
import { chromium } from 'playwright-core';
import fs from 'fs';
import os from 'os';
import path from 'path';
const chromeDir = path.join(os.homedir(), '.cache/ms-playwright');
const chromeRoot = fs.readdirSync(chromeDir).filter((d) => d.startsWith('chromium-')).sort().pop();
const executablePath = path.join(chromeDir, chromeRoot, 'chrome-linux64/chrome');

const out = process.argv[2];
const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const app = 'http://127.0.0.1:5173';
async function as(email, next, wait = 4000) {
  await page.goto(`${app}/auth/dev-login?email=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}`);
  await page.waitForTimeout(wait);
  const team = await page.evaluate(() => localStorage.getItem('ca_active_team'));
  const h1 = await page.evaluate(() => (document.querySelector('h1')?.textContent || '').trim());
  const pill = await page.evaluate(() => (document.querySelector('.jn-journey-btn')?.textContent || '').trim());
  return { email, url: page.url(), team, h1, journey: pill };
}
const r = [];
r.push(await as('maria.demo@aquaverde.example', '/home'));
r.push(await as('noor.copy@aquaverde.example', '/home', 6000));
r.push(await as('fresh7@review.example', '/welcome'));
await page.getByText('Start here', { exact: false }).first().click();
await page.waitForTimeout(2500);
r.push({ step: 'fresh7 after picking line 1', h1: await page.evaluate(() => (document.querySelector('h1')?.textContent || '').trim()), url: page.url() });
await page.screenshot({ path: out });
console.log(JSON.stringify(r, null, 1));
await browser.close();
