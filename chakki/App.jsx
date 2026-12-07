import React, { useEffect, useState, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
} from 'react-native';
import {
  NavigationContainer,
  createNavigationContainerRef,
  CommonActions,
} from '@react-navigation/native';
import { io } from 'socket.io-client';
import AsyncStorage from '@react-native-async-storage/async-storage';
import AppNavigator from './src/navigation/AppNavigator';
import IP_CONFIG from './src/services/ip.json';
import { sendDeviceCommand } from './src/services/deviceApi';
import { getGrainConfig } from './src/services/grainLevels';

const API_BASE_URL = IP_CONFIG.BASE_URL;

// How long GrainConfirmationScreen shows its "Syncing with machine" loader
// while waiting for the machine's status message.
const SYNC_TIMEOUT_MS = 6000;

// MillingControlScreen se back aane ke baad itni der tak stray
// "Pause Button Select Screen" ko ignore karo (warna user wapas milling pe phenk diya jayega)
const LEFT_MILLING_GUARD_MS = 4000;

// AppNavigator mein HomeScreen ka route name (zarurat ho to badlein)
const HOME_ROUTE = 'Main';

const CONTROL_OPTIONS = [
  { mode: 'dwin', label: 'Machine Display (DWIN)' },
  { mode: 'app', label: 'Mobile App' },
  { mode: 'both', label: 'Both (App + Display)' },
];

// Global navigation ref — lets us navigate from outside any screen
const navigationRef = createNavigationContainerRef();

// grain id (sent by backend from the device grain code)  ->  MQTT command name
const GRAIN_COMMANDS = {
  wheat: 'wheat',
  chana_dal: 'chanaDal',
  rice: 'rice',
  ragi: 'ragi',
  jowar: 'jowar',
  bajra: 'bajra',
  others: 'other',
  masala: 'masala',
  fada: 'fada',
};

// Params for GrainConfirmationScreen (same shape SelectGrainScreen passes).
// NOTE: Machine ka grinding level (texture) real-time NAHI liya jata.
// Hamesha grain ka DEFAULT texture use hota hai; user SetGrindTexture se
// jo select karega wahi screen par dikhega.
const buildGrainParams = (grainId) => {
  if (!grainId || !GRAIN_COMMANDS[grainId]) return {};
  const cfg = getGrainConfig(grainId);

  return {
    grain: grainId,
    grainCommand: GRAIN_COMMANDS[grainId],
    texture: cfg?.default,
    isTextureCustomized: false,
  };
};

// Same FINE / MEDIUM / COARSE rule used on the grain screens
const getTextureLabel = (level, cfg) => {
  const min = cfg?.min ?? 0;
  const max = cfg?.max ?? 10;
  const pct = max > min ? (level - min) / (max - min) : 0;
  if (pct <= 0.3) return 'FINE';
  if (pct <= 0.7) return 'MEDIUM';
  return 'COARSE';
};

// Grain params in the shape MillingControlScreen / ResumeGrinding use
// (texture = FINE | MEDIUM | COARSE label, textureValue = numeric level).
// Texture = grain ka default (machine ka level nahi).
const millingGrainParams = (grainId) => {
  const p = buildGrainParams(grainId);
  if (!p.grain) return {};
  return {
    grain: p.grain,
    texture: getTextureLabel(p.texture, getGrainConfig(p.grain)),
    textureValue: p.texture,
  };
};

