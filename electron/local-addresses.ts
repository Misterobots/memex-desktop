/** This machine's own addresses (its LAN IPs count as local: they are this box). Main process only.
 * "os" is loaded on first use so modules that import this stay loadable where it is unavailable. */
export async function localAddresses(): Promise<string[]> {
  const { networkInterfaces } = await import("os");
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) out.add(entry.address.toLowerCase());
  }
  return [...out];
}
