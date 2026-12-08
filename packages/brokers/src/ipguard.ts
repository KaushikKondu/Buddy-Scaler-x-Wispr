/** Checks that the machine's public IPv4 matches a static IP registered with Kite. Live orders require "match". */
export class IpGuard {
  private cached: { ip: string; at: number } | undefined;
  constructor(private registered: string[], private fetchIp: () => Promise<string> = defaultFetchIp) {}

  /** The static IPs registered with the broker (from settings or the user's broker connection). */
  setRegistered(ips: string[]) { this.registered = ips; }
  get registeredIps() { return [...this.registered]; }

  async check(force = false): Promise<{ status: "not configured" | "match" | "mismatch" | "unknown"; ip?: string }> {
    if (this.registered.length === 0) return { status: "not configured" };
    try {
      if (force || !this.cached || Date.now() - this.cached.at > 60_000) this.cached = { ip: await this.fetchIp(), at: Date.now() };
      return { status: this.registered.includes(this.cached.ip) ? "match" : "mismatch", ip: this.cached.ip };
    } catch {
      return { status: "unknown" };
    }
  }
}

async function defaultFetchIp(): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    const res = await fetch("https://api.ipify.org", { signal: ctrl.signal }); // IPv4-only endpoint
    return (await res.text()).trim();
  } finally { clearTimeout(timer); }
}