// Params for MillingControlScreen when START is pressed on the machine display.
// Uses GrainConfirmationScreen's params if we are on it (user ka selected
// texture), else the grain last reported by the machine + default texture.
const buildMillingParams = (device, route, latest) => {
  // Coming from ResumeGrinding: its params are already in milling shape
  if (route?.name === 'ResumeGrinding' && route.params?.grain) {
    const { grain, grainName, texture, textureValue, flowRate, grainUnknown } =
      route.params;
    return {
      grain,
      grainName,
      texture,
      textureValue,
      flowRate,
      grainUnknown,
      serialNumber: device.serial_number,
      waitForStart: true,
    };
  }

  // GrainConfirmation ya SetGrindTexture ke params se grain / texture lo
  const p = route?.params;
  const fromConfirm =
    route?.name === 'GrainConfirmationScreen'
      ? p
      : route?.name === 'SetGrindTexture'
        ? { ...p, texture: p?.textureValue ?? p?.texture }
        : null;

  const grainId = fromConfirm?.grain || latest?.grain || 'wheat';
  const cfg = getGrainConfig(grainId);
  const level = Number(
    fromConfirm
      ? fromConfirm.texture ?? cfg?.default ?? 5 // user ka selected / default
      : cfg?.default ?? 5 // machine ka level ignore -> default
  );

  return {
    grain: grainId,
    grainName: fromConfirm?.grainName,
    texture: getTextureLabel(level, cfg), // 'FINE' | 'MEDIUM' | 'COARSE'
    textureValue: level,
    flowRate: fromConfirm?.flowRate,
    // machine has not reported its grain yet -> filled from its next status message
    grainUnknown: !fromConfirm && !latest?.grain,
    serialNumber: device.serial_number,
    waitForStart: true, // MillingControlScreen shows "Please Wait" until confirmed
  };
};

