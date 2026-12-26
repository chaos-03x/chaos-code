export function environmentSupportsBots(
  capabilities: { readonly bots?: boolean } | null | undefined,
): boolean {
  return capabilities?.bots === true;
}

export function filterBotCapableEnvironments<
  T extends { readonly capabilities?: { readonly bots?: boolean } | null | undefined },
>(envs: readonly T[]): readonly T[] {
  return envs.filter((env) => environmentSupportsBots(env.capabilities));
}
