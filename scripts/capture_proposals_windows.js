const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE_URL = process.env.ADMIN_URL || 'http://127.0.0.1:8111';
const OUT_DIR = process.env.OUT_DIR || path.join(process.cwd(), 'gatekeep_proposals_out');

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
    args: ['--window-size=1440,900'],
  });

  const consoleErrors = [];
  const pageErrors = [];

  const targets = [
    { id: 'a', query: '?proposal=a&clean=1', file: 'proposal-a-light.png' },
    { id: 'b', query: '?proposal=b&clean=1', file: 'proposal-b-dark.png' },
    { id: 'c', query: '?proposal=c&clean=1', file: 'proposal-c-instrument.png' },
  ];

  const desktopContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await desktopContext.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`[desktop:${m.text()}]`);
  });
  page.on('pageerror', (e) => pageErrors.push(`[desktop:${e.message}]`));

  const metrics = {};

  for (const t of targets) {
    const url = `${BASE_URL}/${t.query}`;
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForSelector('text=/GateKeep/i', { timeout: 15000 });
    await page.waitForTimeout(1200);

    const overflow1440 = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
    }));

    await page.screenshot({
      path: path.join(OUT_DIR, t.file),
      fullPage: false,
    });

    metrics[t.id] = { desktop1440: overflow1440 };
  }
  await desktopContext.close();

  // Also test narrow viewports (768x1024 and 390x844) for all 3 proposals
  for (const vp of [
    { key: 'tablet768', width: 768, height: 1024 },
    { key: 'mobile390', width: 390, height: 844 },
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: 1,
    });
    const p = await ctx.newPage();
    p.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(`[${vp.key}:${m.text()}]`);
    });
    p.on('pageerror', (e) => pageErrors.push(`[${vp.key}:${e.message}]`));

    for (const t of targets) {
      await p.goto(`${BASE_URL}/${t.query}`, { waitUntil: 'networkidle', timeout: 30000 });
      await p.waitForSelector('text=/GateKeep/i', { timeout: 15000 });
      await p.waitForTimeout(600);
      const ov = await p.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
      }));
      metrics[t.id][vp.key] = ov;
    }
    await ctx.close();
  }

  await browser.close();
  const report = {
    baseUrl: BASE_URL,
    captured: targets.map((t) => t.file),
    metrics,
    consoleErrors,
    pageErrors,
    allClean: consoleErrors.length === 0 && pageErrors.length === 0,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.allClean) {
    process.exit(2);
  }
})();