const App = () => {
  const [grainAlert, setGrainAlert] = useState({
    visible: false,
    title: 'Grain Over!',
    message: '',
    serialNumber: '',
  });

  // Cache of the logged-in user's devices: { customerId, devices: [] }
  const userDevicesRef = useRef({ customerId: null, devices: [] });
  const socketRef = useRef(null);

  // DWIN / App / Both
  const [controlChoice, setControlChoice] = useState(null); // device | null
  const dwinDevicesRef = useRef(new Set()); // serials (lowercase) in DWIN mode

  // Latest grain reported by each device (texture intentionally NOT stored):
  // { 'softelf0c09a': { grain: 'chana_dal' } }
  const deviceGrainRef = useRef({});

  // last time we opened MillingControlScreen for a device (avoid double navigate)
  const millingNavRef = useRef({});

  // "Syncing with machine" loader on GrainConfirmationScreen
  const syncTimersRef = useRef({});

  // Current route name + kab user MillingControlScreen se nikla
  const routeNameRef = useRef(null);
  const leftMillingAtRef = useRef(0);

  const setSyncing = (sn, value) => {
    if (!navigationRef.isReady()) return;
    const route = navigationRef.getCurrentRoute();
    if (route?.name !== 'GrainConfirmationScreen') return;
    if ((route.params?.serialNumber || '').toLowerCase() !== sn) return;

    navigationRef.dispatch({
      ...CommonActions.setParams({ deviceSyncing: value }),
      source: route.key,
    });
  };

  const startSyncing = (sn) => {
    clearTimeout(syncTimersRef.current[sn]);
    syncTimersRef.current[sn] = setTimeout(() => {
      delete syncTimersRef.current[sn];
      setSyncing(sn, false);
    }, SYNC_TIMEOUT_MS);
  };

  const stopSyncing = (sn) => {
    clearTimeout(syncTimersRef.current[sn]);
    delete syncTimersRef.current[sn];
  };

  // Fetch devices for the currently logged-in user.
  // Returns [] if nobody is logged in.
  const loadUserDevices = async () => {
    try {
      const customerId = await AsyncStorage.getItem('customer_id');
      if (!customerId) {
        userDevicesRef.current = { customerId: null, devices: [] };
        return [];
      }

      const response = await fetch(`${API_BASE_URL}/customer-products/${customerId}`);
      const data = await response.json();

      if (response.ok && Array.isArray(data.devices)) {
        userDevicesRef.current = { customerId, devices: data.devices };
        return data.devices;
      }
    } catch (err) {
      console.log('Global device fetch error:', err);
    }
    return userDevicesRef.current.devices;
  };

  // Find a device that belongs to the logged-in user by serial number.
  // Returns null if user is not logged in or device isn't theirs.
  const findUserDevice = async (serial) => {
    // Always check login state fresh (user may log in/out after app start)
    const customerId = await AsyncStorage.getItem('customer_id');
    if (!customerId) {
      userDevicesRef.current = { customerId: null, devices: [] };
      return null;
    }

    const lookup = () =>
      userDevicesRef.current.devices.find(
        (d) => (d.serial_number || '').toLowerCase() === serial
      );

    // Cache belongs to a different/no user, or device not found -> refresh
    let device =
      userDevicesRef.current.customerId === customerId ? lookup() : null;

    if (!device) {
      await loadUserDevices();
      device = lookup();
    }

    return device || null;
  };

  useEffect(() => {
    loadUserDevices();

    const socket = io(API_BASE_URL, {
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: 1000,
    });

    socketRef.current = socket;

    // DWIN mode wale device ka koi bhi screen event handle nahi hoga
    const onDeviceEvent = (event, handler) => {
      socket.on(event, (data) => {
        const sn = (data?.serial_number || '').toLowerCase();
        if (dwinDevicesRef.current.has(sn)) return;
        handler(data);
      });
    };

    socket.on('control_mode_update', (data) => {
      const sn = (data?.serial_number || '').toLowerCase();
      if (!sn) return;

      // kisi aur phone se jawab aa gaya / reset -> popup band
      if (!data.pending) {
        setControlChoice((prev) =>
          prev?.serial_number?.toLowerCase() === sn ? null : prev
        );
      }

      if (data.mode !== 'dwin') {
        dwinDevicesRef.current.delete(sn);
        return;
      }

      dwinDevicesRef.current.add(sn);
      stopSyncing(sn);
      setGrainAlert((prev) =>
        prev.serialNumber.toLowerCase() === sn
          ? { ...prev, visible: false }
          : prev
      );

      // Is device ki koi screen khuli hai to Home par wapas
      if (!navigationRef.isReady()) return;
      const route = navigationRef.getCurrentRoute();
      if ((route?.params?.serialNumber || '').toLowerCase() === sn) {
        navigationRef.dispatch(CommonActions.navigate({ name: HOME_ROUTE }));
      }
    });

    socket.on('control_choice_request', async (data) => {
      if (!data?.serial_number) return;
      const device = await findUserDevice(data.serial_number.toLowerCase());
      if (device) setControlChoice(device);
    });

    socket.on('connect', async () => {
      console.log('Global Socket Connected');
      const devices = await loadUserDevices();

      // The machine may have announced "Previous Grinding" / "Grain Selection page"
      // while the app was closed
      (devices || []).forEach((d) => {
        if (d?.serial_number) {
          socket.emit('check_control_mode', {
            serial_number: d.serial_number,
          });
          socket.emit('check_previous_grinding', {
            serial_number: d.serial_number,
          });
          socket.emit('check_grain_selection', {
            serial_number: d.serial_number,
          });
        }
      });
    });

    // Global Grain Over listener
    onDeviceEvent('grain_over_alert', async (data) => {
      if (!data?.serial_number) return;

      const incomingSN = data.serial_number.toLowerCase();
      const device = await findUserDevice(incomingSN);

      if (device) {
        setGrainAlert({
          visible: true,
          title: data.title || 'Grain Over!',
          message:
            data.message || 'Grain Over! Load more grain or switch off the machine',
          serialNumber: data.serial_number,
        });
      }
    });

    // Global Ready-To-Clean listener (moved from CollectionClothScreen)
    onDeviceEvent('ready_to_clean_update', async (data) => {
      if (!data?.serial_number || data.status !== 'ready_to_clean') return;

      const incomingSN = data.serial_number.toLowerCase();

      // Only for a logged-in user who owns this device
      const device = await findUserDevice(incomingSN);
      if (!device) return;

      socket.emit('clear_ready_to_clean', {
        serial_number: data.serial_number,
      });

      // Navigate only when navigation is ready (user is inside the app)
      if (!navigationRef.isReady()) return;

      // Avoid duplicate navigation if already on the target screen
      const currentRoute = navigationRef.getCurrentRoute();
      if (currentRoute?.name === 'ReadyToInitiateSelfCleaning') return;

      navigationRef.navigate('ReadyToInitiateSelfCleaning', {
        serialNumber: device.serial_number,
        device: device,
      });
    });

    // Global "Self Cleaning in Progress" listener.
    // Device msg: {device_id:softelF0C09A:Hello, Self Cleaning in Progress}
    // -> publish 'selfCleaningProcess' + open CleaningProcessScreen
    onDeviceEvent('self_cleaning_in_progress_update', async (data) => {
      if (!data?.serial_number) return;

      const incomingSN = data.serial_number.toLowerCase();

      // Only for a logged-in user who owns this device
      const device = await findUserDevice(incomingSN);
      if (!device) return;

      // Clear server flag so it isn't replayed
      socket.emit('clear_self_cleaning_in_progress', {
        serial_number: data.serial_number,
      });

      // Already on the cleaning screen (e.g. READY was pressed in-app):
      // command already sent and navigation already done -> do nothing.
      const currentRoute = navigationRef.isReady()
        ? navigationRef.getCurrentRoute()
        : null;
      if (currentRoute?.name === 'CleaningProcessScreen') return;

      // READY wasn't pressed in the app, so publish the command from here
      try {
        const res = await sendDeviceCommand(
          device.serial_number,
          'selfCleaningProcess'
        );
        if (!res?.success) {
          console.warn('selfCleaningProcess publish failed:', res?.error);
        }
      } catch (err) {
        console.warn('selfCleaningProcess publish error:', err);
      }

      if (!navigationRef.isReady()) return;

      navigationRef.navigate('CleaningProcessScreen', {
        serialNumber: device.serial_number,
        device: device,
        freshStart: true,
      });
    });

    // Global "Do you want to Start or Change Grinding Setting" listener.
    // Device msg: {device_id:softelF0C09A:Do you want to Start or Change Grinding Setting}
    // -> open GrainConfirmationScreen screen
    onDeviceEvent('grain_confirmation_update', async (data) => {
      if (!data?.serial_number) return;

      const incomingSN = data.serial_number.toLowerCase();

      // Only for a logged-in user who owns this device
      const device = await findUserDevice(incomingSN);
      if (!device) return;

      // Clear server flag so it isn't replayed
      socket.emit('clear_grain_confirmation', {
        serial_number: data.serial_number,
      });

      if (!navigationRef.isReady()) return;

      // Already on GrainConfirmationScreen -> no navigation needed; show the
      // loader until the machine's next status message ('grain_code_update').
      const currentRoute = navigationRef.getCurrentRoute();

      // Milling abhi abhi khuli hai to late/stray message se wapas mat jao
      if (
        currentRoute?.name === 'MillingControlScreen' &&
        Date.now() - (millingNavRef.current[incomingSN] || 0) < 4000
      ) {
        return;
      }

      if (currentRoute?.name === 'GrainConfirmationScreen') {
        startSyncing(incomingSN);
        setSyncing(incomingSN, true);
        return;
      }

      // Grain currently set on the machine; texture = grain ka default
      const latest = deviceGrainRef.current[incomingSN] || {};
      const grainId = data.grain || latest.grain;

      navigationRef.navigate('GrainConfirmationScreen', {
        serialNumber: device.serial_number,
        device: device,
        ...buildGrainParams(grainId),
        deviceSyncing: true, // loader until the next status message arrives
      });

      startSyncing(incomingSN);
    });

    // Device sends {device_id:<sn>:1.0.0:<texture>:0:0:<grainCode>} every ~10s.
    // Sirf GRAIN sync hota hai. Texture (grinding level) real-time IGNORE —
    // screen par default ya user ka selected texture hi rahega.
    onDeviceEvent('grain_code_update', (data) => {
      if (!data?.serial_number || !data.grain) return;

      const sn = data.serial_number.toLowerCase();
      const prevGrain = deviceGrainRef.current[sn]?.grain;
      deviceGrainRef.current[sn] = { grain: data.grain };

      if (!navigationRef.isReady()) return;

      const route = navigationRef.getCurrentRoute();
      const routeSN = (route?.params?.serialNumber || '').toLowerCase();
      if (routeSN !== sn) return;

      // A screen was opened before the machine reported its grain (e.g. app
      // opened after power-on): fill grain from the first status message.
      if (route?.params?.grainUnknown) {
        let fill = null;
        if (
          route.name === 'MillingControlScreen' ||
          route.name === 'ResumeGrinding'
        ) {
          fill = millingGrainParams(data.grain);
        } else if (route.name === 'GrainConfirmationScreen') {
          fill = buildGrainParams(data.grain);
        }
        if (fill && fill.grain) {
          navigationRef.dispatch({
            ...CommonActions.setParams({ ...fill, grainUnknown: false }),
            source: route.key,
          });
          return;
        }
      }

      const grainChanged = !!prevGrain && prevGrain !== data.grain;

      // Grain same hai -> kuch update nahi (texture change ignore).
      // GrainConfirmation par loader chal raha ho to band kar do.
      if (!grainChanged) {
        if (
          route?.name === 'GrainConfirmationScreen' &&
          syncTimersRef.current[sn]
        ) {
          stopSyncing(sn);
          setSyncing(sn, false);
        }
        return;
      }

      // Grain machine par badla -> naya grain + uska DEFAULT texture
      if (
        route?.name === 'MillingControlScreen' ||
        route?.name === 'ResumeGrinding'
      ) {
        if (route.params?.grain === data.grain) return;

        navigationRef.dispatch({
          ...CommonActions.setParams({
            ...millingGrainParams(data.grain),
            grainName: undefined,
            flowRate: undefined,
          }),
          source: route.key,
        });
        return;
      }

      if (route?.name !== 'GrainConfirmationScreen') return;

      stopSyncing(sn);

      if (route.params?.grain === data.grain) {
        setSyncing(sn, false);
        return;
      }

      navigationRef.dispatch({
        ...CommonActions.setParams({
          ...buildGrainParams(data.grain),
          grainName: undefined,
          flowRate: undefined,
          deviceSyncing: false,
        }),
        source: route.key,
      });
    });

    // Global listener: machine came back (power cut / offline) while grinding was
    // active.  {device_id:<sn>:Previouse Grinding Showing Screen}
    // -> open ResumeGrinding
    onDeviceEvent('previous_grinding_update', async (data) => {
      if (!data?.serial_number) return;

      const sn = data.serial_number.toLowerCase();

      // Only for a logged-in user who owns this device
      const device = await findUserDevice(sn);
      if (!device) return;

      // Clear server flag so it isn't replayed
      socket.emit('clear_previous_grinding', {
        serial_number: data.serial_number,
      });

      if (!navigationRef.isReady()) return;

      const route = navigationRef.getCurrentRoute();
      if (route?.name === 'ResumeGrinding') return;

      // Previous grain (same grain resumes after the power cut), default texture
      const latest = deviceGrainRef.current[sn];
      const grainId = data.grain || latest?.grain;
      const grainParams = grainId
        ? millingGrainParams(grainId)
        : { grain: 'wheat', grainUnknown: true }; // filled from next status message

      navigationRef.navigate('ResumeGrinding', {
        serialNumber: device.serial_number,
        device: device,
        ...grainParams,
      });
    });

    // Global listener: machine display "Grain Selection page" par gaya.
    //   {device_id:<sn>:Grain Selection page}
    // -> open SelectGrain screen
    onDeviceEvent('grain_selection_update', async (data) => {
      if (!data?.serial_number) return;

      const sn = data.serial_number.toLowerCase();

      // Only for a logged-in user who owns this device
      const device = await findUserDevice(sn);
      if (!device) return;

      // Clear server flag so it isn't replayed
      socket.emit('clear_grain_selection', {
        serial_number: data.serial_number,
      });

      if (!navigationRef.isReady()) return;

      // Already on SelectGrain -> avoid duplicate navigation
      const route = navigationRef.getCurrentRoute();
      if (route?.name === 'SelectGrain') return;

      // GrainConfirmation ka "Syncing" loader band karo
      stopSyncing(sn);

      navigationRef.navigate('SelectGrain', {
        serialNumber: device.serial_number,
        device: device,
      });
    });

    // Global listener: START pressed on the machine's (DWIN) display.
    //   {device_id:<sn>:start Button Click} / {device_id:<sn>:Please Wait Screen}
    // -> open MillingControlScreen; it shows "Please Wait" until the machine
    //    confirms the start. The PAUSE flow is handled inside MillingControlScreen.
    onDeviceEvent('milling_pending_update', async (data) => {
      if (!data?.serial_number || data.action !== 'START') return;

      const sn = data.serial_number.toLowerCase();

      // Only for a logged-in user who owns this device
      const device = await findUserDevice(sn);
      if (!device) return;

      if (!navigationRef.isReady()) return;

      const route = navigationRef.getCurrentRoute();
      if (route?.name === 'MillingControlScreen') return; // screen handles it

      // 'click' and 'wait' events arrive back to back -> navigate only once
      const now = Date.now();
      if (now - (millingNavRef.current[sn] || 0) < 3000) return;
      millingNavRef.current[sn] = now;

      navigationRef.navigate(
        'MillingControlScreen',
        buildMillingParams(device, route, deviceGrainRef.current[sn])
      );
    });

    // Global listener: DWIN par "Start or Change Texture" screen se aage badhne par
    // machine bhejti hai {device_id:<sn>:Pause Button Select Screen}
    // -> MillingControlScreen kholo, PAUSE active.
    // (Agar user already MillingControlScreen par hai to woh screen khud handle karti hai.)
    onDeviceEvent('pause_status_update', async (data) => {
      if (!data?.serial_number || data.status !== 'pause_screen') return;

      const sn = data.serial_number.toLowerCase();

      // Only for a logged-in user who owns this device
      const device = await findUserDevice(sn);
      if (!device) return;

      if (!navigationRef.isReady()) return;

      const route = navigationRef.getCurrentRoute();

      // Milling screen khud pause_status_update handle karti hai
      if (route?.name === 'MillingControlScreen') return;
      // Milling se texture change karne gaye hain -> woh flow khud wapas aata hai
      if (route?.name === 'SetGrindTexture' && route.params?.fromMilling) return;

      // User abhi abhi Milling se back aaya (backButton publish hua) -> stray message ignore
      if (Date.now() - leftMillingAtRef.current < LEFT_MILLING_GUARD_MS) return;

      // Same event baar baar aaye to sirf ek baar navigate
      const now = Date.now();
      if (now - (millingNavRef.current[sn] || 0) < 3000) return;
      millingNavRef.current[sn] = now;

      // GrainConfirmation ka "Syncing" loader band karo
      stopSyncing(sn);

      navigationRef.navigate('MillingControlScreen', {
        ...buildMillingParams(device, route, deviceGrainRef.current[sn]),
        waitForStart: false,   // "Please Wait" nahi chahiye
        processState: 'PAUSE', // PAUSE button active
      });
    });

    return () => {
      Object.values(syncTimersRef.current).forEach(clearTimeout);
      syncTimersRef.current = {};
      socket.disconnect();
    };
  }, []);

  const handleDismissAlert = () => {
    if (socketRef.current && grainAlert.serialNumber) {
      socketRef.current.emit('clear_grain_over', {
        serial_number: grainAlert.serialNumber,
      });
    }
    setGrainAlert((prev) => ({ ...prev, visible: false }));
  };

  const handleControlChoice = async (mode) => {
    const device = controlChoice;
    if (!device) return;
    setControlChoice(null);

    socketRef.current?.emit('set_control_mode', {
      serial_number: device.serial_number,
      mode,
    });

    // DWIN: app kuch publish / navigate nahi karega
    if (mode === 'dwin') return;

    try {
      const res = await sendDeviceCommand(
        device.serial_number,
        'selfCleaningProcess'
      );
      if (!res?.success) {
        console.warn('selfCleaningProcess publish failed:', res?.error);
      }
    } catch (err) {
      console.warn('selfCleaningProcess publish error:', err);
    }

    if (!navigationRef.isReady()) return;
    navigationRef.navigate('CleaningProcessScreen', {
      serialNumber: device.serial_number,
      device,
      freshStart: true,
    });
  };

  return (
    <>
      <NavigationContainer
        ref={navigationRef}
        onReady={() => {
          routeNameRef.current = navigationRef.getCurrentRoute()?.name;
        }}
        onStateChange={() => {
          const prev = routeNameRef.current;
          const cur = navigationRef.getCurrentRoute()?.name;
          if (
            prev === 'MillingControlScreen' &&
            cur !== 'MillingControlScreen' &&
            cur !== 'SetGrindTexture'
          ) {
            leftMillingAtRef.current = Date.now();
          }
          routeNameRef.current = cur;
        }}
      >
        <AppNavigator />
      </NavigationContainer>

      {/* Control mode popup: DWIN se operate shuru hua */}
      <Modal
        visible={!!controlChoice}
        transparent={true}
        animationType="fade"
        onRequestClose={() => {}}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContainer}>
            <Text style={styles.choiceTitle}>How to operate the machine?</Text>
            <Text style={styles.deviceTag}>
              Device: {controlChoice?.serial_number}
            </Text>
            {CONTROL_OPTIONS.map((option) => (
              <TouchableOpacity
                key={option.mode}
                style={styles.choiceButton}
                activeOpacity={0.8}
                onPress={() => handleControlChoice(option.mode)}
              >
                <Text style={styles.okButtonText}>{option.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </Modal>

      {/* Global Alert Modal - App ki har screen ke upar dikhega */}
      <Modal
        visible={grainAlert.visible}
        transparent={true}
        animationType="fade"
        onRequestClose={handleDismissAlert}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContainer}>
            <View style={styles.iconCircle}>
              <Text style={styles.alertIcon}>⚠️</Text>
            </View>

            <Text style={styles.modalTitle}>{grainAlert.title}</Text>

            {grainAlert.serialNumber ? (
              <Text style={styles.deviceTag}>
                Device: {grainAlert.serialNumber}
              </Text>
            ) : null}

            <Text style={styles.modalMessage}>{grainAlert.message}</Text>

            <TouchableOpacity
              style={styles.okButton}
              activeOpacity={0.8}
              onPress={handleDismissAlert}
            >
              <Text style={styles.okButtonText}>OK</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </>
  );
};

export default App;

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContainer: {
    width: '85%',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 24,
    alignItems: 'center',
    elevation: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
  },
  iconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#FFEBEE',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  alertIcon: {
    fontSize: 30,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#C62828',
    marginBottom: 4,
    textAlign: 'center',
  },
  deviceTag: {
    fontSize: 12,
    fontWeight: '600',
    color: '#666666',
    backgroundColor: '#F5F5F5',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 6,
    marginBottom: 12,
  },
  modalMessage: {
    fontSize: 15,
    color: '#333333',
    textAlign: 'center',
    marginBottom: 22,
    lineHeight: 22,
  },
  choiceTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#222222',
    marginBottom: 8,
    textAlign: 'center',
  },
  choiceButton: {
    backgroundColor: '#55327A',
    paddingVertical: 12,
    borderRadius: 10,
    width: '100%',
    alignItems: 'center',
    marginTop: 10,
  },
  okButton: {
    backgroundColor: '#C62828',
    paddingVertical: 11,
    paddingHorizontal: 36,
    borderRadius: 10,
    width: '100%',
    alignItems: 'center',
  },
  okButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
});