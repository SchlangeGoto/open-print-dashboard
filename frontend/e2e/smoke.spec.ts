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
