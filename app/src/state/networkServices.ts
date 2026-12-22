// Every online service the app itself can contact. This is the one source for
// Settings → Privacy, for PRIVACY.md (`npm run gen:privacy`) and for what the
// store says about built-in tiles. networkServices.test.ts scans the code and
// fails when a host is missing here, so a new integration needs a row.
import type { BuiltinTileType } from './layout';

export interface NetworkService {
  id: string;
  name: string;
  /** Hosts contacted. `*` stands for a part filled in at run time. */
  hosts: string[];
  purpose: string;
  /** Besides the IP address, which any server you contact sees. */
  sends: string;
  when: string;
  stop: string;
  /** Built-in tiles that use it. */
  tiles?: BuiltinTileType[];
}

const REMOVE_TILE = 'Remove the tile';
const LOCATION = 'The location saved in Settings';

export const NETWORK_SERVICES: NetworkService[] = [
  {
    id: 'weather', name: 'Open-Meteo weather', hosts: ['api.open-meteo.com'],
    purpose: 'Weather and forecast',
    sends: LOCATION,
    when: 'Once you have chosen a city: at launch and every 30 minutes while the app runs, even without a weather tile',
    stop: 'There is no switch yet. Setting a nearby city instead of your own address keeps it approximate',
    tiles: ['clock'],
  },
  {
    id: 'updates', name: 'GitHub', hosts: ['github.com'],
    purpose: 'Checking for a new version, and downloading it if you choose to',
    sends: 'Nothing else',
    when: 'At launch, every 6 hours, and when you press Check in Settings',
    stop: 'There is no switch yet',
  },
  {
    id: 'lyrics', name: 'LRCLIB', hosts: ['lrclib.net'],
    purpose: 'Song lyrics',
    sends: 'Title, artist, album and length of the song. Only for music apps, unless you allow other sources',
    when: 'When the song changes while a lyrics view or the lyrics overlay is on screen, here or on a paired phone. With Spotify connected, also for the next song in your queue. Each song is asked for once and then kept on this PC',
    stop: 'Settings → Privacy → Look up lyrics online',
    tiles: ['viz', 'spotify', 'musicLyrics'],
  },
  {
    id: 'marketplace', name: 'Marketplace', hosts: ['market.basedsecurity.net'],
    purpose: 'The store, community pages, your account and preset backup',
    sends: 'What you open. If you sign in: your account details, and whatever you publish, rate, write or back up',
    when: 'When you open the store, the library or the community pages. Also a minute after launch and once a day, to look for updates to what you installed. While you are signed in, also at launch and once a minute for notifications',
    stop: 'There is no switch for the daily check. For the rest, sign out and leave those pages closed. You can also point the app at your own server in Settings → Marketplace',
  },
  {
    id: 'spotify', name: 'Spotify', hosts: ['accounts.spotify.com', 'api.spotify.com', 'i.scdn.co'],
    purpose: 'Your queue, search, volume and playback controls',
    sends: 'Your Spotify sign-in, your searches and the controls you press',
    when: 'Only after you connect Spotify: every 5 seconds while a tile shows it and music plays, every 30 seconds while paused, and once per song while lyrics are on screen. On a Mac, also the album cover of each song you play in the Spotify app, connected or not',
    stop: 'Sign out on the Up next tab. On a Mac, turning Spotify off for this app under System Settings > Privacy & Security > Automation stops the covers',
    tiles: ['spotify', 'musicPlayer', 'musicQueue'],
  },
  {
    id: 'discord', name: 'Discord', hosts: ['discord.com', 'cdn.discordapp.com'],
    purpose: 'Your servers, voice calls and notifications. Optionally, showing your music on your profile',
    sends: 'Your Discord sign-in. If you say yes to Rich Presence: the song you are playing, which other people can then see',
    when: 'Only after you connect Discord: when the tile opens, and every half hour while the app runs',
    stop: 'Sign out on the Discord tile. Rich Presence has its own switch in Settings → System',
    tiles: ['discord'],
  },
  {
    id: 'geocoding', name: 'Open-Meteo place search', hosts: ['geocoding-api.open-meteo.com'],
    purpose: 'Finding your city when you set a location',
    sends: 'The place name you type',
    when: 'While you search for a location',
    stop: 'Leave the location as it is',
  },
  {
    id: 'air', name: 'Open-Meteo air quality', hosts: ['air-quality-api.open-meteo.com'],
    purpose: 'Air quality, UV, pollen and smoke',
    sends: LOCATION,
    when: 'Every 15 to 30 minutes while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['airQuality', 'pollen'],
  },
  {
    id: 'pollen', name: 'Google Pollen', hosts: ['pollen.googleapis.com'],
    purpose: 'Detailed pollen forecast',
    sends: `${LOCATION} and your own Google API key`,
    when: 'Every 30 minutes while the tile is on screen, only if you add a key',
    stop: 'Remove the key or the tile', tiles: ['pollen'],
  },
  {
    id: 'basemap', name: 'Esri maps', hosts: ['services.arcgisonline.com'],
    purpose: 'The map behind radar, aircraft, lightning and ISS tiles',
    sends: 'The map area on screen, which is centred on your saved location for all but the ISS',
    when: 'While one of those tiles is on screen',
    stop: REMOVE_TILE, tiles: ['weatherRadar', 'aircraft', 'lightning', 'iss'],
  },
  {
    id: 'radar', name: 'RainViewer', hosts: ['api.rainviewer.com', 'tilecache.rainviewer.com'],
    purpose: 'Rain radar',
    sends: 'The map area on screen',
    when: 'Every 5 minutes while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['weatherRadar'],
  },
  {
    id: 'aircraft', name: 'adsb.lol, with OpenSky Network as backup', hosts: ['api.adsb.lol', 'opensky-network.org'],
    purpose: 'Aircraft near you',
    sends: LOCATION,
    when: 'Every 5 minutes while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['aircraft'],
  },
  {
    id: 'lightning', name: 'Blitzortung', hosts: ['ws*.blitzortung.org'],
    purpose: 'Live lightning strikes. Distance to you is worked out on this PC',
    sends: 'Nothing else',
    when: 'Connected while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['lightning'],
  },
  {
    id: 'space-weather', name: 'NOAA and NASA', hosts: ['services.swpc.noaa.gov', 'sdo.gsfc.nasa.gov'],
    purpose: 'Aurora index, solar flares and the picture of the sun',
    sends: 'Nothing else',
    when: 'Every 5 to 10 minutes while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['aurora', 'solarFlare'],
  },
  {
    id: 'tides', name: 'NOAA tides', hosts: ['api.tidesandcurrents.noaa.gov'],
    purpose: 'Tide times',
    sends: 'The station number you chose. Which stations are near you is worked out on this PC',
    when: 'Every 30 minutes while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['tides'],
  },
  {
    id: 'iss', name: 'Where the ISS at?', hosts: ['api.wheretheiss.at'],
    purpose: 'Position of the space station',
    sends: 'Nothing else',
    when: 'Every 15 seconds while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['iss'],
  },
  {
    id: 'markets', name: 'Yahoo Finance', hosts: ['query1.finance.yahoo.com'],
    purpose: 'Stock and gold prices',
    sends: 'The symbols on your watchlist',
    when: 'Every minute while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['stocks', 'gold'],
  },
  {
    id: 'news', name: 'BBC, The Guardian, NPR and The New York Times',
    hosts: ['feeds.bbci.co.uk', 'www.theguardian.com', 'feeds.npr.org', 'rss.nytimes.com'],
    purpose: 'Headlines',
    sends: 'The news category you chose',
    when: 'Every 10 minutes while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['news'],
  },
  {
    id: 'history', name: 'Wikimedia', hosts: ['api.wikimedia.org'],
    purpose: 'On this day in history',
    sends: 'Today’s date',
    when: 'Every 6 hours while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['onThisDay'],
  },
  {
    id: 'twitch', name: 'Twitch chat', hosts: ['irc-ws.chat.twitch.tv'],
    purpose: 'Reading a channel’s chat',
    sends: 'The channel name. You are connected as an anonymous guest',
    when: 'Connected while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['streamChat'],
  },
  {
    id: 'home-assistant', name: 'Your Home Assistant', hosts: [],
    purpose: 'Smart home controls and energy readings',
    sends: 'Your access token and the controls you press, to the address you entered and nowhere else',
    when: 'Every 10 to 15 seconds while the tile is on screen',
    stop: REMOVE_TILE, tiles: ['homeAssistant', 'energy'],
  },
  {
    id: 'browser', name: 'Streaming browser',
    hosts: [
      'www.youtube.com', 'www.netflix.com', 'www.twitch.tv', 'open.spotify.com', 'music.youtube.com',
      'music.apple.com', 'www.disneyplus.com', 'www.hulu.com', 'www.max.com', 'www.primevideo.com', 'app.plex.tv',
    ],
    purpose: 'Watching the sites you open on the visualizer tile',
    sends: 'What any browser would send to the site you open',
    when: 'When you open a bookmark',
    stop: 'Turn off streaming bookmarks in Settings → System', tiles: ['viz'],
  },
  {
    id: 'bundles', name: 'Tiles you install', hosts: [],
    purpose: 'Whatever the tile is for',
    sends: 'Depends on the tile. It can only reach the addresses listed on its store page, which you see before installing',
    when: 'While the tile is on screen',
    stop: 'Remove the tile',
  },
];

