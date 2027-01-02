import { test, expect, type Locator, type Page } from "@playwright/test";

type PhoneViewport = {
  width: number;
  height: number;
};

const PHONE_VIEWPORTS: PhoneViewport[] = [
  { width: 375, height: 812 },
  { width: 390, height: 844 },
];

const DASHBOARD_ROUTES = [
  "/dashboard",
  "/dashboard/printers",
  "/dashboard/prints",
  "/dashboard/filaments",
  "/dashboard/spools",
  "/dashboard/analytics",
  "/dashboard/settings",
] as const;

async function expectNoHorizontalOverflow(page: Page) {
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(1);
}

type SettleWatch = {
  __settledSeen?: boolean;
  __settledAnimation?: string;
  __settledRingOpacity?: string;
  __stopSettleObserver?: () => void;
};

// Records the transient settled state even when a dialog close animation
// hides the transition window from a normal locator poll.
async function watchSettled(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as SettleWatch;
    w.__stopSettleObserver?.();
    w.__settledSeen = false;
    w.__settledAnimation = undefined;
    w.__settledRingOpacity = undefined;
    const record = () => {
      const el = document.querySelector('[data-motion="settled"]');
      if (!el) return;
      w.__settledSeen = true;
      w.__settledAnimation = getComputedStyle(el).animationName;
      w.__settledRingOpacity = getComputedStyle(el, "::after").opacity;
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "data-motion"],
    });
    w.__stopSettleObserver = () => observer.disconnect();
    record();
  });
}

async function readSettled(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as SettleWatch;
    return {
      seen: w.__settledSeen === true,
      animation: w.__settledAnimation,
      ringOpacity: w.__settledRingOpacity,
    };
  });
}

type ConfirmationWatch = {
  __confirmSeen?: boolean;
  __confirmLabel?: string;
  __confirmAnimation?: string;
  __confirmIterationCount?: string;
  __confirmDuration?: string;
  __stopConfirmObserver?: () => void;
};

// Captures the transient confirmation badge even if it auto-clears quickly.
async function watchConfirmation(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as ConfirmationWatch;
    w.__stopConfirmObserver?.();
    w.__confirmSeen = false;
    w.__confirmLabel = undefined;
    w.__confirmAnimation = undefined;
    w.__confirmIterationCount = undefined;
    w.__confirmDuration = undefined;
    const record = () => {
      const el = document.querySelector(
        '[data-slot="action-confirmation"]',
      );
      if (!el) return;
      w.__confirmSeen = true;
      w.__confirmLabel = el.textContent?.trim();
      const style = getComputedStyle(el);
      w.__confirmAnimation = style.animationName;
      w.__confirmIterationCount = style.animationIterationCount;
      w.__confirmDuration = style.animationDuration;
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    w.__stopConfirmObserver = () => observer.disconnect();
    record();
  });
}

async function readConfirmation(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as ConfirmationWatch;
    return {
      seen: w.__confirmSeen === true,
      label: w.__confirmLabel,
      animation: w.__confirmAnimation,
      iterationCount: w.__confirmIterationCount,
      duration: w.__confirmDuration,
    };
  });
}

async function expectConfirmation(
  page: Page,
  label: string,
  reducedMotion: "no-preference" | "reduce",
) {
  await expect
    .poll(async () => (await readConfirmation(page)).seen)
    .toBe(true);
  const info = await readConfirmation(page);
  expect(info.label).toBe(label);
  if (reducedMotion === "reduce") {
    expect(info.animation).toBe("none");
  } else {
    expect(info.animation).toBe("opd-confirm-in");
    expect(info.iterationCount).toBe("1");
    expect(info.duration).toBe("0.12s");
  }
}

async function expectWithinViewport(
  locator: Locator,
  viewport: PhoneViewport,
  label: string,
) {
  await expect(locator).toBeVisible();
  await expect(async () => {
    const box = await locator.boundingBox();
    expect(box, `${label} bounding box`).not.toBeNull();
    expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(-1);
    expect(box!.y, `${label} top edge`).toBeGreaterThanOrEqual(-1);
    expect(box!.x + box!.width, `${label} right edge`).toBeLessThanOrEqual(
      viewport.width + 1,
    );
    expect(box!.y + box!.height, `${label} bottom edge`).toBeLessThanOrEqual(
      viewport.height + 1,
    );
  }).toPass({ timeout: 5_000 });
}

async function expectFitsHorizontally(
  locator: Locator,
  viewport: PhoneViewport,
  label: string,
) {
  await expect(locator).toBeVisible();
  await expect(async () => {
    const box = await locator.boundingBox();
    expect(box, `${label} bounding box`).not.toBeNull();
    expect(box!.width, `${label} width`).toBeGreaterThan(0);
    expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(-1);
    expect(box!.x + box!.width, `${label} right edge`).toBeLessThanOrEqual(
      viewport.width + 1,
    );
  }).toPass({ timeout: 5_000 });
}

