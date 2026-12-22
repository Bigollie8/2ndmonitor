import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeQuotes, quoteErrorLabel, type QuoteErrorKind, type StockQuote } from './stocks';

const good = (symbol: string, price: number): StockQuote =>
  ({ symbol, price, prev_close: price, currency: 'USD', short_name: symbol, error: null, error_kind: null });
const bad = (symbol: string, error_kind: QuoteErrorKind, error = error_kind): StockQuote =>
  ({ symbol, price: null, prev_close: null, currency: null, short_name: null, error, error_kind });

test('a total outage throws so the last prices stay up', () => {
  assert.throws(() => mergeQuotes([good('AAPL', 1)], [bad('AAPL', 'offline', 'network: dns'), bad('MSFT', 'offline')]), /dns/);
});

test('a rate limit is what gets reported when it is among the failures', () => {
  assert.throws(() => mergeQuotes([], [bad('AAPL', 'offline'), bad('MSFT', 'rate_limited', 'HTTP 429')]), /429/);
});

test('one failed symbol keeps its last price and is marked stale', () => {
  const out = mergeQuotes([good('AAPL', 100), good('MSFT', 200)], [good('AAPL', 101), bad('MSFT', 'unavailable')]);
  assert.deepEqual(out.map((q) => [q.symbol, q.price, !!q.stale]), [['AAPL', 101, false], ['MSFT', 200, true]]);
});

test('a lone unknown ticker is shown, not treated as an outage', () => {
  const out = mergeQuotes([], [bad('ZZZZNOPE', 'not_found')]);
  assert.equal(quoteErrorLabel(out[0]!.error_kind), 'Unknown ticker');
});

test('a symbol that never had a price shows its own error', () => {
  const out = mergeQuotes([], [good('AAPL', 100), bad('MSFT', 'offline')]);
  assert.equal(out[1]!.price, null);
  assert.equal(quoteErrorLabel(out[1]!.error_kind), 'Offline');
});
