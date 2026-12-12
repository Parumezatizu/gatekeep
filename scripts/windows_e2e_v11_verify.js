const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ADMIN_URL = process.env.ADMIN_URL || 'http://127.0.0.1:8111';
const OUT_DIR = process.env.OUT_DIR || path.join(process.cwd(), 'gatekeep_e2e_v11_out');

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
    args: ['--window-size=1440,900'],
  });

  const consoleErrors = [];
  const pageErrors = [];

  const attachListeners = (page, tag) => {
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(`[${tag}] ${m.text()}`);
    });
    page.on('pageerror', (e) => pageErrors.push(`[${tag}] ${e.message}`));
  };

  const checkLayoutHealth = async (page) => {
    return await page.evaluate(() => {
      const docEl = document.documentElement;
      const scrollWidth = docEl.scrollWidth;
      const innerWidth = window.innerWidth;
      const hasHorizontalOverflow = scrollWidth > innerWidth;

      // Check top-level visible buttons in topbar/nav for off-screen clipping
      const offscreenControls = [];
      document.querySelectorAll('header button, aside button').forEach((btn) => {
        const r = btn.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        // nav-list on mobile is horizontally scrollable intentionally; check header buttons strictly
        if (btn.closest('header') && (r.right > innerWidth + 1 || r.left < -1)) {
          offscreenControls.push({
            text: (btn.innerText || btn.getAttribute('aria-label') || '').trim().slice(0, 30),
            left: Math.round(r.left),
            right: Math.round(r.right),
          });
        }
      });

      return {
        scrollWidth,
        innerWidth,
        hasHorizontalOverflow,
        offscreenControls,
        themeAttr: docEl.getAttribute('data-theme'),
      };
    });
  };

  const report = {
    adminUrl: ADMIN_URL,
    desktop1440: { tabs: {}, playgroundScenarios: [], themeSwitch: {}, langSwitch: {} },
    tablet768: { tabs: {}, langJa: {} },
    mobile390: { tabs: {}, langJa: {} },
    drawerOpenedByRowClick: false,
    consoleErrors,
    pageErrors,
  };

  // =========================================================================
  // 1. Desktop 1440x900 Full Functional + Screenshot Suite
  // =========================================================================
  const ctx1440 = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await ctx1440.newPage();
  attachListeners(page, '1440');

  await page.goto(ADMIN_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('text=GateKeep', { timeout: 15000 });
  // Ensure clean Light + EN start
  await page.evaluate(() => {
    window.localStorage.setItem('gatekeep-theme', 'light');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(700);

  // Fire all 5 Playground scenarios first so rich fresh telemetry populates Overview & Audit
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
    report.desktop1440.playgroundScenarios.push({
      scenario: sc.name,
      verifiedExpected: sc.expectedText,
      ok: true,
    });
  }

  // Re-run dlp_redact so Playground Before/After diff inspector displays clean redaction diff for 05-playground.png
  await page.getByRole('button', { name: /Run Scenario/i }).nth(1).click();
  await page.waitForFunction(
    () =>
      document.body.innerText.includes('Scenario: dlp_redact') &&
      !document.body.innerText.includes('Executing...'),
    null,
    { timeout: 15000 }
  );
  await page.waitForTimeout(500);
  report.desktop1440.tabs.playground = await checkLayoutHealth(page);
  await page.screenshot({ path: path.join(OUT_DIR, '05-playground.png'), fullPage: false });

  // Reset sandbox-tight quota if tripped during scenario 5? No, leave real telemetry or check Tenants!
  // Tab 1: Overview
  await page.getByRole('button', { name: /^Overview/i }).first().click();
  await page.waitForTimeout(1000);
  const canvasCount = await page.locator('canvas').count();
  report.desktop1440.tabs.overview = {
    ...(await checkLayoutHealth(page)),
    canvasCount,
  };
  await page.screenshot({ path: path.join(OUT_DIR, '01-overview.png'), fullPage: false });

  // Verify Light <-> Dark toggle on Overview
  await page.getByRole('button', { name: /^Dark$/i }).click();
  await page.waitForTimeout(300);
  const darkCheck = await page.evaluate(() => ({
    theme: document.documentElement.getAttribute('data-theme'),
    canvasBg: getComputedStyle(document.body).backgroundColor,
  }));
  await page.screenshot({ path: path.join(OUT_DIR, 'dark-overview-check.png'), fullPage: false });
  await page.getByRole('button', { name: /^Light$/i }).click();
  await page.waitForTimeout(200);
  const lightCheck = await page.evaluate(() => ({
    theme: document.documentElement.getAttribute('data-theme'),
    canvasBg: getComputedStyle(document.body).backgroundColor,
  }));
  report.desktop1440.themeSwitch = {
    dark: darkCheck,
    light: lightCheck,
    switchedCleanly:
      darkCheck.theme === 'dark' &&
      lightCheck.theme === 'light' &&
      darkCheck.canvasBg !== lightCheck.canvasBg,
  };

  // Verify EN <-> JA toggle
  await page.getByRole('button', { name: /^JA$/ }).click();
  await page.waitForTimeout(250);
  const jaHeading = await page.locator('h1').innerText();
  const jaHealth1440 = await checkLayoutHealth(page);
  await page.getByRole('button', { name: /^EN$/ }).click();
  await page.waitForTimeout(200);
  const enHeading = await page.locator('h1').innerText();
  report.desktop1440.langSwitch = {
    jaHeading,
    enHeading,
    jaOverflow: jaHealth1440.hasHorizontalOverflow,
    switchedCleanly: jaHeading !== enHeading && !jaHealth1440.hasHorizontalOverflow,
  };

  // Tab 2: Tenants & Quotas
  await page.getByRole('button', { name: /Tenants & Quotas/i }).click();
  await page.waitForSelector('text=engineering', { timeout: 10000 });
  await page.waitForTimeout(500);
  report.desktop1440.tabs.tenants = await checkLayoutHealth(page);
  await page.screenshot({ path: path.join(OUT_DIR, '02-tenants-quotas.png'), fullPage: false });

  // Tab 3: Policies & Guardrails
  await page.getByRole('button', { name: /Policies & Guardrails/i }).click();
  await page.waitForSelector('text=OPENAI_KEY', { timeout: 10000 });
  await page.waitForTimeout(500);
  report.desktop1440.tabs.policies = await checkLayoutHealth(page);
  await page.screenshot({ path: path.join(OUT_DIR, '03-policies-guardrails.png'), fullPage: false });

  // Also test Declarative YAML subtab
  await page.getByRole('tab', { name: /Declarative YAML/i }).click();
  await page.waitForTimeout(300);
  report.desktop1440.tabs.policiesYaml = await checkLayoutHealth(page);
  await page.getByRole('tab', { name: /Guardrail Rules/i }).click();

  // Tab 4: Live Audit & DLP Inspector
  await page.getByRole('button', { name: /Live Audit & DLP Inspector/i }).click();
  await page.waitForTimeout(600);
  report.desktop1440.tabs.auditTable = await checkLayoutHealth(page);

  const dlpRow = page.locator('tr', { hasText: /DLP/i }).first();
  if ((await dlpRow.count()) > 0) {
    await dlpRow.click();
    await page.waitForTimeout(450);
  }
  const dialogCount = await page.locator('[role="dialog"]').count();
  report.drawerOpenedByRowClick = dialogCount > 0;
  report.desktop1440.tabs.auditDrawer = await checkLayoutHealth(page);
  await page.screenshot({ path: path.join(OUT_DIR, '04-live-audit-dlp.png'), fullPage: false });
  if (dialogCount > 0) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  }
  await ctx1440.close();

  // =========================================================================
  // 2. Narrow Responsive Viewports: 768x1024 (Tablet) & 390x844 (Mobile)
  // =========================================================================
  for (const vp of [
    { key: 'tablet768', width: 768, height: 1024 },
    { key: 'mobile390', width: 390, height: 844 },
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: 1,
    });
    const p = await ctx.newPage();
    attachListeners(p, vp.key);

    await p.goto(ADMIN_URL, { waitUntil: 'networkidle', timeout: 30000 });
    await p.waitForSelector('text=GateKeep', { timeout: 15000 });
    await p.waitForTimeout(500);

    const tabMatchers = [
      { key: 'overview', rx: /^Overview/i },
      { key: 'tenants', rx: /Tenants & Quotas/i },
      { key: 'policies', rx: /Policies & Guardrails/i },
      { key: 'audit', rx: /Live Audit & DLP Inspector/i },
      { key: 'playground', rx: /Interactive Playground/i },
    ];

    for (const tm of tabMatchers) {
      await p.getByRole('button', { name: tm.rx }).first().click();
      await p.waitForTimeout(400);
      report[vp.key].tabs[tm.key] = await checkLayoutHealth(p);
    }

    // Also testAudit Inspector Drawer & JA mode on 390px / 768px!
    await p.getByRole('button', { name: /Live Audit & DLP Inspector/i }).first().click();
    await p.waitForTimeout(350);
    const r = p.locator('tr', { hasText: /DLP/i }).first();
    if ((await r.count()) > 0) {
      await r.click();
      await p.waitForTimeout(350);
      report[vp.key].tabs.auditDrawer = await checkLayoutHealth(p);
      await p.keyboard.press('Escape');
      await p.waitForTimeout(150);
    }

    await p.getByRole('button', { name: /^JA$/ }).click();
    await p.waitForTimeout(250);
    await p.getByRole('button', { name: /^概要/ }).first().click();
    await p.waitForTimeout(350);
    report[vp.key].langJa.overview = await checkLayoutHealth(p);
    if (vp.key === 'mobile390') {
      await p.screenshot({ path: path.join(OUT_DIR, 'mobile-390-overview-ja.png'), fullPage: false });
    }
    await ctx.close();
  }

  await browser.close();

  const anyOverflow = [
    ...Object.values(report.desktop1440.tabs),
    ...Object.values(report.tablet768.tabs),
    ...Object.values(report.tablet768.langJa),
    ...Object.values(report.mobile390.tabs),
    ...Object.values(report.mobile390.langJa),
  ].some((x) => x.hasHorizontalOverflow || (x.offscreenControls && x.offscreenControls.length > 0));

  report.anyOverflow = anyOverflow;
  report.allClean =
    !anyOverflow &&
    report.drawerOpenedByRowClick &&
    report.desktop1440.themeSwitch.switchedCleanly &&
    report.desktop1440.langSwitch.switchedCleanly &&
    consoleErrors.length === 0 &&
    pageErrors.length === 0;

  console.log(JSON.stringify(report, null, 2));
  if (!report.allClean) {
    process.exit(2);
  }
})();
