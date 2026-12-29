import { z } from 'zod';
const id = z.string().min(1).max(200);
const choice = z.object({ value: id, name: z.string().max(300) });
const options = z.array(z.union([choice, z.object({ options: z.array(choice) })]));
export function acpModels(result: any) {
  const config =
    Array.isArray(result?.configOptions) &&
    result.configOptions.find((c: any) => c?.type === 'select' && c.category === 'model');
  const parsed = z.object({ id, currentValue: id, options }).safeParse(config);
  if (parsed.success) {
    const { id: configId, currentValue, options } = parsed.data;
    return {
      configId,
      current: currentValue,
      list: options
        .flatMap((o) => ('options' in o ? o.options : [o]))
        .map((o) => ({ model: o.value, id: o.value, displayName: o.name })),
    };
  }
  const legacy = z
    .object({
      currentModelId: id,
      availableModels: z.array(z.object({ modelId: id, name: z.string().max(300) })),
    })
    .safeParse(result?.models);
  if (legacy.success)
    return {
      configId: undefined,
      current: legacy.data.currentModelId,
      list: legacy.data.availableModels.map((m) => ({
        id: m.modelId,
        model: m.modelId,
        displayName: m.name,
      })),
    };
}
