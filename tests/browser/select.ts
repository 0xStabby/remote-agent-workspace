import type { Locator } from '@playwright/test';
// Exercise the same visible combobox and option click used by a person.
export async function selectOption(trigger: Locator, choice: string | { label: string }) {
  trigger = trigger.and(trigger.page().getByRole('combobox', { includeHidden: true }));
  if (!(await trigger.isVisible())) {
    const composer = trigger.locator('xpath=ancestor::form[contains(@class,"composer")]');
    if (await composer.count())
      await composer.getByRole('button', { name: 'Conversation controls', exact: true }).click();
  }
  await trigger.click();
  const id = await trigger.getAttribute('aria-controls');
  if (!id) throw Error('Select did not open');
  const list = trigger.page().locator('[id=' + JSON.stringify(id) + ']');

  if (typeof choice === 'string') {
    const options = list.getByRole('option');
    for (let i = 0; i < (await options.count()); i++) {
      if ((await options.nth(i).getAttribute('data-value')) === choice) {
        await options.nth(i).click();
        return;
      }
    }
    throw Error('Option not found: ' + choice);
  }
  await list.getByRole('option', { name: choice.label, exact: true }).click();
}
