const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ADMIN_URL = process.env.ADMIN_URL || 'http://100.125.43.109:8111';
const OUT_DIR = process.env.OUT_DIR || path.join(process.cwd(), 'gatekeep_e2e_out');

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
    args: ['--window-size=1520,960'],
  });
  const context = await browser.newContext({
    viewport: { width: 1520, height: 960 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  const report = {
    adminUrl: ADMIN_URL,
    tabsVerified: [],
    playgroundResults: [],
    consoleErrors,
    pageErrors,
  };

  await page.goto(ADMIN_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('text=GateKeep', { timeout: 15000 });
  await page.waitForTimeout(800);

  await page.getByRole('button', { name: /Interactive Playground/i }).click();
  await page.waitForSelector('text=1. SSE Streaming Chat', { timeout: 10000 });

  const scenarios = [
    { index: 0, name: 'sse_stream', expectedText: 'HTTP 200' },
    { index: 1, name: 'dlp_redact', expectedText: '[REDACTED:' },
    { index: 2, name: 'runaway_loop', expectedText: 'HTTP 429' },
    { index: 3, name: 'rbac_forbidden', expectedText: 'HTTP 403' },
    { index: 4, name: 'quota_exceeded', expectedText: 'HTTP 429' },
  ];

  for (const sc of scenarios) {
    const runButtons = page.getByRole('button', { name: /Run Scenario/i });
    await runButtons.nth(sc.index).click();
    await page.waitForFunction(
      (scName) => {
        const bodyText = document.body.innerText;
        return bodyText.includes(`Scenario: ${scName}`) && !bodyText.includes('Executing...');
      },
      sc.name,
      { timeout: 20000 }
    );
    const bodyText = await page.locator('body').innerText();
    if (!bodyText.includes(sc.expectedText)) {
      throw new Error(`Scenario ${sc.name} missing expected "${sc.expectedText}"`);
    }
    report.playgroundResults.push({
      scenario: sc.name,
      verifiedExpected: sc.expectedText,
      ok: true,
    });
  }

  await page.getByRole('button', { name: /Run Scenario/i }).nth(1).click();
  await page.waitForFunction(
    () => document.body.innerText.includes('Scenario: dlp_redact') && !document.body.innerText.includes('Executing...'),
    null,
    { timeout: 15000 }
  );
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT_DIR, '05-playground.png'), fullPage: false });
  report.tabsVerified.push('Interactive Playground');

  await page.getByRole('button', { name: /Overview/i }).first().click();
  await page.waitForTimeout(1200);
  const canvasCount = await page.locator('canvas').count();
  await page.screenshot({ path: path.join(OUT_DIR, '01-overview.png'), fullPage: false });
  report.tabsVerified.push(`Overview (canvases=${canvasCount})`);

  await page.getByRole('button', { name: /Tenants & Quotas/i }).click();
  await page.waitForSelector('text=engineering', { timeout: 10000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT_DIR, '02-tenants-quotas.png'), fullPage: false });
  report.tabsVerified.push('Tenants & Quotas');

  await page.getByRole('button', { name: /Policies & Guardrails/i }).click();
  await page.waitForSelector('text=OPENAI_KEY', { timeout: 10000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT_DIR, '03-policies-guardrails.png'), fullPage: false });
  report.tabsVerified.push('Policies & Guardrails');

  await page.getByRole('button', { name: /Live Audit & DLP Inspector/i }).click();
  await page.waitForTimeout(800);
  const dlpRow = page.locator('tr', { hasText: /DLP/i }).first();
  if ((await dlpRow.count()) > 0) {
    await dlpRow.click();
    await page.waitForTimeout(500);
  }
  await page.screenshot({ path: path.join(OUT_DIR, '04-live-audit-dlp.png'), fullPage: false });
  report.tabsVerified.push('Live Audit & DLP Inspector');

  await browser.close();

  report.allClean = consoleErrors.length === 0 && pageErrors.length === 0;
  console.log(JSON.stringify(report, null, 2));
  if (!report.allClean) {
    process.exit(2);
  }
})();
