import { expect, test } from "@playwright/test";
import { signIn } from "./screenshots-helpers";

test("an app template can drop its servers and target a linked standalone machine", async ({ page }) => {
  await signIn(page);
  const origin = new URL(page.url()).origin;
  const created = await page.request.post("/api/templates", {
    headers: { Origin: origin },
    data: {
      name: `Template cible existante ${Date.now()}`,
      clusterName: "Ancien cluster",
      servers: [{ name: "Ancien serveur", controlPlane: true }],
      applications: [{ name: "Site", sourceKind: "image", source: "nginx:stable", replicas: 1 }],
    },
  });
  expect(created.ok()).toBeTruthy();
  const template = await created.json();

  await page.goto(`/templates/${template.id}`);
  await page.getByRole("button", { name: "Retirer tous les serveurs" }).click();
  await expect(page.getByText("Choisissez le cluster ou le serveur seul au moment du déploiement.")).toBeVisible();
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/templates/${template.id}`)).json()).body.servers?.length ?? 0).toBe(0);

  await page.route("**/api/servers", (route) => route.fulfill({ json: [{ id: "solo-1", name: "Serveur déjà lié", status: "linked" }] }));
  let launch: Record<string, unknown> | null = null;
  await page.route(`**/api/templates/${template.id}/runs`, async (route) => {
    launch = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { id: "run-1", status: "running", steps: [] } });
  });
  await page.goto(`/templates/${template.id}/deploy`);
  const destination = page.getByLabel("Cible du déploiement");
  await expect(destination.getByRole("option", { name: "Machine seule · Serveur déjà lié" })).toBeAttached();
  await expect(destination.getByRole("option", { name: /Créer un nouveau cluster/ })).toHaveCount(0);
  await destination.selectOption("server:solo-1");
  await page.getByRole("button", { name: "Déployer" }).click();
  await expect(page.getByText("Machine seule Serveur déjà lié")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Déployer" }).click();
  await expect.poll(() => launch).toMatchObject({ targetServerId: "solo-1", targetClusterId: "", servers: [], clusterName: "" });
  await page.request.delete(`/api/templates/${template.id}`, { headers: { Origin: origin } });
});

test("a standalone target explains why multiple app copies need a cluster", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/templates/copies", (route) => route.fulfill({ json: {
    id: "copies", name: "Plusieurs copies", createdAt: "2026-12-01T00:00:00Z",
    body: { applications: [{ name: "Site", sourceKind: "image", source: "nginx:stable", replicas: 2 }] },
  } }));
  await page.route("**/api/clusters", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/servers", (route) => route.fulfill({ json: [{ id: "solo-1", name: "Solo", status: "linked" }] }));
  await page.goto("/templates/copies/deploy");
  await page.getByLabel("Cible du déploiement").selectOption("server:solo-1");
  await expect(page.getByText("Une application avec plusieurs copies demande un cluster.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Déployer" })).toBeDisabled();
});