/** What a built-in tile contacts, by name. Empty: nothing online. */
export function servicesForTile(id: string): string[] {
  return NETWORK_SERVICES.filter((s) => (s.tiles as string[] | undefined)?.includes(id)).map((s) => s.name);
}

const cell = (s: string) => s.replace(/\|/g, '\\|');

/** The text of PRIVACY.md. */
export function renderPrivacyDoc(): string {
  const rows = NETWORK_SERVICES.map((s) =>
    `| ${[
      s.name + (s.hosts.length ? `<br>${s.hosts.map((h) => `\`${h}\``).join('<br>')}` : ''),
      s.purpose, s.sends, s.when, s.stop,
    ].map(cell).join(' | ')} |`);
  return `<!-- Generated by \`npm run gen:privacy\` (in app/) from app/src/state/networkServices.ts. Do not edit by hand. -->

# Privacy

Second-Monitor Hub has no analytics, no advertising and no crash reporting. It does contact
online services to do its job. This page lists every one of them, what it sends, and how to stop it.
The same list is in the app under Settings → Privacy.

Any server you contact sees your IP address. The "Also sends" column is what goes out besides that.

| Service | What for | Also sends | When | How to stop it |
|---|---|---|---|---|
${rows.join('\n')}

## What stays on your computer

- Layouts, profiles, todos and settings are plain files in the app's data folder.
- Spotify, Discord and marketplace sign-ins, and any API keys you enter, are encrypted: with your
  Windows account on Windows, in the Keychain on macOS. They are sent only to the service they belong to.
- Audio is analysed on your computer to draw the visualizer. It is not recorded or sent anywhere.
- Lyrics that were looked up are kept in the app's data folder. You can delete them under Settings → Privacy.
- The crash log is a local file. It leaves your computer only if you attach it to a bug report yourself.
- A paired phone talks to your computer directly.

## Your marketplace account

An account is optional. If you create one, the marketplace server stores your account details and what
you publish, rate, write or back up there. The official server is run by the developer of this app.

## Questions

Open an issue in this repository.
`;
}
