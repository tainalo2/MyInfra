import { expect, test } from "@playwright/test";
import { signIn } from "./screenshots-helpers";

test("assistant settings stay usable without configured key storage", async ({ page }) => {
  await signIn(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/assistant/status", (route) => route.fulfill({ json: { enabled: false, providers: [], models: {}, assistant_unavailable: true } }));
  await page.route("**/api/assistant/providers", (route) => route.fulfill({ json: [] }));
  await page.goto("/assistant-ia");
  await expect(page.getByText("Claude", { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a template with a cluster name can target an existing cluster", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/templates/demo", (route) => route.fulfill({ json: {
    id: "demo", name: "Démo", createdAt: "2026-11-01T00:00:00Z",
    body: { clusterName: "nouveau", servers: [], applications: [{ name: "web", sourceKind: "image", source: "nginx:stable", services: [] }] },
  } }));
  await page.route("**/api/clusters", (route) => route.fulfill({ json: [{ id: "existing", name: "Cluster actuel", origin: "created" }] }));
  await page.goto("/templates/demo/deploy");
  const cluster = page.getByLabel("Cluster", { exact: true });
  await expect(cluster).toHaveValue("__new__");
  await cluster.selectOption("existing");
  await expect(page.getByLabel("Cluster créé")).toHaveCount(0);
  await page.getByRole("button", { name: "Déployer" }).first().click();
  const request = page.waitForRequest((req) => req.url().endsWith("/api/templates/demo/runs") && req.method() === "POST");
  await page.getByRole("dialog").getByRole("button", { name: "Déployer" }).click();
  const body = (await request).postDataJSON();
  expect(body.targetClusterId).toBe("existing");
  expect(body.clusterName).toBe("");
});
