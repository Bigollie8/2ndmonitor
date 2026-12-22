// Who the data on screen comes from: the credit lines on tiles and the list in
// Settings → System → Data sources. What each provider's terms say about it, and
// what is still undecided, is recorded in docs/data-sources.md.

export interface DataSource {
  /** Ids of the rows in networkServices.ts this covers. */
  services: string[];
  provides: string;
  name: string;
  url: string;
  licence?: string;
}

export const DATA_SOURCES: DataSource[] = [
  { services: ['weather', 'geocoding', 'air', 'pollen'], provides: 'Weather, place search, air quality and pollen', name: 'Open-Meteo.com', url: 'https://open-meteo.com/', licence: 'CC BY 4.0' },
  { services: ['air'], provides: 'Air quality forecasts behind Open-Meteo', name: 'Copernicus Climate Change Service', url: 'https://climate.copernicus.eu' },
  { services: ['pollen'], provides: 'Detailed pollen, with your own key', name: 'Google Pollen', url: 'https://developers.google.com/maps/documentation/pollen' },
  { services: ['basemap'], provides: 'Maps', name: 'Esri, HERE, Garmin, © OpenStreetMap contributors', url: 'https://www.esri.com/' },
  { services: ['radar'], provides: 'Rain radar', name: 'RainViewer', url: 'https://www.rainviewer.com/' },
  { services: ['lightning'], provides: 'Lightning strikes', name: 'Blitzortung.org', url: 'https://www.blitzortung.org/', licence: 'CC BY-SA 4.0' },
  { services: ['aircraft'], provides: 'Aircraft', name: 'adsb.lol', url: 'https://www.adsb.lol/', licence: 'ODbL 1.0' },
  { services: ['aircraft'], provides: 'Aircraft, when adsb.lol does not answer', name: 'The OpenSky Network', url: 'https://opensky-network.org/' },
  { services: ['iss'], provides: 'Space station position', name: 'Where the ISS at?', url: 'https://wheretheiss.at/' },
  { services: ['space-weather', 'tides'], provides: 'Aurora, solar flares and tides', name: 'NOAA', url: 'https://www.noaa.gov/' },
  { services: ['space-weather'], provides: 'Pictures of the sun', name: 'NASA/SDO', url: 'https://sdo.gsfc.nasa.gov/' },
  { services: ['markets'], provides: 'Stock and gold prices', name: 'Yahoo Finance', url: 'https://finance.yahoo.com/' },
  { services: ['news'], provides: 'Headlines', name: 'BBC News', url: 'https://www.bbc.co.uk/news' },
  { services: ['news'], provides: 'Headlines', name: 'The Guardian', url: 'https://www.theguardian.com/' },
  { services: ['news'], provides: 'Headlines', name: 'NPR', url: 'https://www.npr.org/' },
  { services: ['news'], provides: 'Headlines', name: 'The New York Times', url: 'https://www.nytimes.com/' },
  { services: ['history'], provides: 'On this day', name: 'Wikipedia', url: 'https://www.wikipedia.org/', licence: 'CC BY-SA 4.0' },
  { services: ['lyrics'], provides: 'Lyrics', name: 'LRCLIB', url: 'https://lrclib.net/' },
  { services: ['spotify'], provides: 'Your queue, search and album covers', name: 'Spotify', url: 'https://www.spotify.com/' },
];

/** Credit shown on the tile itself. */
export interface TileCredit { text: string; url: string }

/** Open-Meteo asks for this wording and a link wherever its data is shown. */
export const OPEN_METEO_CREDIT: TileCredit = { text: 'Weather data by Open-Meteo.com', url: 'https://open-meteo.com/' };
export const RAINVIEWER_CREDIT: TileCredit = { text: 'Radar by RainViewer', url: 'https://www.rainviewer.com/' };
export const BLITZORTUNG_CREDIT: TileCredit = { text: 'Lightning data by Blitzortung.org', url: 'https://www.blitzortung.org/' };
export const ADSB_CREDIT: TileCredit = { text: 'Aircraft from adsb.lol', url: 'https://www.adsb.lol/' };
export const YAHOO_CREDIT: TileCredit = { text: 'Prices from Yahoo Finance', url: 'https://finance.yahoo.com/' };
