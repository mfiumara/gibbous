// Routing policy is provider-based, never inferred from a model's name or vendor prefix.
export const isAllowedModelProvider = (provider?: string) => provider !== 'nous';
export const NOUS_ROUTE_ERROR = 'Nous Portal is not supported in Gibbous. Choose a model from another provider in the model picker before sending.';

export function assertModelProvider(provider?: string): void {
  if (!isAllowedModelProvider(provider)) throw new Error(NOUS_ROUTE_ERROR);
}

export interface ModelRoute { model?: string; provider?: string }

// Session info includes a pending picker selection; the catalog can still describe the old live agent.
export async function assertPromptRoute(provider: string | undefined, loadRoute: () => Promise<ModelRoute>): Promise<void> {
  assertModelProvider(provider ?? (await loadRoute()).provider);
}

export const TYPED_MODEL_ERROR = 'Use the model picker to choose a model and provider; typed /model commands are not supported in Gibbous.';
export function assertTypedSlashCommand(command: string): void {
  if (/^\/model(?:\s|$)/i.test(command.trim())) throw new Error(TYPED_MODEL_ERROR);
}
// Match new-thread precedence, but keep each model/provider pair atomic. Never choose a replacement route.
export function newThreadModel(draft: ModelRoute, settings: ModelRoute, backend: ModelRoute): Required<ModelRoute> {
  const route = draft.model || draft.provider ? draft : settings.model || settings.provider ? settings : backend;
  assertModelProvider(route.provider);
  if (!route.model || !route.provider) throw new Error('Choose a model and provider in the model picker before sending.');
  return { model: route.model, provider: route.provider };
}

export function usableModelProviders<T extends { slug: string; authenticated?: boolean | null; models?: string[] | null }>(providers: T[]): T[] {
  return providers.filter(p => isAllowedModelProvider(p.slug) && p.authenticated !== false && p.models?.length);
}
