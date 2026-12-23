// What the WebView may load, and what leaves for the system browser.

/** True when `url` is on the hub's own origin. Compares the whole authority:
 *  `http://192.168.1.20:47290@other.site/` starts with the hub's address but
 *  goes to other.site. */
export function isHubUrl(url: string, host: string, port: number): boolean {
  const m = /^http:\/\/([^/?#]*)(?:[/?#]|$)/i.exec(url);
  return !!m && m[1]!.toLowerCase() === `${host}:${port}`.toLowerCase();
}

/** Links the shell hands to the system. Anything else (app schemes, `file:`,
 *  `javascript:`) is ignored: links come from feeds and add-ons. */
export function isExternalLink(url: string): boolean {
  return /^(https?:\/\/|mailto:)/i.test(url);
}

interface LinkSource {
  getInitialURL: () => Promise<string | null>;
  addEventListener: (type: 'url', handler: (e: { url: string }) => void) => { remove: () => void };
}

/** Calls `handle` for the link that started the app and for every link opened
 *  after that, also when it is the same link again (a second scan after
 *  Cancel or a failed pairing). Returns a function that stops it. */
export function onOpenedLink(source: LinkSource, handle: (url: string) => void): () => void {
  let done = false; // stopped, or a newer link already arrived
  const sub = source.addEventListener('url', ({ url }) => { done = true; handle(url); });
  void source.getInitialURL().then((url) => { if (url && !done) handle(url); }, () => {});
  return () => { done = true; sub.remove(); };
}
