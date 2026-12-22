// Hub Remote: pairs with Second-Monitor Hub on a PC and shows that PC's hub
// UI full screen, with this phone's own layout. The UI itself is served by
// the PC (see 2ndmonitor/app/src-tauri/src/phone); this app is the shell:
// pairing, key storage, host selection, keep-awake.
import './src/prng';
import { StatusBar } from 'expo-status-bar';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useKeepAwake } from 'expo-keep-awake';
import * as Linking from 'expo-linking';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, AppState, BackHandler, FlatList, Platform, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { injectedConfig, mergeHosts, openingHost, pair, pairedBefore, parsePairLink, pickHost, probe, provesItself, replacedBy, type Hub, type PairPayload } from './src/pairing';
import { isTailscale, LinkFollower } from './src/follow';
import { isExternalLink, isHubUrl, onOpenedLink } from './src/links';
import { addHub, hubKey, loadHubs, removeHub, updateHub } from './src/store';

const ACCENT = '#f59e0b';
const BG = '#0b0c10';

type Screen = { name: 'list' } | { name: 'pair'; payload?: PairPayload } | { name: 'hub'; hub: Hub };

export default function App() {
  const [hubs, setHubs] = useState<Hub[] | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: 'list' });

  useEffect(() => { void loadHubs().then(setHubs); }, []);

  // A pairing link opened from the system camera, or from any web page or
  // message, so it asks first. Scanning or pasting inside the app does not:
  // there the person already chose to pair.
  useEffect(() => onOpenedLink(Linking, (url) => {
    const p = parsePairLink(url);
    if (!p) return;
    Alert.alert(
      `Pair with ${p.n.slice(0, 40)}?`,
      `At ${p.h.slice(0, 4).join(', ') || 'an unknown address'}. Only continue if you just opened this pairing code on your own PC.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Pair', onPress: () => setScreen({ name: 'pair', payload: p }) },
      ],
    );
  }), []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen.name === 'list') return false;
      setScreen({ name: 'list' });
      return true;
    });
    return () => sub.remove();
  }, [screen.name]);

  const onPaired = useCallback(async (hub: Hub, key: string) => {
    const { same, maybe } = replacedBy(await loadHubs(), hub);
    const replaceMaybe = maybe.length > 0 && await new Promise<boolean>((resolve) => Alert.alert(
      `Is this the same ${hub.hubName}?`,
      `This phone already has a PC called ${hub.hubName}. Replace it if this is the same PC. If you are not sure, keep both.`,
      [
        { text: 'Keep both', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Replace', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: false },
    ));
    setHubs(await addHub(hub, key, replaceMaybe ? [...same, ...maybe] : same));
    setScreen({ name: 'hub', hub });
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" hidden={screen.name === 'hub'} />
      {screen.name === 'hub' ? (
        <HubScreen
          hub={screen.hub}
          onSaved={setHubs}
          onPair={() => setScreen({ name: 'pair' })}
          onExit={() => setScreen({ name: 'list' })}
          onUnpaired={async () => {
            setHubs(await removeHub(screen.hub.deviceId));
            setScreen({ name: 'list' });
          }}
        />
      ) : (
        <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
          {screen.name === 'pair' ? (
            <PairScreen initial={screen.payload} onPaired={onPaired} onCancel={() => setScreen({ name: 'list' })} />
          ) : (
            <ListScreen
              hubs={hubs}
              onOpen={(hub) => setScreen({ name: 'hub', hub })}
              onPair={() => setScreen({ name: 'pair' })}
              onRemove={(hub) => Alert.alert(`Forget ${hub.hubName}?`, 'You can pair again any time. To remove this phone from the PC as well, use Settings → Phone on the PC.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Forget', style: 'destructive', onPress: async () => setHubs(await removeHub(hub.deviceId)) },
              ])}
            />
          )}
        </SafeAreaView>
      )}
    </SafeAreaProvider>
  );
}

function ListScreen({ hubs, onOpen, onPair, onRemove }: {
  hubs: Hub[] | null; onOpen: (h: Hub) => void; onPair: () => void; onRemove: (h: Hub) => void;
}) {
  return (
    <View style={styles.page}>
      <View style={styles.brandRow}>
        <View style={styles.logo} />
        <Text style={styles.title}>Hub Remote</Text>
      </View>
      {hubs === null ? <ActivityIndicator color={ACCENT} /> : hubs.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.h2}>Your own screen of tiles, on your phone.</Text>
          <Text style={styles.body}>
            On your PC, open Second-Monitor Hub → Settings → Phone, turn on “Allow phones to connect” and press
            “Pair a phone…”. Then scan the code here.
          </Text>
        </View>
      ) : (
        <FlatList
          data={hubs}
          keyExtractor={(h) => h.deviceId}
          contentContainerStyle={{ gap: 10, paddingVertical: 8 }}
          renderItem={({ item }) => (
            <Pressable style={styles.card} onPress={() => onOpen(item)} onLongPress={() => onRemove(item)}>
              <View style={[styles.dot, { backgroundColor: ACCENT }]} />
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>{item.hubName}</Text>
                <Text style={styles.cardSub}>{routeOf(item)} · hold to forget</Text>
              </View>
              <Text style={styles.chev}>›</Text>
            </Pressable>
          )}
        />
      )}
      <Pressable style={styles.primary} onPress={onPair}>
        <Text style={styles.primaryText}>Pair a PC</Text>
      </Pressable>
    </View>
  );
}

function PairScreen({ initial, onPaired, onCancel }: {
  initial?: PairPayload; onPaired: (hub: Hub, key: string) => void; onCancel: () => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState('');
  const [name, setName] = useState(Platform.OS === 'ios' ? 'iPhone' : 'Android phone');
  const started = useRef(false);

  const run = useCallback(async (p: PairPayload) => {
    if (started.current) return;
    started.current = true;
    setBusy(true);
    setError(null);
    try {
      const before: { deviceId: string; key: string }[] = [];
      for (const h of pairedBefore(await loadHubs(), p)) {
        const k = await hubKey(h.deviceId);
        if (k) before.push({ deviceId: h.deviceId, key: k });
      }
      const { hub, key } = await pair(fetch, p, name.trim() || 'Phone', before);
      onPaired(hub, key);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      started.current = false;
    } finally {
      setBusy(false);
    }
  }, [name, onPaired]);

  useEffect(() => { if (initial) void run(initial); }, [initial, run]);

  const onText = (text: string) => {
    const p = parsePairLink(text);
    if (p) void run(p);
    else if (text.startsWith('secondmonitor://')) setError('That pairing link is damaged or from a newer Hub.');
  };

  return (
    <View style={styles.page}>
      <Text style={styles.title}>Pair a PC</Text>
      <Text style={styles.body}>On the PC: Settings → Phone → Pair a phone…, then point the camera at the code.</Text>
      <View style={styles.camera}>
        {busy ? (
          <View style={styles.center}><ActivityIndicator color={ACCENT} size="large" /><Text style={styles.body}>Pairing…</Text></View>
        ) : permission?.granted ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => onText(data)}
          />
        ) : (
          <View style={styles.center}>
            <Pressable style={styles.secondary} onPress={() => void requestPermission()}>
              <Text style={styles.secondaryText}>Allow camera</Text>
            </Pressable>
          </View>
        )}
      </View>
      <Text style={styles.label}>This phone's name (shown on the PC)</Text>
      <TextInput value={name} onChangeText={setName} style={styles.input} placeholderTextColor="#666" maxLength={48} />
      <Text style={styles.label}>Or paste the link from “Copy link”</Text>
      <TextInput value={manual} onChangeText={(t) => { setManual(t); onText(t); }} style={styles.input}
        placeholder="secondmonitor://pair?d=…" placeholderTextColor="#666" autoCapitalize="none" autoCorrect={false} />
      {error && <Text style={styles.error}>{error}</Text>}
      <Pressable style={styles.secondary} onPress={onCancel}><Text style={styles.secondaryText}>Back</Text></Pressable>
    </View>
  );
}

/** How this phone last reached the PC. */
function routeOf(hub: Hub): string {
  const host = hub.lastHost ?? hub.hosts[0];
  return host ? `${isTailscale(host) ? 'Tailscale' : 'Home network'} ${host}` : 'No address';
}

type HubState = { s: 'finding' } | { s: 'offline' } | { s: 'stranger' } | { s: 'open'; host: string; key: string };

function HubScreen({ hub, onSaved, onPair, onExit, onUnpaired }: {
  hub: Hub; onSaved: (hubs: Hub[]) => void; onPair: () => void; onExit: () => void; onUnpaired: () => void;
}) {
  useKeepAwake();
  const [state, setState] = useState<HubState>({ s: 'finding' });
  const [attempt, setAttempt] = useState(0);
  // Parent passes a fresh callback each render; don't let that re-run the probe.
  const unpairedRef = useRef(onUnpaired);
  unpairedRef.current = onUnpaired;
  // `hub` as saved now: its last address changes while the page is open.
  const saved = useRef(hub);
  const web = useRef<WebView<object>>(null);
  const follower = useRef<LinkFollower | null>(null);
  const save = useCallback((patch: Partial<Hub>) => {
    saved.current = { ...saved.current, ...patch };
    void updateHub(saved.current).then(onSaved);
  }, [onSaved]);

  useEffect(() => {
    let cancelled = false;
    setState({ s: 'finding' });
    void (async () => {
      const key = await hubKey(hub.deviceId);
      if (!key) { unpairedRef.current(); return; }
      const genuine = provesItself(hub.deviceId, key);
      const host = await openingHost(fetch, saved.current, genuine);
      if (!host) {
        const other = await openingHost(fetch, saved.current, probe);
        if (!cancelled) setState({ s: other ? 'stranger' : 'offline' });
        return;
      }
      if (cancelled) return;
      const open = (h: string) => {
        if (h !== saved.current.lastHost) save({ lastHost: h });
        setState({ s: 'open', host: h, key });
      };
      follower.current = new LinkFollower(host, {
        hosts: () => saved.current.hosts,
        find: (list) => pickHost(fetch, list, hub.port, undefined, genuine),
        move: (h) => web.current?.injectJavaScript(`window.__HUB_MOVE__ && window.__HUB_MOVE__(${JSON.stringify(h)}); true;`),
        load: open,
        active: () => AppState.currentState === 'active',
      });
      open(host);
    })();
    return () => { cancelled = true; follower.current?.stop(); follower.current = null; };
  }, [hub, attempt, save]);

  const shown = state.s;
  useEffect(() => {
    const sub = AppState.addEventListener('change', (now) => {
      if (now !== 'active') return;
      if (shown === 'offline') setAttempt((a) => a + 1);
      else void follower.current?.foreground();
    });
    return () => sub.remove();
  }, [shown]);

  const onMessage = (e: WebViewMessageEvent) => {
    let msg: { type?: string; state?: string; on?: boolean; hosts?: unknown };
    try { msg = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (msg.type === 'hubs') onExit();
    if (msg.type === 'hosts') {
      const hosts = mergeHosts(saved.current.hosts, msg.hosts);
      if (hosts.join() !== saved.current.hosts.join()) save({ hosts });
    }
    if (msg.type === 'editing') follower.current?.setEditing(msg.on === true);
    if (msg.type === 'unsaved') follower.current?.setUnsaved(msg.on === true);
    if (msg.type === 'replaced') follower.current?.layoutReplaced();
    if (msg.type === 'link' && msg.state) follower.current?.link(msg.state);
    if (msg.type === 'link' && msg.state === 'unpaired') {
      Alert.alert(`${hub.hubName} removed this phone`, 'Pair again from the PC to reconnect.', [
        { text: 'OK', onPress: () => unpairedRef.current() },
      ]);
    }
  };

  if (state.s !== 'open') {
    return (
      <SafeAreaView style={[styles.root, styles.center]}>
        {state.s === 'finding' ? (
          <>
            <ActivityIndicator color={ACCENT} size="large" />
            <Text style={styles.body}>Finding {hub.hubName}…</Text>
          </>
        ) : state.s === 'stranger' ? (
          <View style={[styles.page, { justifyContent: 'center' }]}>
            <Text style={styles.h2}>This may not be {hub.hubName}</Text>
            <Text style={styles.body}>
              A PC answered at the saved address, but it could not prove it is the one this phone is paired with, so
              nothing was opened. If you are at home, update Hub on the PC and try again. If this phone was removed
              on the PC, pair again. On another network, leave it.
            </Text>
            <Pressable style={styles.primary} onPress={() => setAttempt((a) => a + 1)}><Text style={styles.primaryText}>Try again</Text></Pressable>
            <Pressable style={styles.secondary} onPress={onPair}><Text style={styles.secondaryText}>Pair again</Text></Pressable>
            <Pressable style={styles.secondary} onPress={onExit}><Text style={styles.secondaryText}>Back</Text></Pressable>
          </View>
        ) : (
          <View style={[styles.page, { justifyContent: 'center' }]}>
            <Text style={styles.h2}>Can't reach {hub.hubName}</Text>
            <Text style={styles.body}>
              Check that Hub is running on the PC with phone access turned on, and that this phone is on the same
              Wi-Fi. Away from home, turn on Tailscale on both.
            </Text>
            <Pressable style={styles.primary} onPress={() => setAttempt((a) => a + 1)}><Text style={styles.primaryText}>Try again</Text></Pressable>
            <Pressable style={styles.secondary} onPress={onExit}><Text style={styles.secondaryText}>Back</Text></Pressable>
          </View>
        )}
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.root}>
      <WebView
        ref={web}
        source={{ uri: `http://${state.host}:${hub.port}/` }}
        injectedJavaScriptBeforeContentLoaded={injectedConfig(hub, state.key)}
        onMessage={onMessage}
        style={{ flex: 1, backgroundColor: BG }}
        containerStyle={{ backgroundColor: BG }}
        // Everything reaches the check below. A narrower list would make the
        // library open the rest itself, whatever the scheme.
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mixedContentMode="always"
        setSupportMultipleWindows={false}
        bounces={false}
        overScrollMode="never"
        onError={() => { follower.current?.stop(); setState({ s: 'offline' }); }}
        // Links out of the hub (news, marketplace pages) open in the system browser.
        onShouldStartLoadWithRequest={(req) => {
          if (isHubUrl(req.url, state.host, hub.port) || req.url === 'about:blank' || req.url.startsWith('about:srcdoc')) return true;
          // A frame inside the hub never opens the browser (iOS; Android reports every load as top level).
          if (req.isTopFrame !== false && isExternalLink(req.url)) void Linking.openURL(req.url).catch(() => {});
          return false;
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BG },
  page: { flex: 1, padding: 20, gap: 14 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
  logo: { width: 22, height: 22, borderRadius: 7, backgroundColor: ACCENT },
  title: { color: '#fff', fontSize: 24, fontWeight: '800' },
  h2: { color: '#fff', fontSize: 18, fontWeight: '700' },
  body: { color: 'rgba(255,255,255,0.65)', fontSize: 14, lineHeight: 20 },
  empty: { flex: 1, justifyContent: 'center', gap: 10 },
  card: {
    flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)',
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  cardTitle: { color: '#fff', fontSize: 16, fontWeight: '700' },
  cardSub: { color: 'rgba(255,255,255,0.45)', fontSize: 12, marginTop: 2 },
  chev: { color: 'rgba(255,255,255,0.35)', fontSize: 26 },
  primary: { backgroundColor: ACCENT, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  primaryText: { color: '#000', fontSize: 16, fontWeight: '800' },
  secondary: {
    borderRadius: 12, paddingVertical: 12, paddingHorizontal: 18, alignItems: 'center',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.15)',
  },
  secondaryText: { color: 'rgba(255,255,255,0.85)', fontSize: 15, fontWeight: '600' },
  camera: { height: 300, borderRadius: 16, overflow: 'hidden', backgroundColor: '#000' },
  label: { color: 'rgba(255,255,255,0.5)', fontSize: 12, marginBottom: -8 },
  input: {
    color: '#fff', fontSize: 14, padding: 12, borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)',
  },
  error: { color: '#fca5a5', fontSize: 13 },
});
