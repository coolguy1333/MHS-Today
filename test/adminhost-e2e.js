'use strict';
// Part of test/e2e.js: the admin panel on its own address (ADMIN_HOST) in a real browser. It is a page
// of its own there: its own small header (no student pages, no phone tab bar, no announcements), links
// to the site's pages go to the site, and signing out stays on the admin address.
// (The site is 127.0.0.1:<port>, the admin address localhost:<port>.)
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { freePort } = require('./helpers');

const DOMAIN = 'school.test';

async function adminHostE2e({ browser, mock, step, shots }) {
  const port = await freePort();
  const site = `http://127.0.0.1:${port}`;
  const admin = `http://localhost:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-adminhost-'));
  const config = loadConfig({ SCHOOL_CALENDARS: 'off', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: site, ADMIN_HOST: `localhost:${port}`, ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN });
  mock.configure(config);
  const app = createApp(config, { log: () => {} });
  await app.listen();
  const problems = [];
  const contexts = [];
  try {
    for (const [name, viewport] of [['wide', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
      const context = await browser.newContext({ viewport });
      contexts.push(context);
      const page = await context.newPage();
      page.on('pageerror', (e) => problems.push(`[admin host ${name}] pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403)/.test(m.text())) problems.push(`[admin host ${name}] console.error: ${m.text()}`); });
      page.on('dialog', (d) => d.accept());
      mock.identity = { sub: `owner-${name}`, email: `owner@${DOMAIN}`, given_name: 'Olive', family_name: 'Owner', name: 'Olive Owner', email_verified: true, hd: DOMAIN };
      // the account is made on the site (the admin address makes no new accounts), then signs in there too
      for (const base of [site, admin]) {
        await page.goto(`${base}/login.html`); await page.click('#google-btn');
        await page.waitForURL((u) => !/login\.html|\/auth\//.test(u.pathname), { timeout: 10000 });
        await page.waitForLoadState('networkidle');
        if (/terms\.html/.test(page.url())) {
          if (await page.locator('#role-pick').isVisible()) await page.click('#role-pick .choice:has(input[value="student"])');
          await page.check('#agree-box'); await page.click('#agree-btn');
          await page.waitForURL((u) => !/terms\.html/.test(u.pathname), { timeout: 10000 });
        }
      }
      // the site keeps nothing of the admin panel: no Admin link in its menus or on the profile page
      await page.goto(`${site}/account.html`); await page.waitForLoadState('networkidle');
      assert.equal(await page.locator('a:visible:has-text("Admin")').count(), 0, `${name}: no Admin link on the site`);
      assert.ok(await page.locator('#admin-card').isHidden());
      assert.doesNotMatch(await page.content(), /localhost/, `${name}: the site doesn't name the admin address`);
      await page.goto(`${admin}/admin.html`);
      await page.waitForSelector('#admin-body:not([hidden])');
      await page.waitForSelector('.nav .brand:has-text("MHS Today Admin")');
      // only the admin panel's own header: no student pages, tab bar or announcements
      assert.equal(await page.locator('.nav-wide, body > .tabbar, body > .more-sheet, .banners').count(), 0, `${name}: no student nav`);
      assert.equal(await page.evaluate(() => document.body.classList.contains('has-tabbar')), false);
      assert.equal(await page.locator('.nav a:has-text("Main site")').getAttribute('href'), `${site}/`);
      assert.ok(await page.locator('.nav button:has-text("Sign out")').isVisible(), `${name}: Sign out shows`);
      // every link on the page is on the admin address only if that address serves it
      const hrefs = await page.locator('a[href]').evaluateAll((as) => as.map((a) => a.href));
      for (const href of hrefs) {
        const u = new URL(href);
        if (u.origin !== admin || u.hash && u.pathname === '/admin.html') continue;
        const status = (await page.request.get(href, { maxRedirects: 0 })).status();
        assert.ok(status < 400, `${name}: ${href} answers ${status} on the admin address`);
      }
      if (shots) await page.screenshot({ path: path.join(shots, `adminhost-${name}.png`), fullPage: true });
      await page.locator('.nav button:has-text("Sign out")').click();
      await page.waitForURL((u) => u.origin === admin && /login\.html/.test(u.pathname), { timeout: 10000 });
    }
    step('admin address: its own header on wide screens and phones, site links go to the site, sign-out stays there');
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return problems;
}

module.exports = { adminHostE2e };
