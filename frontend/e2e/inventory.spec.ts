import { expect, test } from "@playwright/test";

test.describe("filaments flows", () => {
  test("creates, views, edits, and deletes a filament with persistence across reload", async ({
    page,
  }) => {
    await page.goto("/dashboard/filaments");
    await expect(
      page.getByRole("heading", { name: "Filaments", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText("8 types in library")).toBeVisible();

    // Create a new filament.
    await page.getByRole("button", { name: "Add Filament" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add Filament" });
    await expect(addDialog).toBeVisible();

    await addDialog.getByLabel("Brand").fill("E2E Brand");
    await addDialog.getByLabel("Material").click();
    await page.getByRole("option", { name: "PETG" }).click();
    await addDialog.getByLabel("Color Name").fill("Cobalt Test");
    await addDialog.getByLabel("Nozzle Min °C").fill("235");
    await addDialog.getByLabel("Nozzle Max °C").fill("255");
    await addDialog.getByLabel("Bed °C").fill("75");
    await addDialog.getByLabel("Default price / kg (€)").fill("28.5");
    await addDialog.getByLabel("Notes").fill("Dry before printing");
    await addDialog.getByRole("button", { name: "Create" }).click();
    await expect(addDialog).toBeHidden();

    const createdCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: "Cobalt Test" });
    await expect(createdCard).toHaveCount(1);
    await expect(createdCard).toContainText("E2E Brand");
    await expect(createdCard).toContainText("PETG");
    await expect(createdCard).toContainText("235–255°C");
    await expect(createdCard).toContainText("75°C");
    await expect(page.getByText("9 types in library")).toBeVisible();

    // Persistence check across full reload.
    await page.reload();
    await expect(page.getByText("9 types in library")).toBeVisible();
    await expect(createdCard).toBeVisible();

    // Open filament detail modal and dismiss with Escape.
    await page.getByRole("button", { name: "View Cobalt Test" }).click();
    const detailDialog = page.getByRole("dialog", { name: /Cobalt Test/ });
    await expect(detailDialog).toContainText("E2E Brand");
    await expect(detailDialog).toContainText("235–255°C");
    await page.keyboard.press("Escape");
    await expect(detailDialog).toBeHidden();

    // Edit the filament and verify persisted fields (including price & notes).
    await page.getByRole("button", { name: "Edit Cobalt Test" }).click();
    const editDialog = page.getByRole("dialog", { name: "Edit Filament" });
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByLabel("Default price / kg (€)")).toHaveValue(
      "28.5",
    );
    await expect(editDialog.getByLabel("Notes")).toHaveValue(
      "Dry before printing",
    );
    await editDialog.getByLabel("Color Name").fill("Cobalt Updated");
    await editDialog.getByLabel("Bed °C").fill("80");
    await editDialog.getByRole("button", { name: "Update" }).click();
    await expect(editDialog).toBeHidden();

    const updatedCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: "Cobalt Updated" });
    await expect(updatedCard).toHaveCount(1);
    await expect(updatedCard).toContainText("80°C");

    await page.reload();
    await expect(updatedCard).toBeVisible();
    await expect(updatedCard).toContainText("80°C");

    // Delete: cancel keeps it, confirm removes it permanently.
    await page.getByRole("button", { name: "Delete Cobalt Updated" }).click();
    const alertDialog = page.getByRole("alertdialog");
    await expect(
      alertDialog.getByRole("heading", { name: "Delete Filament?" }),
    ).toBeVisible();
    await alertDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(alertDialog).toBeHidden();
    await expect(updatedCard).toBeVisible();

    await page.getByRole("button", { name: "Delete Cobalt Updated" }).click();
    await expect(alertDialog).toBeVisible();
    await alertDialog.getByRole("button", { name: "Delete" }).click();
    await expect(alertDialog).toBeHidden();
    await expect(updatedCard).toHaveCount(0);

    await page.reload();
    await expect(page.getByText("8 types in library")).toBeVisible();
    await expect(updatedCard).toHaveCount(0);
  });

  test("opens nested spool detail modal from filament modal", async ({
    page,
  }) => {
    await page.goto("/dashboard/filaments");
    await page.getByRole("button", { name: "View Bambu Green" }).click();

    const filamentDialog = page.getByRole("dialog");
    await expect(filamentDialog).toContainText("Bambu Green");
    await expect(filamentDialog).toContainText("Spools (3)");

    await filamentDialog.getByRole("button", { name: /820 g/ }).click();
    const spoolDialog = page.getByRole("dialog", { name: "Spool details" });
    await expect(spoolDialog).toBeVisible();
    await expect(spoolDialog).toContainText("Currently loaded");
    await expect(spoolDialog).toContainText("Active");
    await spoolDialog.locator('[data-slot="dialog-close"]').click();
    await expect(spoolDialog).toBeHidden();

    await page.keyboard.press("Escape");
    await expect(filamentDialog).toBeHidden();
  });
});