async function expectReachable(
  locator: Locator,
  viewport: PhoneViewport,
  label: string,
) {
  await expect(locator).toBeVisible();
  await locator.scrollIntoViewIfNeeded();
  await expectWithinViewport(locator, viewport, label);
  await expect(locator).toBeEnabled();
}

async function closeDialog(dialog: Locator) {
  const close = dialog.locator('[data-slot="dialog-close"]');
  await expect(close).toBeVisible();
  await close.click();
  await expect(dialog).toBeHidden();
}

test.describe("demo dashboard", () => {
  test("loads the dashboard with demo data", async ({ page }) => {
    await page.goto("/dashboard");

    await expect(
      page.getByRole("heading", { name: "Dashboard", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText("Filaments in Stock")).toBeVisible();
    await expect(page.getByRole("link", { name: "Spools" })).toBeVisible();
  });

  const routes = [
    ["/dashboard/printers", "Printers"],
    ["/dashboard/prints", "Print Jobs"],
    ["/dashboard/filaments", "Filaments"],
    ["/dashboard/spools", "Spools"],
    ["/dashboard/analytics", "Analytics"],
    ["/dashboard/settings", "Settings"],
  ] as const;

  for (const [path, heading] of routes) {
    test(`renders ${heading}`, async ({ page }) => {
      await page.goto(path);

      await expect(
        page.getByRole("heading", { name: heading, level: 1 }),
      ).toBeVisible();
    });
  }

  test("fills spool indicators and settles on the real value", async ({
    page,
  }) => {
    await page.goto("/dashboard/spools");

    const fill = page.locator("[data-spool-fill]").first();
    await expect(fill).toBeVisible();
    const pct = Number(await fill.getAttribute("data-fill-pct"));
    expect(pct).toBeGreaterThan(0);

    const circle = fill.locator("[data-spool-fill-circle]");
    const expectedRadius = 18 + 22 * (pct / 100);
    await expect
      .poll(async () => Number(await circle.getAttribute("r")))
      .toBeCloseTo(expectedRadius, 0);
  });

  test("skips the spool fill animation with reduced motion", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/dashboard/spools");

    const fill = page.locator("[data-spool-fill]").first();
    await expect(fill).toBeVisible();
    const pct = Number(await fill.getAttribute("data-fill-pct"));
    const circle = fill.locator("[data-spool-fill-circle]");
    const expectedRadius = 18 + 22 * (pct / 100);
    await expect
      .poll(async () => Number(await circle.getAttribute("r")))
      .toBeCloseTo(expectedRadius, 0);
  });

  test("keeps sidebar navigation working", async ({ page }) => {
    await page.goto("/dashboard");
    await page.getByRole("link", { name: "Spools" }).click();

    await expect(page).toHaveURL(/\/dashboard\/spools\/?$/);
    await expect(
      page.getByRole("heading", { name: "Spools", level: 1 }),
    ).toBeVisible();
  });

  test("paginates prints and resets on filter or sort change", async ({
    page,
  }) => {
    await page.goto("/dashboard/prints");
    await expect(
      page.getByRole("heading", { name: "Print Jobs", level: 1 }),
    ).toBeVisible();

    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(50);
    await expect(page.getByText("Showing 50 of 124 prints")).toBeVisible();
    await expect(page.getByTestId("print-mobile-card")).toHaveCount(0);

    await page.getByRole("button", { name: /^Show more/ }).click();
    await expect(rows).toHaveCount(100);
    await expect(page.getByText("Showing 100 of 124 prints")).toBeVisible();

    await page.getByRole("button", { name: /^Printing/ }).click();
    await expect(rows).toHaveCount(2);
    await expect(page.getByText("Showing 2 of 2 prints")).toBeVisible();

    await page.getByRole("button", { name: /^All\s*\d+$/ }).click();
    await expect(rows).toHaveCount(50);
    await expect(page.getByText("Showing 50 of 124 prints")).toBeVisible();

    await page.getByRole("button", { name: /^Show more/ }).click();
    await expect(rows).toHaveCount(100);
    await page.getByRole("button", { name: /^Title/ }).click();
    await expect(rows).toHaveCount(50);
    await expect(page.getByText("Showing 50 of 124 prints")).toBeVisible();
  });
});

test.describe("phone viewport", () => {
  for (const viewport of PHONE_VIEWPORTS) {
    const size = `${viewport.width}x${viewport.height}`;

    test(`all dashboard routes fit without sideways scroll at ${size}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);

      for (const path of DASHBOARD_ROUTES) {
        await page.goto(path);
        await expect(
          page.getByRole("heading", { level: 1 }).first(),
        ).toBeVisible();
        await expectNoHorizontalOverflow(page);

        if (path === "/dashboard" || path === "/dashboard/analytics") {
          const charts = page.locator('[data-slot="chart"]');
          await expect(charts.first()).toBeVisible();
          if (path === "/dashboard/analytics") {
            await expect
              .poll(async () => charts.count())
              .toBeGreaterThanOrEqual(3);
          }
          const count = await charts.count();
          expect(count).toBeGreaterThanOrEqual(1);
          for (let index = 0; index < count; index += 1) {
            const chart = charts.nth(index);
            await chart.scrollIntoViewIfNeeded();
            await expectFitsHorizontally(
              chart,
              viewport,
              `${path} chart ${index}`,
            );
            await expectFitsHorizontally(
              chart.locator("svg").first(),
              viewport,
              `${path} chart ${index} surface`,
            );
          }
        }

        if (path === "/dashboard/analytics") {
          const printerFilter = page.locator(
            '[aria-label="Filter by printer"]',
          );
          const rangeGroup = page.locator('[aria-label="Analytics range"]');
          const metricGroup = page.locator('[aria-label="Activity metric"]');
          const activityTitle = page.getByText("Print Activity", {
            exact: true,
          });

          await printerFilter.scrollIntoViewIfNeeded();
          await expectFitsHorizontally(
            printerFilter,
            viewport,
            "printer filter",
          );
          await expectFitsHorizontally(rangeGroup, viewport, "range toggle");
          await metricGroup.scrollIntoViewIfNeeded();
          await expectFitsHorizontally(metricGroup, viewport, "metric toggle");
          await expectFitsHorizontally(
            activityTitle,
            viewport,
            "activity title",
          );
          await expectNoHorizontalOverflow(page);
        }
      }
    });

    test(`prints page keeps mobile cards and actions usable at ${size}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/dashboard/prints");
      await expect(
        page.getByRole("heading", { name: "Print Jobs", level: 1 }),
      ).toBeVisible();

      const cards = page.getByTestId("print-mobile-card");
      await expect(cards.first()).toBeVisible();
      expect(await cards.count()).toBeGreaterThan(0);
      await expect(page.locator('[data-slot="table-container"]')).toBeHidden();
      await expectNoHorizontalOverflow(page);

      const firstCard = cards.first();
      const firstCardBox = await firstCard.boundingBox();
      expect(firstCardBox).not.toBeNull();

      const initialDeleteButton = firstCard.getByRole("button", {
        name: /^Delete /,
      });
      await expectWithinViewport(
        initialDeleteButton,
        viewport,
        "initial mobile print delete button",
      );
      const deleteBox = await initialDeleteButton.boundingBox();
      expect(deleteBox).not.toBeNull();
      expect(deleteBox!.x).toBeGreaterThanOrEqual(firstCardBox!.x);
      expect(deleteBox!.x + deleteBox!.width).toBeLessThanOrEqual(
        firstCardBox!.x + firstCardBox!.width + 1,
      );
      expect(deleteBox!.y).toBeGreaterThanOrEqual(0);
      expect(deleteBox!.y + deleteBox!.height).toBeLessThanOrEqual(
        viewport.height + 1,
      );

      // Narrowing to a small list keeps the interactive dialog checks quick
      // while exercising the same mobile card component.
      await page.getByRole("button", { name: /^Printing/ }).click();
      await expect(cards).toHaveCount(2);
      const activeCard = cards.first();

      const deleteButton = activeCard.getByRole("button", {
        name: /^Delete /,
      });
      await deleteButton.click();
      const confirm = page.locator('[data-slot="alert-dialog-content"]');
      await expect(confirm).toBeVisible();
      await expect(page.getByRole("dialog")).toBeHidden();
      await expectWithinViewport(confirm, viewport, "delete print dialog");
      await expectReachable(
        confirm.getByRole("button", { name: "Cancel" }),
        viewport,
        "delete print cancel",
      );
      await expectReachable(
        confirm.getByRole("button", { name: "Delete" }),
        viewport,
        "delete print confirm",
      );
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(confirm).toBeHidden();

      await activeCard.getByRole("button", { name: /^View / }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await expectWithinViewport(dialog, viewport, "print job modal");
      await expectWithinViewport(
        dialog.locator('[data-slot="dialog-close"]'),
        viewport,
        "print job close",
      );
      await closeDialog(dialog);
    });

    test(`filament form and detail dialogs fit at ${size}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/dashboard/filaments");
      await expect(
        page.getByRole("heading", { name: "Filaments", level: 1 }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Add Filament" }).click();
      const formDialog = page.getByRole("dialog");
      await expect(formDialog).toBeVisible();
      await expectWithinViewport(formDialog, viewport, "filament dialog");

      const colorTrigger = formDialog.locator("#color-hex");
      await colorTrigger.scrollIntoViewIfNeeded();
      await colorTrigger.click();
      const popover = page.locator('[data-slot="popover-content"]');
      await expectWithinViewport(popover, viewport, "color picker popover");
      await page.keyboard.press("Escape");
      await expect(popover).toBeHidden();

      await expectWithinViewport(
        formDialog.locator('[data-slot="dialog-close"]'),
        viewport,
        "filament close",
      );
      await expectReachable(
        formDialog.getByRole("button", { name: "Create" }),
        viewport,
        "filament create",
      );
      await closeDialog(formDialog);

      await page.getByRole("button", { name: /^View / }).first().click();
      const detailDialog = page.getByRole("dialog");
      await expect(detailDialog).toBeVisible();
      await expectWithinViewport(
        detailDialog,
        viewport,
        "filament detail modal",
      );
      await expectWithinViewport(
        detailDialog.locator('[data-slot="dialog-close"]'),
        viewport,
        "filament detail close",
      );
      await closeDialog(detailDialog);
    });

    test(`spool form and detail dialogs fit at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/dashboard/spools");
      await expect(
        page.getByRole("heading", { name: "Spools", level: 1 }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Add Spool" }).click();
      const formDialog = page.getByRole("dialog");
      await expect(formDialog).toBeVisible();
      await expect(formDialog.locator("#purchased")).toBeEnabled();
      await expect(formDialog.locator("#purchased")).toContainText("Pick a date");
      await expectWithinViewport(formDialog, viewport, "spool dialog");
      await expectWithinViewport(
        formDialog.locator('[data-slot="dialog-close"]'),
        viewport,
        "spool close",
      );
      await expectReachable(
        formDialog.getByRole("button", { name: "Create" }),
        viewport,
        "spool create",
      );
      await closeDialog(formDialog);

      await page.getByRole("button", { name: /^View / }).first().click();
      const detailDialog = page.getByRole("dialog");
      await expect(detailDialog).toBeVisible();
      await expectWithinViewport(detailDialog, viewport, "spool detail modal");
      await expectWithinViewport(
        detailDialog.locator('[data-slot="dialog-close"]'),
        viewport,
        "spool detail close",
      );
      await closeDialog(detailDialog);

      await page
        .getByRole("button", { name: /^(Load|Move) Spool/ })
        .first()
        .click();
      const loadDialog = page.getByRole("dialog");
      await expect(loadDialog).toBeVisible();
      await expectWithinViewport(loadDialog, viewport, "load spool modal");
      await expectReachable(
        loadDialog.getByRole("button", { name: "Cancel" }),
        viewport,
        "load spool cancel",
      );
      await expectReachable(
        loadDialog.getByRole("button", { name: /^(Load|Move) spool$/ }),
        viewport,
        "load spool confirm",
      );
      await expectWithinViewport(
        loadDialog.locator('[data-slot="dialog-close"]'),
        viewport,
        "load spool close",
      );
      await closeDialog(loadDialog);
    });

    test(`printer modals and mobile sidebar fit at ${size}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/dashboard/printers");
      await expect(
        page.getByRole("heading", { name: "Printers", level: 1 }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Details" }).first().click();
      const printerDialog = page.getByRole("dialog");
      await expect(printerDialog).toBeVisible();
      await expectWithinViewport(printerDialog, viewport, "printer modal");
      await expectWithinViewport(
        printerDialog.locator('[data-slot="dialog-close"]'),
        viewport,
        "printer modal close",
      );
      await closeDialog(printerDialog);

      await page.getByRole("button", { name: "Settings" }).first().click();
      const settingsDialog = page.getByRole("dialog");
      await expect(settingsDialog).toBeVisible();
      await expectWithinViewport(
        settingsDialog,
        viewport,
        "printer settings modal",
      );
      await expectReachable(
        settingsDialog.getByRole("button", { name: "Save" }),
        viewport,
        "printer settings save",
      );
      await expectWithinViewport(
        settingsDialog.locator('[data-slot="dialog-close"]'),
        viewport,
        "printer settings close",
      );
      await closeDialog(settingsDialog);

      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { name: "Dashboard", level: 1 }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Toggle Sidebar" }).click();
      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible();
      await expectWithinViewport(sheet, viewport, "mobile sidebar");
      const spoolsLink = sheet.getByRole("link", { name: "Spools" });
      await expectWithinViewport(spoolsLink, viewport, "mobile sidebar spools");
      await spoolsLink.click();
      await expect(sheet).toBeHidden();
      await expect(page).toHaveURL(/\/dashboard\/spools\/?$/);
      await expect(
        page.getByRole("heading", { name: "Spools", level: 1 }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
    });
  }
});

test.describe("motion and charts", () => {
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`dashboard routes settle after crossfade with reducedMotion=${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      for (const path of DASHBOARD_ROUTES) {
        await page.goto(path);
        await expect(
          page.getByRole("heading", { level: 1 }).first(),
        ).toBeVisible();

        const overlay = page.locator('[data-slot="loading-crossfade-skeleton"]');
        await expect.poll(async () => overlay.count()).toBe(0);
      }
      // Confirm Dashboard bar chart renders non-zero bar geometry after settling.
      await page.goto("/dashboard");
      const dashBars = page.locator(
        '[data-slot="chart"] .recharts-bar-rectangle path',
      );
      await expect.poll(async () => dashBars.count()).toBeGreaterThan(0);
      const firstBarBox = await dashBars.first().boundingBox();
      expect(firstBarBox).not.toBeNull();
      expect(firstBarBox!.height).toBeGreaterThan(0);
    });
  }

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`analytics charts hold across range and metric switches with reducedMotion=${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto("/dashboard/analytics");
      await expect(
        page.getByRole("heading", { name: "Analytics", level: 1 }),
      ).toBeVisible();

      const charts = page.locator('[data-slot="chart"]');
      const overlay = page.locator('[data-slot="loading-crossfade-skeleton"]');
      const rangeGroup = page.locator('[aria-label="Analytics range"]');
      const metricGroup = page.locator('[aria-label="Activity metric"]');

      await expect.poll(async () => charts.count()).toBeGreaterThanOrEqual(3);
      await expect.poll(async () => overlay.count()).toBe(0);

      await rangeGroup.getByRole("button", { name: "7D" }).click();
      await expect(
        rangeGroup.getByRole("button", { name: "7D" }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(charts.first()).toBeVisible();

      await rangeGroup.getByRole("button", { name: "30D" }).click();
      await expect(
        rangeGroup.getByRole("button", { name: "30D" }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByText(/Last 30 days/).first()).toBeVisible();

      await metricGroup.getByRole("button", { name: "Filament" }).click();
      await expect(
        metricGroup.getByRole("button", { name: "Filament" }),
      ).toHaveAttribute("aria-pressed", "true");

      await expect.poll(async () => charts.count()).toBeGreaterThanOrEqual(3);
      const areaPath = charts
        .first()
        .locator(".recharts-area-area")
        .first();
      await expect(areaPath).toBeVisible();
      const areaBox = await areaPath.boundingBox();
      expect(areaBox).not.toBeNull();
      expect(areaBox!.width).toBeGreaterThan(0);
      expect(areaBox!.height).toBeGreaterThan(0);

      const barRects = page.locator(
        '[data-slot="chart"] .recharts-bar-rectangle path',
      );
      await expect.poll(async () => barRects.count()).toBeGreaterThan(0);
      const barBox = await barRects.first().boundingBox();
      expect(barBox).not.toBeNull();
      expect(barBox!.width).toBeGreaterThan(0);
      await expect.poll(async () => overlay.count()).toBe(0);
    });
  }

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`sidebar active pill moves and route enters cleanly with reducedMotion=${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { name: "Dashboard", level: 1 }),
      ).toBeVisible();

      const pill = page.locator('[data-slot="sidebar-active-pill"]');
      const activeLink = page.locator(
        '[data-slot="sidebar-menu-button"][data-active]',
      );
      await expect(pill).toBeVisible();
      await expect(activeLink).toHaveCount(1);

      const pillBoxBefore = await pill.boundingBox();
      const activeBoxBefore = await activeLink.boundingBox();
      expect(pillBoxBefore).not.toBeNull();
      expect(activeBoxBefore).not.toBeNull();
      expect(
        Math.abs(pillBoxBefore!.y - activeBoxBefore!.y),
      ).toBeLessThanOrEqual(1);
      const initialTransform = await pill.evaluate(
        (el) => getComputedStyle(el).transform,
      );

      const spoolsLink = page
        .locator('[data-slot="sidebar-menu"]')
        .getByRole("link", { name: "Spools", exact: true });
      await spoolsLink.click();
      await expect(page).toHaveURL(/\/dashboard\/spools\/?$/);
      await expect(
        page.getByRole("heading", { name: "Spools", level: 1 }),
      ).toBeVisible();
      await expect(spoolsLink).toHaveAttribute("data-active", "");

      await expect
        .poll(async () => {
          const box = await pill.boundingBox();
          const linkBox = await spoolsLink.boundingBox();
          if (!box || !linkBox) return 999;
          return Math.abs(box.y - linkBox.y);
        })
        .toBeLessThanOrEqual(1);

      const pillBoxAfter = await pill.boundingBox();
      expect(pillBoxAfter).not.toBeNull();
      expect(pillBoxAfter!.y).toBeGreaterThan(pillBoxBefore!.y + 1);
      const movedTransform = await pill.evaluate(
        (el) => getComputedStyle(el).transform,
      );
      expect(movedTransform).not.toBe(initialTransform);

      const pillTransition = await pill.evaluate((el) => {
        const style = getComputedStyle(el);
        return { property: style.transitionProperty, duration: style.transitionDuration };
      });
      if (reducedMotion === "reduce") {
        expect(pillTransition.property).toBe("none");
      } else {
        expect(pillTransition.property).toBe("transform, opacity");
      }

      // The desktop active button relies on the pill, not a duplicate fill.
      const activeBackground = await spoolsLink.evaluate(
        (el) => getComputedStyle(el).backgroundColor,
      );
      expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(activeBackground);

      const routeEnter = page.locator('[data-slot="route-enter"]');
      await expect(routeEnter).toHaveCount(1);
      await expect
        .poll(async () =>
          routeEnter.evaluate((el) => {
            const style = getComputedStyle(el);
            return { opacity: style.opacity, transform: style.transform };
          }),
        )
        .toMatchObject({ opacity: "1", transform: "none" });
      if (reducedMotion === "reduce") {
        const animationName = await routeEnter.evaluate(
          (el) => getComputedStyle(el).animationName,
        );
        expect(animationName).toBe("none");
      }
      await expectNoHorizontalOverflow(page);
    });
  }

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`creating and loading a spool settles on final values with reducedMotion=${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto("/dashboard/spools");
      await expect(
        page.getByRole("heading", { name: "Spools", level: 1 }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Add Spool" }).click();
      const formDialog = page.locator('[data-slot="dialog-content"]');
      await expect(formDialog).toBeVisible();
      await formDialog.locator("#remaining").fill("742");
      await watchSettled(page);
      await formDialog.getByRole("button", { name: "Create" }).click();
      await expect(formDialog).toBeHidden();

      const createdCard = page
        .locator('[data-slot="card"]')
        .filter({ hasText: "742 g" });
      await expect(createdCard).toHaveCount(1);
      await expect(createdCard).toContainText("742 g");

      const fill = createdCard.locator("[data-spool-fill]");
      await expect(fill).toHaveAttribute("data-fill-pct", "74");
      const circle = fill.locator("[data-spool-fill-circle]");
      await expect
        .poll(async () => Number(await circle.getAttribute("r")))
        .toBeCloseTo(18 + 22 * 0.74, 0);

      const layoutBefore = await createdCard.first().evaluate((el) => {
        const card = el as HTMLElement;
        return {
          width: card.offsetWidth,
          height: card.offsetHeight,
          top: card.offsetTop,
        };
      });

      await expect(page.locator('[data-motion="settled"]')).toHaveCount(0, {
        timeout: 3_000,
      });
      const savedSettle = await readSettled(page);
      expect(savedSettle.seen).toBe(true);
      if (reducedMotion === "reduce") {
        expect(savedSettle.animation).toBe("none");
        expect(savedSettle.ringOpacity).toBe("0");
      } else {
        expect(savedSettle.animation).toBe("opd-item-settle");
      }
      await expect
        .poll(async () =>
          createdCard.first().evaluate((el) => {
            const style = getComputedStyle(el);
            return { opacity: style.opacity, transform: style.transform };
          }),
        )
        .toMatchObject({ opacity: "1", transform: "none" });
      const layoutAfter = await createdCard.first().evaluate((el) => {
        const card = el as HTMLElement;
        return {
          width: card.offsetWidth,
          height: card.offsetHeight,
          top: card.offsetTop,
        };
      });
      expect(layoutAfter).toEqual(layoutBefore);

      await watchSettled(page);
      await createdCard.getByRole("button", { name: "Load Spool" }).click();
      const loadDialog = page.locator('[data-slot="dialog-content"]');
      await expect(loadDialog).toBeVisible();
      await loadDialog.getByRole("button", { name: "Load spool" }).click();
      await expect(loadDialog).toBeHidden();

      await expect(createdCard).toContainText("Active");
      await expect(createdCard).toContainText("Loaded on");
      await expect(createdCard.locator("[data-spool-fill]")).toHaveAttribute(
        "data-fill-pct",
        "74",
      );
      await expect(
        createdCard.getByRole("button", { name: "Move Spool" }),
      ).toBeVisible();
      await expect(page.locator('[data-motion="settled"]')).toHaveCount(0, {
        timeout: 3_000,
      });
      const loadedSettle = await readSettled(page);
      expect(loadedSettle.seen).toBe(true);
      if (reducedMotion === "reduce") {
        expect(loadedSettle.animation).toBe("none");
        expect(loadedSettle.ringOpacity).toBe("0");
      } else {
        expect(loadedSettle.animation).toBe("opd-item-settle");
      }
      await expect
        .poll(async () =>
          createdCard.first().evaluate((el) => {
            const style = getComputedStyle(el);
            return { opacity: style.opacity, transform: style.transform };
          }),
        )
        .toMatchObject({ opacity: "1", transform: "none" });
      await expectNoHorizontalOverflow(page);
    });
  }

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`saving a filament settles on final values with reducedMotion=${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto("/dashboard/filaments");
      await expect(
        page.getByRole("heading", { name: "Filaments", level: 1 }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Add Filament" }).click();
      const formDialog = page.locator('[data-slot="dialog-content"]');
      await expect(formDialog).toBeVisible();
      await formDialog.locator("#brand").fill("Motion Lab");
      await formDialog.locator("#color-name").fill("Motion Teal");
      await watchSettled(page);
      await formDialog.getByRole("button", { name: "Create" }).click();
      await expect(formDialog).toBeHidden();

      const createdCard = page
        .locator('[data-slot="card"]')
        .filter({ hasText: "Motion Teal" });
      await expect(createdCard).toHaveCount(1);
      await expect(createdCard).toContainText("Motion Teal");
      await expect(createdCard).toContainText("Motion Lab");

      await expect(page.locator('[data-motion="settled"]')).toHaveCount(0, {
        timeout: 3_000,
      });
      const savedSettle = await readSettled(page);
      expect(savedSettle.seen).toBe(true);
      if (reducedMotion === "reduce") {
        expect(savedSettle.animation).toBe("none");
        expect(savedSettle.ringOpacity).toBe("0");
      } else {
        expect(savedSettle.animation).toBe("opd-item-settle");
      }
      await expect
        .poll(async () =>
          createdCard.first().evaluate((el) => {
            const style = getComputedStyle(el);
            return { opacity: style.opacity, transform: style.transform };
          }),
        )
        .toMatchObject({ opacity: "1", transform: "none" });
      await expectNoHorizontalOverflow(page);
    });
  }
});

