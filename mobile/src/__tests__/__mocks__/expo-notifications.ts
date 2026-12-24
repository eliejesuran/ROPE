/** Mock de expo-notifications : retient les pastilles demandées. */
export const __badges: number[] = [];

export async function setBadgeCountAsync(count: number): Promise<boolean> {
  __badges.push(count);
  return true;
}
