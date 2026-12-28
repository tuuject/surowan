/** Invocation and Context detail scenes for `ui-capture-scenes.mjs`. */

/** Opens the newest seeded row of a list page and waits for the field a scene is about. */
async function openFirst(page, list, href, label) {
  await page.goto(list);
  const link = page.locator(`main a[href^="${href}"]`).first();
  await link.waitFor();
  await page.goto(await link.getAttribute('href'));
  await page.getByRole('main').getByText(label).first().waitFor();
}

export const AUDIT_SCENES = [
  {
    id: 'audit-invocation-overview',
    async run(page) {
      await openFirst(page, '/invocations', '/invocations/', /工具注册表哈希|Tool registry hash/);
    },
  },
  {
    id: 'audit-context-detail',
    async run(page) {
      await openFirst(page, '/contexts', '/contexts/', /Prompt 哈希|提示词哈希|prompt hash/i);
    },
  },
];
