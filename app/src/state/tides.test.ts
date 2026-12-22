import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatTideHeight, parseTidesConfig, tideErrorLine } from './tides';

test('a station without predictions reads differently from NOAA being down', () => {
  assert.match(tideErrorLine('No Predictions data was found. Please make sure the Datum input is valid.'), /Try another one/);
  assert.match(tideErrorLine('network: Dns Failed'), /reach NOAA/);
  assert.match(tideErrorLine('fetch failed'), /reach NOAA/);
});

test('tide heights convert to metres and older configs stay in feet', () => {
  assert.equal(parseTidesConfig({ stationId: '8443970' }).unit, 'ft');
  assert.equal(parseTidesConfig({ stationId: '8443970', unit: 'm' }).unit, 'm');
  assert.equal(formatTideHeight(10, 'm'), '3.0 m');
  assert.equal(formatTideHeight(-1.3, 'ft'), '-1.3 ft');
});