test.describe("spools flows", () => {
  test("edits an unknown-weight spool from its detail modal and persists", async ({
    page,
  }) => {
    await page.goto("/dashboard/spools");
    await expect(
      page.getByRole("heading", { name: "Spools", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText("14 spools tracked")).toBeVisible();

    const unknownCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: "Weight unknown" });
    await expect(unknownCard).toHaveCount(1);

    await unknownCard.getByRole("button", { name: /^View / }).click();
    const detailDialog = page.getByRole("dialog", { name: "Spool details" });
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog).toContainText("Unknown");

    await detailDialog.getByRole("button", { name: "Edit" }).click();
    const editDialog = page.getByRole("dialog", { name: "Edit Spool" });
    await expect(editDialog).toBeVisible();
    await editDialog.getByLabel("Remaining (g)").fill("640");
    await editDialog.getByLabel("Notes").fill("Weighed on bench scale");
    await editDialog.getByRole("button", { name: "Update" }).click();
    await expect(editDialog).toBeHidden();

    await expect(
      page.locator('[data-slot="card"]').filter({ hasText: "Weight unknown" }),
    ).toHaveCount(0);
    const updatedCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: "640 g" });
    await expect(updatedCard).toContainText("64%");

    await page.reload();
    await expect(
      page.locator('[data-slot="card"]').filter({ hasText: "Weight unknown" }),
    ).toHaveCount(0);
    await expect(updatedCard).toContainText("640 g");

    await updatedCard.getByRole("button", { name: /^View / }).click();
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog).toContainText("Weighed on bench scale");
    await expect(detailDialog).not.toContainText("Unknown");
    await page.keyboard.press("Escape");
    await expect(detailDialog).toBeHidden();
  });

  test("creates, loads into AMS slot, unloads, and deletes a spool", async ({
    page,
  }) => {
    await page.goto("/dashboard/spools");
    await expect(page.getByText("14 spools tracked")).toBeVisible();

    await page.getByRole("button", { name: "Add Spool" }).click();
    const formDialog = page.getByRole("dialog", { name: "Add Spool" });
    await expect(formDialog).toBeVisible();

    await formDialog.getByLabel("Total Weight (g)").fill("1000");
    await formDialog.getByLabel("Remaining (g)").fill("515");
    await formDialog.getByLabel("Price / kg (€)").fill("21.5");
    await formDialog.getByLabel("Notes").fill("E2E tracked spool");
    await formDialog.getByRole("button", { name: "Create" }).click();
    await expect(formDialog).toBeHidden();

    const spoolCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: "515 g" });
    await expect(spoolCard).toHaveCount(1);
    await expect(spoolCard).toContainText("Stored");
    await expect(spoolCard).toContainText("52%");

    // Load into P1S Garage AMS 1 · Slot 2.
    await spoolCard.getByRole("button", { name: "Load Spool" }).click();
    const loadDialog = page.getByRole("dialog", { name: "Load spool" });
    await expect(loadDialog).toBeVisible();
    await loadDialog.getByLabel("Printer").click();
    await page.getByRole("option", { name: "P1S Garage" }).click();
    await loadDialog.getByLabel("Tray / slot").click();
    await page.getByRole("option", { name: "AMS 1 · Slot 2" }).click();
    await loadDialog.getByRole("button", { name: "Load spool" }).click();
    await expect(loadDialog).toBeHidden();

    await expect(spoolCard).toContainText("Active");
    await expect(spoolCard).toContainText("Loaded on P1S Garage");
    await expect(spoolCard).toContainText("AMS 1 · Slot 2");

    await page.reload();
    await expect(spoolCard).toContainText("Active");
    await expect(spoolCard).toContainText("AMS 1 · Slot 2");

    // Unload from inside the spool detail modal and verify persistence.
    await spoolCard.getByRole("button", { name: /^View / }).click();
    const detailDialog = page.getByRole("dialog", { name: "Spool details" });
    await expect(detailDialog).toContainText("Currently loaded");
    await detailDialog.getByRole("button", { name: "Unload" }).click();
    await expect(detailDialog).toBeHidden();
    await expect(spoolCard).toContainText("Stored");
    await expect(spoolCard).not.toContainText("Loaded on");

    await page.reload();
    await expect(spoolCard).toContainText("Stored");
    await expect(spoolCard).not.toContainText("Loaded on");

    // Delete with AlertDialog cancel then confirm.
    await spoolCard.getByRole("button", { name: /^Delete / }).click();
    const alertDialog = page.getByRole("alertdialog");
    await expect(alertDialog).toBeVisible();
    await alertDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(alertDialog).toBeHidden();
    await expect(spoolCard).toBeVisible();

    await spoolCard.getByRole("button", { name: /^Delete / }).click();
    await expect(alertDialog).toBeVisible();
    await alertDialog.getByRole("button", { name: "Delete" }).click();
    await expect(alertDialog).toBeHidden();
    await expect(spoolCard).toHaveCount(0);

    await page.reload();
    await expect(page.getByText("14 spools tracked")).toBeVisible();
  });
});
