import { test, expect } from 'vitest';
import { modelUpgrade } from '../src/lib/model-upgrades';
const make = (id: string) => ({ model: id, id, availabilityNux: { message: 'Try it' } });
test('no downgrade, cross-tier suggestion or stale upgrade prompt even if the older model advertises itself', () => {
  const old = make('gpt-6.1-sol'),
    current = { ...make('gpt-6.3-astra'), upgrade: old.id, isDefault: true };
  const models = [old, make('gpt-6.2-astra'), current, make('gpt-6.4-sol')];
  for (const name of [current.id, '', 'openai/gpt-6.3-astra'])
    expect(modelUpgrade(models, name, [old.id], () => false)).toBeUndefined();
});
test('rank numeric releases within a model line and respect dismissal of the newest', () => {
  const models = ['gpt-6.4-astra', 'gpt-6.10-astra', 'gpt-6.5-astra'].map(make);
  expect(modelUpgrade(models, 'gpt-6.3-astra', [], () => false)?.id).toBe('gpt-6.10-astra');
  expect(modelUpgrade(models, 'gpt-6.3-astra', [], (m) => m === models[1].model)).toBeUndefined();
  expect(modelUpgrade([make('claude-opus-4-8')], 'claude-opus-4-7', [], () => false)?.id).toBe(
    'claude-opus-4-8',
  );
  expect(modelUpgrade(models, 'unknown', [], () => false)).toBeUndefined();
});
