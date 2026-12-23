import { expect, test } from "@playwright/test";
import { loginAs } from "./helpers";

// Pengaturan > Integrasi di mode demo: tanpa basis data, form koneksi tidak ditawarkan.
test("Pengaturan demo: panel koneksi menjelaskan bahwa koneksi tidak disimpan", async ({ page }) => {
  await loginAs(page, "Pemilik");
  await page.goto("/pengaturan");
  const panel = page.getByRole("region", { name: "Koneksi Scalev dan Meta" });
  await expect(panel).toContainText("Mode demo tidak menyimpan koneksi");
  await expect(panel.getByRole("textbox")).toHaveCount(0);
});
