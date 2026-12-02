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
// while waiting for fresh grain/texture values from the device.
const SYNC_TIMEOUT_MS = 6000;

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

// Params for GrainConfirmationScreen (same shape SelectGrainScreen passes),
// using the grain + texture level currently set on the machine.
const buildGrainParams = (grainId, deviceTexture) => {
  if (!grainId || !GRAIN_COMMANDS[grainId]) return {};
  const cfg = getGrainConfig(grainId);

  const t = Number(deviceTexture);
  const hasTexture =
    deviceTexture !== null &&
    deviceTexture !== undefined &&
    Number.isFinite(t) &&
    t >= (cfg?.min ?? -Infinity) &&
    t <= (cfg?.max ?? Infinity);

  return {
    grain: grainId,
    grainCommand: GRAIN_COMMANDS[grainId],
    texture: hasTexture ? t : cfg?.default,
    // device texture different from the grain's default -> "Selected Texture"
    isTextureCustomized: hasTexture && t !== cfg?.default,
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
const millingGrainParams = (grainId, deviceTexture) => {
  const p = buildGrainParams(grainId, deviceTexture);
  if (!p.grain) return {};
  return {
    grain: p.grain,
    texture: getTextureLabel(p.texture, getGrainConfig(p.grain)),
    textureValue: p.texture,
  };
};

// Params for MillingControlScreen when START is pressed on the machine display.
// Uses GrainConfirmationScreen's params if we are on it, else the grain +
// texture last reported by the machine.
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

  const fromConfirm =
    route?.name === 'GrainConfirmationScreen' ? route.params : null;

  const grainId = fromConfirm?.grain || latest?.grain || 'wheat';
  const cfg = getGrainConfig(grainId);
  const level = Number(
    fromConfirm
      ? fromConfirm.texture ?? cfg?.default ?? 5
      : buildGrainParams(grainId, latest?.texture).texture ?? 5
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

  // Latest grain + texture reported by each device:
  // { 'softelf0c09a': { grain: 'chana_dal', texture: 7 } }
  const deviceGrainRef = useRef({});

  // last time we opened MillingControlScreen for a device (avoid double navigate)
  const millingNavRef = useRef({});

  // "Syncing with machine" loader on GrainConfirmationScreen
  const syncTimersRef = useRef({});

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

    socket.on('connect', async () => {
      console.log('Global Socket Connected');
      const devices = await loadUserDevices();

      // The machine may have announced "Previous Grinding" while the app was closed
      (devices || []).forEach((d) => {
        if (d?.serial_number) {
          socket.emit('check_previous_grinding', {
            serial_number: d.serial_number,
          });
        }
      });
    });

    // Global Grain Over listener
    socket.on('grain_over_alert', async (data) => {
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
    socket.on('ready_to_clean_update', async (data) => {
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
    socket.on('self_cleaning_in_progress_update', async (data) => {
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

    // Global "Self Cleaning is Done" listener.
    // Device msg: {device_id:softelF0C09A:Self Cleaning is Done, Please discard contents from collection bowl}
    // -> open SelectGrain screen
    socket.on('cleaning_done_update', async (data) => {
      if (!data?.serial_number) return;

      const incomingSN = data.serial_number.toLowerCase();

      // Only for a logged-in user who owns this device
      const device = await findUserDevice(incomingSN);
      if (!device) return;

      // Clear server flag so it isn't replayed
      socket.emit('clear_cleaning_done', {
        serial_number: data.serial_number,
      });

      if (!navigationRef.isReady()) return;

      // Already on SelectGrain -> avoid duplicate navigation
      const currentRoute = navigationRef.getCurrentRoute();
      if (currentRoute?.name === 'SelectGrain') return;

      navigationRef.navigate('SelectGrain', {
        serialNumber: device.serial_number,
        device: device,
      });
    });

    // Global "Do you want to Start or Change Grinding Setting" listener.
    // Device msg: {device_id:softelF0C09A:Do you want to Start or Change Grinding Setting}
    // -> open GrainConfirmationScreen screen
    socket.on('grain_confirmation_update', async (data) => {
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

      // Already on GrainConfirmationScreen -> no navigation needed; the device
      // display changed again, so show the loader until fresh values arrive
      // ('grain_code_update' below applies them).
      const currentRoute = navigationRef.getCurrentRoute();
      if (currentRoute?.name === 'GrainConfirmationScreen') {
        startSyncing(incomingSN);
        setSyncing(incomingSN, true);
        return;
      }

      // Grain + texture currently set on the machine (from its 10s status message)
      const latest = deviceGrainRef.current[incomingSN] || {};
      const grainId = data.grain || latest.grain;
      const texture = data.texture ?? latest.texture;

      navigationRef.navigate('GrainConfirmationScreen', {
        serialNumber: device.serial_number,
        device: device,
        ...buildGrainParams(grainId, texture),
        deviceSyncing: true, // loader until the next status message arrives
      });

      startSyncing(incomingSN);
    });

    // Live sync: device sends {device_id:<sn>:1.0.0:<texture>:0:0:<grainCode>}
    // every ~10s. If grain or texture changes on the machine while the user is
    // on GrainConfirmationScreen, update that screen's params.
    socket.on('grain_code_update', (data) => {
      if (!data?.serial_number || !data.grain) return;

      const sn = data.serial_number.toLowerCase();
      const prev = deviceGrainRef.current[sn];
      const next = { grain: data.grain, texture: data.texture };
      deviceGrainRef.current[sn] = next;

      // A screen was opened before the machine reported its grain (e.g. app
      // opened after power-on): fill it from the first status message.
      if (navigationRef.isReady()) {
        const cur = navigationRef.getCurrentRoute();
        if (
          cur?.params?.grainUnknown &&
          (cur.params.serialNumber || '').toLowerCase() === sn
        ) {
          let fill = null;
          if (
            cur.name === 'MillingControlScreen' ||
            cur.name === 'ResumeGrinding'
          ) {
            fill = millingGrainParams(next.grain, next.texture);
          } else if (cur.name === 'GrainConfirmationScreen') {
            fill = buildGrainParams(next.grain, next.texture);
          }
          if (fill && fill.grain) {
            navigationRef.dispatch({
              ...CommonActions.setParams({ ...fill, grainUnknown: false }),
              source: cur.key,
            });
            return;
          }
        }
      }

      // First reading -> nothing to compare with
      if (!prev) return;

      const grainChanged = prev.grain !== next.grain;
      const textureChanged = prev.texture !== next.texture;
      if (!grainChanged && !textureChanged) return;

      if (!navigationRef.isReady()) return;

      const route = navigationRef.getCurrentRoute();
      const routeSN = (route?.params?.serialNumber || '').toLowerCase();

      // Texture / grain changed on the machine display while milling
      if (
        route?.name === 'MillingControlScreen' ||
        route?.name === 'ResumeGrinding'
      ) {
        if (routeSN !== sn) return;

        const p = buildGrainParams(next.grain, next.texture);
        if (!p.grain) return;
        if (
          route.params?.grain === p.grain &&
          route.params?.textureValue === p.texture
        ) {
          return;
        }

        navigationRef.dispatch({
          ...CommonActions.setParams({
            grain: p.grain,
            texture: getTextureLabel(p.texture, getGrainConfig(p.grain)), // FINE | MEDIUM | COARSE
            textureValue: p.texture, // numeric level
            // Grain switched -> drop values that belonged to the previous grain
            ...(grainChanged ? { grainName: undefined, flowRate: undefined } : {}),
          }),
          source: route.key,
        });
        return;
      }

      if (route?.name !== 'GrainConfirmationScreen') return;
      if (routeSN !== sn) return;

      const params = buildGrainParams(next.grain, next.texture);
      if (!params.grain) return;
      if (
        route.params?.grain === params.grain &&
        route.params?.texture === params.texture
      ) {
        return;
      }

      // Grain switched -> drop values that belonged to the previous grain
      const reset = grainChanged
        ? { grainName: undefined, flowRate: undefined }
        : {};

      // Fresh values arrived -> apply them and hide the loader
      stopSyncing(sn);
      navigationRef.dispatch({
        ...CommonActions.setParams({
          ...params,
          ...reset,
          deviceSyncing: false,
        }),
        source: route.key,
      });
    });

    // Global listener: machine came back (power cut / offline) while grinding was
    // active.  {device_id:<sn>:Previouse Grinding Showing Screen}
    // -> open ResumeGrinding
    socket.on('previous_grinding_update', async (data) => {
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

      // Previous grain + texture (same grain resumes after the power cut)
      const latest = deviceGrainRef.current[sn];
      const grainId = data.grain || latest?.grain;
      const texture = data.texture ?? latest?.texture;
      const grainParams = grainId
        ? millingGrainParams(grainId, texture)
        : { grain: 'wheat', grainUnknown: true }; // filled from next status message

      navigationRef.navigate('ResumeGrinding', {
        serialNumber: device.serial_number,
        device: device,
        ...grainParams,
      });
    });

    // Global listener: START pressed on the machine's (DWIN) display.
    //   {device_id:<sn>:start Button Click} / {device_id:<sn>:Please Wait Screen}
    // -> open MillingControlScreen; it shows "Please Wait" until the machine
    //    confirms the start. The PAUSE flow is handled inside MillingControlScreen.
    socket.on('milling_pending_update', async (data) => {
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

  return (
    <>
      <NavigationContainer ref={navigationRef}>
        <AppNavigator />
      </NavigationContainer>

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