import { isTauri } from './tauri';

export interface StockQuote {
  symbol: string;
  price: number | null;
  prev_close: number | null;
  currency: string | null;
  short_name: string | null;
  error: string | null;
  /** What went wrong, from market.rs. Null/absent when the quote is good. */
  error_kind?: QuoteErrorKind | null;
  /** The last good quote, kept because this refresh failed. */
  stale?: boolean;
}

export type QuoteErrorKind = 'not_found' | 'rate_limited' | 'offline' | 'unavailable';

/** Short copy for the price column; the raw error goes in the tooltip. */
export function quoteErrorLabel(kind: QuoteErrorKind | null | undefined): string {
  switch (kind) {
    case 'not_found': return 'Unknown ticker';
    case 'rate_limited': return 'Rate limited';
    case 'offline': return 'Offline';
    default: return 'Unavailable';
  }
}

/** Fold a refresh into the quotes already on screen. A symbol whose refresh
 *  failed for a passing reason keeps its last price, marked stale; an unknown
 *  ticker is reported as such. Throws when nothing at all came back for a
 *  passing reason, so usePoll keeps the old list and backs off. A watchlist of
 *  one mistyped ticker is not that case: its message must show. */
export function mergeQuotes(prev: readonly StockQuote[], next: StockQuote[]): StockQuote[] {
  const passing = (q: StockQuote) => !!q.error && q.error_kind !== 'not_found';
  if (next.length > 0 && next.every(passing)) {
    const limited = next.find((q) => q.error_kind === 'rate_limited');
    throw new Error((limited ?? next[0]!).error!);
  }
  return next.map((q) => {
    if (!passing(q)) return q;
    const last = prev.find((p) => p.symbol === q.symbol && p.price != null);
    return last ? { ...last, stale: true } : q;
  });
}

/** Fetch a batch of quotes via the Rust-side Yahoo proxy. Returns an empty
 *  array when not in Tauri (no graceful browser fallback — Yahoo's CORS rules
 *  block direct browser calls anyway). Throws when the call itself fails;
 *  per-symbol failures arrive inside each quote (see `mergeQuotes`). */
export async function fetchStockQuotes(symbols: string[]): Promise<StockQuote[]> {
  if (!isTauri) return [];
  if (symbols.length === 0) return [];
  const { invoke } = await import('@tauri-apps/api/core');
  return await invoke<StockQuote[]>('fetch_stock_quotes', { symbols });
}

export interface StocksConfig {
  /** User's watchlist. Order is preserved in the tile. */
  symbols: string[];
}

export const DEFAULT_STOCKS_CONFIG: StocksConfig = {
  symbols: ['AAPL', 'MSFT', 'GOOGL', 'NVDA'],
};

export function parseStocksConfig(raw: unknown): StocksConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_STOCKS_CONFIG;
  const c = raw as Record<string, unknown>;
  if (!Array.isArray(c.symbols)) return DEFAULT_STOCKS_CONFIG;
  const symbols: string[] = [];
  for (const s of c.symbols) {
    if (typeof s !== 'string') continue;
    const trimmed = s.trim().toUpperCase();
    if (trimmed && trimmed.length <= 16 && symbols.length < 25) {
      symbols.push(trimmed);
    }
  }
  return { symbols: symbols.length > 0 ? symbols : DEFAULT_STOCKS_CONFIG.symbols };
}
