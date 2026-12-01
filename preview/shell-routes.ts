// Which shell answers a request of the preview origin's service worker. Each shell is one embedded
// preview, holding the port to the Canvas page that has the site's bytes. Several can share one
// subdomain: an Asset shown in a card and in the preview dialog, or in two tabs of one browser.
//
// Every shell of a subdomain serves the same Asset, so any live shell gives the right bytes; the
// routes only keep each document with the shell that first served it, so a shell that goes away
// takes nothing but its own documents with it. A document whose shell cannot be told, such as a
// frame's first load, which carries no initiating client, goes to any live shell, which then keeps
// it. The worker may be stopped between requests and lose these routes, and the same rule then
// recovers them.

export class ShellRoutes {
  /** Document or worker client → the shell that serves it. */
  private readonly owners = new Map<string, string>()

  /** The shells to ask, in order: the one that serves this client, then every other. */
  candidates(client: string, shells: readonly string[]): string[] {
    const owner = shells.includes(client) ? client : this.owners.get(client)
    return owner && shells.includes(owner)
      ? [owner, ...shells.filter((shell) => shell !== owner)]
      : [...shells]
  }

  /** The shell answered for this client, which keeps to it from now on. */
  bind(client: string, shell: string) {
    if (client && client !== shell) this.owners.set(client, shell)
  }

  /** Forgets clients that are gone, and those whose shell is. */
  prune(live: ReadonlySet<string>) {
    for (const [client, shell] of this.owners)
      if (!live.has(client) || !live.has(shell)) this.owners.delete(client)
  }
}
