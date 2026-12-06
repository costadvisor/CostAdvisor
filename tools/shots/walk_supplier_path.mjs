// Click-through check of the owner's path (restore round, 25 Nov 2026):
// an overpaid product line → Options → Alternative producers → Add as supplier
// → the new supplier's page → Record a quote (supplier preselected).
// Runs on a write-safe builder team and a member persona; prints each step.
//
//   node tools/shots/walk_supplier_path.mjs <base> <writer email> <cost model id> <member email> <member cost model id> <outdir>
import { chromium } from 'playwright-core';
import fs from 'fs';
import os from 'os';
import path from 'path';

const [base, writer, cmId, member, memberCm, outDir] = process.argv.slice(2);
const chromeDir = path.join(os.homedir(), '.cache/ms-playwright');
const chromeRoot = fs.readdirSync(chromeDir).filter((d) => d.startsWith('chromium-')).sort().pop();
const browser = await chromium.launch({ executablePath: path.join(chromeDir, chromeRoot, 'chrome-linux64/chrome'), args: ['--no-sandbox'] });
fs.mkdirSync(outDir, { recursive: true });
const log = (...a) => console.log(...a);

async function signIn(email, next) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${base}/auth/dev-login?email=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2500);
  return { ctx, page };
}

let ok = true;
const step = async (name, fn) => {
  try { const r = await fn(); log(`PASS ${name}${r ? ` — ${r}` : ''}`); }
  catch (e) { ok = false; log(`FAIL ${name} — ${e.message.split('\n')[0]}`); }
};

// 1. Writer: product page → Options → Alternative producers.
const { ctx, page } = await signIn(writer, `/portfolio/${cmId}`);
await step('product page has an Options row', async () => {
  const opts = page.getByRole('navigation', { name: 'Options' });
  await opts.waitFor({ timeout: 10000 });
  return (await opts.innerText()).replace(/\s+/g, ' ');
});
await step('Alternative producers opens the Producers tab', async () => {
  await page.getByRole('navigation', { name: 'Options' }).getByRole('link', { name: /Alternative producers/ }).click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2500);
  if (!/tab=makers/.test(page.url())) throw new Error(`landed on ${page.url()}`);
  return new URL(page.url()).pathname + new URL(page.url()).search;
});
await page.screenshot({ path: path.join(outDir, 'w1_producers.png'), fullPage: false });
let added = null;
await step('Add as supplier creates the supplier and opens its page', async () => {
  const btn = page.getByRole('button', { name: /^Add .+ as supplier$/ }).first();
  await btn.waitFor({ timeout: 10000 });
  const row = btn.locator('xpath=ancestor::tr[1]');
  added = (await row.locator('td').first().innerText()).split('\n')[0].trim();
  await btn.click();
  await page.waitForURL(/\/suppliers\/\d+/, { timeout: 15000 });
  await page.waitForTimeout(2500);
  return `${added} → ${new URL(page.url()).pathname}`;
});
await page.screenshot({ path: path.join(outDir, 'w2_new_supplier.png'), fullPage: false });
const supplierUrl = page.url();
await step('Record a quote opens Quotes & price lists with the supplier chosen', async () => {
  await page.getByRole('link', { name: /Record a quote/ }).first().click();
  await page.waitForURL(/supplier-documents/, { timeout: 15000 });
  await page.waitForTimeout(2500);
  const body = await page.locator('body').innerText();
  if (!body.includes(added)) throw new Error(`supplier ${added} not shown on ${page.url()}`);
  return new URL(page.url()).pathname + new URL(page.url()).search;
});
await page.screenshot({ path: path.join(outDir, 'w3_record_quote.png'), fullPage: false });

// 2. Writer: the product page's Category strategy link.
await step('Category strategy opens Opportunities', async () => {
  await page.goto(`${base}/portfolio/${cmId}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2500);
  const link = page.getByRole('navigation', { name: 'Options' }).getByRole('link', { name: /Category strategy|Start category strategy/ }).first();
  await link.click();
  await page.waitForURL(/\/strategy\//, { timeout: 15000 });
  return new URL(page.url()).pathname + new URL(page.url()).search;
});
await ctx.close();

// 3. Member: Options shows, Add as supplier does not.
const m = await signIn(member, `/portfolio/${memberCm}`);
await step('member sees Options but no Add as supplier', async () => {
  await m.page.getByRole('navigation', { name: 'Options' }).getByRole('link', { name: /Alternative producers/ }).click();
  await m.page.waitForLoadState('networkidle');
  await m.page.waitForTimeout(3000);
  const n = await m.page.getByRole('button', { name: /^Add .+ as supplier$/ }).count();
  if (n) throw new Error(`${n} Add as supplier buttons shown to a member`);
  return 'no button';
});
await m.ctx.close();

fs.writeFileSync(path.join(outDir, 'walk_result.json'), JSON.stringify({ ok, added, supplierUrl }, null, 2));
await browser.close();
process.exit(ok ? 0 : 1);
