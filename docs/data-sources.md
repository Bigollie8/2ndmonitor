# Data sources and their terms

Internal record for the 1.0 release: what each provider allows, the credit it asks for, and what
happens if it stops working. Credits shown to users come from `app/src/state/dataSources.ts`; a test
checks that every host in `networkServices.ts` that supplies data is listed here.

Terms were read on 2026-12-22 unless the table says "not read". This is an engineer's reading, not legal
advice. **Someone responsible for the release should confirm the open items below.** The app is free
and has no ads today; adding either a price or ads changes several answers.

## Needs a decision before 1.0

1. **Yahoo Finance.** The general terms forbid automated access without permission, commercial use, and
   use of the data to build an application or widget. There is no public licence for the chart endpoint.
   Replace it with a licensed provider or a key the user supplies.
2. **Blitzortung.** Raw data is for project participants or people they have allowed, applications must
   fetch it from a server of their own rather than Blitzortung's, and the project must not serve
   commercial interests. The app connects directly to their servers. Ask for permission, or remove
   the tile.
3. **Spotify.** The developer policy forbids commercial use for streaming apps and says not to
   synchronise recordings with visual media. Beat-synchronised visualizers that use Spotify's track
   analysis need checking against that, and Spotify content must carry Spotify's own mark.
4. **RainViewer.** Personal and educational use only; anything commercial is by arrangement.
5. **Open-Meteo.** The free service is for non-commercial use: no subscriptions and no ads. Fine for the
   free app. If the app is sold or carries ads, buy a plan and put a small caching proxy in front.
6. **News feeds, Esri and OpenSky.** Terms could not be fetched. Read them by hand.

## Record

| Service | Hosts | Commercial use | Credit required | If it stops |
|---|---|---|---|---|
| Open-Meteo weather, place search, air quality, pollen ([terms](https://open-meteo.com/en/terms), [licence](https://open-meteo.com/en/licence)) | `api.open-meteo.com`, `geocoding-api.open-meteo.com`, `air-quality-api.open-meteo.com` | No, on the free service. Under 10,000 calls a day per IP | Data is CC BY 4.0. A link next to the data: "Weather data by Open-Meteo.com". Shown on the tiles | No fallback. Tiles keep the last data and mark it old |
| Google Pollen ([terms](https://cloud.google.com/maps-platform/terms), not read) | `pollen.googleapis.com` | Under the user's own key and agreement | Google label in the tile header | Open-Meteo pollen, Europe only |
| Esri dark gray basemap ([attribution](https://developers.arcgis.com/documentation/esri-and-data-attribution/), page did not load) | `services.arcgisonline.com` | Not confirmed, including whether keyless use is allowed | "Powered by Esri" and the map's own copyright text. Always visible on maps | No fallback. Map tiles draw their data on a dark background |
| RainViewer ([API page](https://www.rainviewer.com/api.html)) | `api.rainviewer.com`, `tilecache.rainviewer.com` | Personal and educational only | Mention with a link. Shown on the radar tile | No fallback |
| Blitzortung ([contact and rules](https://www.blitzortung.org/en/contact.php)) | `ws*.blitzortung.org` | No | CC BY-SA 4.0, source clearly identified. Shown on the lightning tile | No fallback |
| adsb.lol ([API](https://www.adsb.lol/docs/open-data/api/)) | `api.adsb.lol` | Not addressed. 500 requests a day per IP without a key; the tile makes at most 288 | ODbL 1.0. Shown on the aircraft tile | OpenSky |
| OpenSky Network ([terms](https://opensky-network.org/about/terms-of-use), refused the request) | `opensky-network.org` | Not confirmed | In Settings | None beyond adsb.lol |
| Where the ISS at? ([developer page](https://wheretheiss.at/w/developer)) | `api.wheretheiss.at` | Not addressed. About one request a second allowed; the tile makes four a minute | None stated. In Settings | No fallback |
| NOAA space weather and tides (not read; US government data) | `services.swpc.noaa.gov`, `api.tidesandcurrents.noaa.gov` | Not confirmed | In Settings | No fallback |
| NASA SDO (not read; US government data) | `sdo.gsfc.nasa.gov` | Not confirmed | In Settings | No fallback |
| Yahoo Finance ([terms](https://legal.yahoo.com/us/en/yahoo/terms/otos/index.html)) | `query1.finance.yahoo.com` | No, and automated access is not allowed either | Shown on the stocks and gold tiles | No fallback |
| BBC, The Guardian, NPR, The New York Times (not read) | `feeds.bbci.co.uk`, `www.theguardian.com`, `feeds.npr.org`, `rss.nytimes.com` | Not confirmed | Each headline names its publisher and links to the article | The other feeds in the same category |
| Wikimedia (not read; Wikipedia text is CC BY-SA 4.0) | `api.wikimedia.org` | Allowed by the licence | In Settings | No fallback |
| LRCLIB ([docs](https://lrclib.net/docs.txt)) | `lrclib.net` | Not addressed; "openly accessible to all users and applications". About 90 requests a minute, and `Retry-After` must be honoured. The words themselves belong to their publishers | Client must identify itself in the User-Agent with a name, version and a homepage or contact; the app sends no homepage yet. In Settings | Answers kept on disk |
| Spotify ([policy](https://developer.spotify.com/policy)) | `accounts.spotify.com`, `api.spotify.com`, `i.scdn.co` | See above. Each user brings their own developer app | Content must be attributed with the Spotify marks | Playback controls and titles come from the system media session |
