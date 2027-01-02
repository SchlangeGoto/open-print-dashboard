import { expect, test } from "@playwright/test";

const SIDEBAR_ROUTES = [
  { label: "Printers", path: "/dashboard/printers", heading: "Printers" },
  { label: "Print Jobs", path: "/dashboard/prints", heading: "Print Jobs" },
  { label: "Filaments", path: "/dashboard/filaments", heading: "Filaments" },
  { label: "Spools", path: "/dashboard/spools", heading: "Spools" },
  { label: "Analytics", path: "/dashboard/analytics", heading: "Analytics" },
  { label: "Settings", path: "/dashboard/settings", heading: "Settings" },
  { label: "Dashboard", path: "/dashboard", heading: "Dashboard" },
] as const;

test.describe("dashboard overview and navigation", () => {
  test("renders live overview and navigates all sidebar routes without errors", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { name: "Dashboard", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.locator("header")).toBeVisible();

    // Chart, active prints, and printer cards render demo data.
    await expect(page.getByText("Filaments in Stock")).toBeVisible();
    await expect(page.getByText("Current Prints")).toBeVisible();
    await expect(page.getByText("Time Saver Filament Clip").first()).toBeVisible();
    await expect(page.getByText("X1 Carbon").first()).toBeVisible();
    await expect(page.getByText("P1S Garage").first()).toBeVisible();
    await expect(page.getByText("220°C").first()).toBeVisible();

    // Click a filament legend button to open FilamentModal and dismiss via Escape.
    await page.getByRole("button", { name: /^Bambu Green · / }).click();
    const filamentDialog = page.getByRole("dialog");
    await expect(filamentDialog).toContainText("Bambu Green");
    await page.keyboard.press("Escape");
    await expect(filamentDialog).toBeHidden();

    // Activate a Current Print card with Enter and dismiss PrintJobModal.
    const activePrintCard = page
      .getByRole("button", { name: /Time Saver Filament Clip/ })
      .first();
    await activePrintCard.focus();
    await page.keyboard.press("Enter");
    const printDialog = page.getByRole("dialog");
    await expect(printDialog).toContainText("Time Saver Filament Clip");
    await page.keyboard.press("Escape");
    await expect(printDialog).toBeHidden();

    // Visit every sidebar route cleanly.
    const sidebar = page.locator('[data-slot="sidebar-menu"]');
    for (const route of SIDEBAR_ROUTES) {
      await sidebar.getByRole("link", { name: route.label, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${route.path}/?$`));
      await expect(
        page.getByRole("heading", { name: route.heading, level: 1 }),
      ).toBeVisible();
      await expect(page.getByRole("main")).toBeVisible();
    }

    expect(consoleErrors, "console errors across routes").toEqual([]);
    expect(pageErrors, "uncaught page errors across routes").toEqual([]);
  });
});

test.describe("printers flows", () => {
  test("opens printer details, renames a printer, and adds an unconfigured printer", async ({
    page,
  }) => {
    await page.goto("/dashboard/printers");
    await expect(
      page.getByRole("heading", { name: "Printers", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText("2 configured · 2 online")).toBeVisible();

    // Details modal shows telemetry, firmware, and links to the active print modal.
    const x1cCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: "X1 Carbon" });
    await x1cCard.getByRole("button", { name: "Details" }).click();
    const printerDialog = page.getByRole("dialog");
    await expect(printerDialog).toContainText("X1 Carbon");
    await expect(printerDialog).toContainText("RUNNING");
    await expect(printerDialog).toContainText("01.08.04.00");

    await printerDialog
      .getByRole("button", { name: /Time Saver Filament Clip/ })
      .click();
    const printDialog = page.getByRole("dialog");
    await expect(printDialog).toContainText("Weight Used");
    await page.keyboard.press("Escape");
    await expect(printDialog).toBeHidden();

    // Rename P1S Garage and verify persistence across reload.
    const p1sCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: "P1S Garage" });
    await p1sCard.getByRole("button", { name: "Settings" }).click();
    const settingsDialog = page.getByRole("dialog", { name: "Printer settings" });
    await settingsDialog.getByLabel("Name").fill("P1S Workshop");
    await settingsDialog.getByRole("button", { name: "Save" }).click();
    await expect(settingsDialog).toBeHidden();
    await expect(page.getByText("P1S Workshop").first()).toBeVisible();

    // Add unconfigured A1 Mini cloud printer.
    const miniCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: "Not configured" });
    await miniCard.getByRole("button", { name: "Add to dashboard" }).click();
    await expect(page.getByText("3 configured · 2 online")).toBeVisible();

    await page.reload();
    await expect(page.getByText("P1S Workshop").first()).toBeVisible();
    await expect(page.getByText("3 configured · 2 online")).toBeVisible();
  });
});

test.describe("print jobs flows", () => {
  test("filters, sorts, inspects with keyboard, and deletes a print job", async ({
    page,
  }) => {
    await page.goto("/dashboard/prints");
    await expect(
      page.getByRole("heading", { name: "Print Jobs", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText("124 total jobs")).toBeVisible();

    const rows = page.getByRole("table").locator("tbody tr");
    await expect(rows.first()).toBeVisible();

    // Status filters narrow the table.
    await page.getByRole("button", { name: /^Printing/ }).click();
    await expect(rows).toHaveCount(2);

    await page.getByRole("button", { name: /^Failed/ }).click();
    await expect(rows.first()).toContainText("Canceled");
    const failedCount = await rows.count();
    expect(failedCount).toBeGreaterThan(0);

    // Reset to All and filter by filament.
    await page.getByRole("button", { name: /^All/ }).click();
    await page.getByRole("combobox", { name: "Filter by filament" }).click();
    await page.getByRole("option", { name: /Ocean Blue · PETG/ }).click();
    await expect(rows.first()).toContainText("MuzzleCap.stl");
    const petgCount = await rows.count();
    expect(petgCount).toBeGreaterThan(0);
    expect(petgCount).toBeLessThan(124);

    // Clear filament filter and verify Weight sort toggles descending vs ascending.
    const parseWeightGrams = (text: string | null) => {
      const match = text?.match(/([\d.]+)\s*(kg|g)/i);
      expect(match, `weight cell text: ${text}`).not.toBeNull();
      const value = Number(match![1]);
      return match![2].toLowerCase() === "kg" ? value * 1000 : value;
    };
    await page.getByRole("combobox", { name: "Filter by filament" }).click();
    await page.getByRole("option", { name: "All filaments" }).click();
    await expect(rows).toHaveCount(124);
    await page.getByRole("button", { name: "Weight" }).click();
    await expect
      .poll(async () =>
        parseWeightGrams(await rows.first().locator("td").nth(2).textContent()),
      )
      .toBeGreaterThan(100);
    const heaviestWeight = parseWeightGrams(
      await rows.first().locator("td").nth(2).textContent(),
    );
    await page.getByRole("button", { name: "Weight" }).click();
    await expect
      .poll(async () =>
        parseWeightGrams(await rows.first().locator("td").nth(2).textContent()),
      )
      .toBeLessThan(heaviestWeight);

    // Open PrintJobModal via keyboard Enter on a focused row and close with Escape.
    const firstRow = rows.first();
    await firstRow.focus();
    await page.keyboard.press("Enter");
    const printDialog = page.getByRole("dialog");
    await expect(printDialog).toContainText("Estimated Cost");
    await page.keyboard.press("Escape");
    await expect(printDialog).toBeHidden();

    // Delete: cancel preserves count, confirm persists deletion across reload.
    await firstRow.getByRole("button", { name: /^Delete / }).click();
    const alertDialog = page.getByRole("alertdialog");
    await expect(
      alertDialog.getByRole("heading", { name: "Delete Print Record?" }),
    ).toBeVisible();
    await alertDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(alertDialog).toBeHidden();
    await expect(page.getByText("124 total jobs")).toBeVisible();

    await firstRow.getByRole("button", { name: /^Delete / }).click();
    await expect(alertDialog).toBeVisible();
    await alertDialog.getByRole("button", { name: "Delete" }).click();
    await expect(alertDialog).toBeHidden();
    await expect(page.getByText("123 total jobs")).toBeVisible();

    await page.reload();
    await expect(page.getByText("123 total jobs")).toBeVisible();
  });
});

test.describe("analytics flows", () => {
  test("renders KPIs, filters by printer, and updates charts without errors", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/dashboard/analytics");
    await expect(
      page.getByRole("heading", { name: "Analytics", level: 1 }),
    ).toBeVisible();

    for (const kpi of [
      "Total Jobs",
      "Success Rate",
      "Print Time",
      "Filament Used",
      "Money Spent",
      "Prints per Day",
      "Avg Print Time",
      "Avg Cost",
    ]) {
      await expect(page.getByText(kpi, { exact: true })).toBeVisible();
    }
    await expect(page.getByText("All time · All printers · 124 jobs")).toBeVisible();

    // Scope by printer and confirm summary updates.
    await page.getByRole("combobox", { name: "Filter by printer" }).click();
    await page.getByRole("option", { name: "X1 Carbon" }).click();
    await expect(page.getByText(/All time · X1 Carbon · \d+ jobs/)).toBeVisible();
    await expect(
      page.getByText("All time · All printers · 124 jobs"),
    ).toHaveCount(0);

    // Toggle range and metric and verify all three charts stay rendered.
    const rangeGroup = page.getByRole("group", { name: "Analytics range" });
    await rangeGroup.getByRole("button", { name: "12M" }).click();
    await expect(rangeGroup.getByRole("button", { name: "12M" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByText(/Last 12 months · X1 Carbon/)).toBeVisible();

    const metricGroup = page.getByRole("group", { name: "Activity metric" });
    await metricGroup.getByRole("button", { name: "Cost" }).click();
    await expect(metricGroup.getByRole("button", { name: "Cost" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByText(/Last 12 months · €/)).toBeVisible();

    const charts = page.locator('[data-slot="chart"]');
    await expect.poll(async () => charts.count()).toBe(3);
    for (let i = 0; i < 3; i += 1) {
      await expect(async () => {
        const box = await charts.nth(i).locator("svg").first().boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThan(0);
        expect(box!.height).toBeGreaterThan(0);
      }).toPass({ timeout: 5_000 });
    }

    expect(consoleErrors, "console errors on analytics").toEqual([]);
    expect(pageErrors, "uncaught page errors on analytics").toEqual([]);
  });
});

test.describe("accessibility and keyboard smoke", () => {
  test("closes form, detail, and alert dialogs with Escape across pages", async ({
    page,
  }) => {
    await page.goto("/dashboard/filaments");
    const addFilamentButton = page.getByRole("button", {
      name: "Add Filament",
    });
    await addFilamentButton.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(addFilamentButton).toBeFocused();

    await page.goto("/dashboard/spools");
    await page.getByRole("button", { name: "Add Spool" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();

    await page.getByRole("button", { name: /^Delete / }).first().click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeHidden();

    await page.goto("/dashboard/printers");
    await page.getByRole("button", { name: "Details" }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  });
});