test.describe("action feedback", () => {
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`spool save, load, unload and scan confirm once and clear with reducedMotion=${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto("/dashboard/spools");
      await expect(
        page.getByRole("heading", { name: "Spools", level: 1 }),
      ).toBeVisible();

      // Save: create a spool and check the "Saved" confirmation.
      await page.getByRole("button", { name: "Add Spool" }).click();
      const formDialog = page.locator('[data-slot="dialog-content"]');
      await expect(formDialog).toBeVisible();
      await formDialog.locator("#remaining").fill("742");
      await watchConfirmation(page);
      await formDialog.getByRole("button", { name: "Create" }).click();
      await expect(formDialog).toBeHidden();

      const createdCard = page
        .locator('[data-slot="card"]')
        .filter({ hasText: "742 g" });
      await expect(createdCard).toHaveCount(1);
      await expect(createdCard).toContainText("742 g");
      await expectConfirmation(page, "Saved", reducedMotion);

      const badge = createdCard.locator('[data-slot="action-confirmation"]');
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText("Saved");
      const layoutWithBadge = await createdCard.evaluate((el) => {
        const card = el as HTMLElement;
        return {
          width: card.offsetWidth,
          height: card.offsetHeight,
          top: card.offsetTop,
        };
      });
      await expect(badge).toHaveCount(0, { timeout: 3_000 });
      const layoutAfterBadge = await createdCard.evaluate((el) => {
        const card = el as HTMLElement;
        return {
          width: card.offsetWidth,
          height: card.offsetHeight,
          top: card.offsetTop,
        };
      });
      expect(layoutAfterBadge).toEqual(layoutWithBadge);
      await expect(createdCard.locator("[data-spool-fill]")).toHaveAttribute(
        "data-fill-pct",
        "74",
      );

      // Load: choose the printer and check the "Loaded" confirmation.
      await createdCard.getByRole("button", { name: "Load Spool" }).click();
      const loadDialog = page.locator('[data-slot="dialog-content"]');
      await expect(loadDialog).toBeVisible();
      await watchConfirmation(page);
      await loadDialog.getByRole("button", { name: "Load spool" }).click();
      await expect(loadDialog).toBeHidden();

      await expect(createdCard).toContainText("Active");
      await expect(createdCard).toContainText("Loaded on");
      await expectConfirmation(page, "Loaded", reducedMotion);
      await expect(createdCard).toContainText("742 g");
      await expect(
        page.locator('[data-slot="action-confirmation"]'),
      ).toHaveCount(0, { timeout: 3_000 });

      // Unload: active spool exposes the action and shows "Unloaded".
      const unloadButton = createdCard.getByRole("button", { name: "Unload" });
      await expect(unloadButton).toBeVisible();
      await watchConfirmation(page);
      await unloadButton.click();

      await expect(createdCard).toContainText("Stored");
      await expect(createdCard).not.toContainText("Loaded on");
      await expectConfirmation(page, "Unloaded", reducedMotion);
      await expect(createdCard.locator("[data-spool-fill]")).toHaveAttribute(
        "data-fill-pct",
        "74",
      );
      await expect(
        page.locator('[data-slot="action-confirmation"]'),
      ).toHaveCount(0, { timeout: 3_000 });

      // Scan: a known catalog barcode creates a spool and shows "Scanned".
      await page.getByRole("button", { name: "Scan Barcode" }).click();
      const scanDialog = page.locator('[data-slot="dialog-content"]');
      await expect(scanDialog).toBeVisible();
      await scanDialog.locator("#spool-barcode").fill("6975337032380");
      await watchConfirmation(page);
      await scanDialog
        .getByRole("button", { name: "Scan", exact: true })
        .click();
      await expect(scanDialog).toBeHidden();

      const scannedCard = page
        .locator('[data-slot="card"]')
        .filter({ hasText: "Mandarin Orange" });
      await expect(scannedCard).toHaveCount(1);
      await expect(scannedCard).toContainText("Mandarin Orange");
      await expectConfirmation(page, "Scanned", reducedMotion);
      await expect(scannedCard).toContainText("1.00 kg");
      await expect(
        page.locator('[data-slot="action-confirmation"]'),
      ).toHaveCount(0, { timeout: 3_000 });
      await expectNoHorizontalOverflow(page);
    });
  }

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`filament save confirms once and clears with reducedMotion=${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto("/dashboard/filaments");
      await expect(
        page.getByRole("heading", { name: "Filaments", level: 1 }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Add Filament" }).click();
      const formDialog = page.locator('[data-slot="dialog-content"]');
      await expect(formDialog).toBeVisible();
      await formDialog.locator("#brand").fill("Confirm Labs");
      await formDialog.locator("#color-name").fill("Confirm Teal");
      await watchConfirmation(page);
      await formDialog.getByRole("button", { name: "Create" }).click();
      await expect(formDialog).toBeHidden();

      const createdCard = page
        .locator('[data-slot="card"]')
        .filter({ hasText: "Confirm Teal" });
      await expect(createdCard).toHaveCount(1);
      await expect(createdCard).toContainText("Confirm Labs");
      await expectConfirmation(page, "Saved", reducedMotion);
      const badge = createdCard.locator('[data-slot="action-confirmation"]');
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText("Saved");
      await expect(badge).toHaveCount(0, { timeout: 3_000 });
      await expect(createdCard).toContainText("Confirm Teal");
      await expectNoHorizontalOverflow(page);
    });
  }

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`invalid barcode plays the error shake once and never loops with reducedMotion=${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto("/dashboard/spools");
      await expect(
        page.getByRole("heading", { name: "Spools", level: 1 }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Scan Barcode" }).click();
      const scanDialog = page.locator('[data-slot="dialog-content"]');
      await expect(scanDialog).toBeVisible();
      const input = scanDialog.locator("#spool-barcode");
      const scanButton = scanDialog.getByRole("button", {
        name: "Scan",
        exact: true,
      });
      const alert = scanDialog.locator('[role="alert"].opd-error-once');
      const readAnimation = () =>
        alert.evaluate((el) => {
          const style = getComputedStyle(el);
          return {
            animation: style.animationName,
            iterationCount: style.animationIterationCount,
            duration: style.animationDuration,
          };
        });

      await input.fill("INVALID");
      await scanButton.click();
      await expect(alert).toBeVisible();
      await expect(alert).toContainText(/not recognized/i);

      const initial = await readAnimation();
      if (reducedMotion === "reduce") {
        expect(initial.animation).toBe("none");
      } else {
        expect(initial.animation).toBe("opd-error-once");
        expect(initial.iterationCount).toBe("1");
        expect(initial.duration).toBe("0.26s");
      }
      await expect(scanDialog).toBeVisible();
      await expect(alert).toBeVisible();
      const firstAlert = await alert.elementHandle();

      // Re-submitting a bad code remounts the alert and replays once for the
      // new attempt, still with a single finite iteration and one alert node.
      await input.fill("INVALID");
      await scanButton.click();
      await expect(alert).toBeVisible();
      await expect(scanDialog.locator('[role="alert"].opd-error-once')).toHaveCount(
        1,
      );
      const secondAlert = await alert.elementHandle();
      expect(firstAlert).not.toBeNull();
      expect(secondAlert).not.toBeNull();
      expect(
        await page.evaluate(
          ([a, b]) => a !== b,
          [firstAlert, secondAlert] as const,
        ),
      ).toBe(true);
      await firstAlert?.dispose();
      await secondAlert?.dispose();
      const repeated = await readAnimation();
      if (reducedMotion === "reduce") {
        expect(repeated.animation).toBe("none");
      } else {
        expect(repeated.animation).toBe("opd-error-once");
        expect(repeated.iterationCount).toBe("1");
        expect(repeated.duration).toBe("0.26s");
      }
      await expectNoHorizontalOverflow(page);
    });
  }
});

test.describe("auth screen", () => {
  test("shows the login form when demo is opted out", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("opd_demo_opt_out", "1");
    });

    await page.goto("/");

    await expect(
      page.getByRole("heading", { name: "Welcome back" }),
    ).toBeVisible();
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
  });
});
