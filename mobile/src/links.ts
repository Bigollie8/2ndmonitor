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
