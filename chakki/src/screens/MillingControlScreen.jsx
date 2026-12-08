import React, { useState, useEffect, useRef, useCallback } from 'react';
import { StyleSheet, Text, View, Pressable, Modal, ActivityIndicator, BackHandler, Animated, Easing } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import Feather from 'react-native-vector-icons/Feather';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import io from 'socket.io-client';
import { getGrainConfig } from '../services/grainLevels';

import { Screen, MainHeader, IconButton, StatusBadge, AppDialog } from './ui';
import { colors, spacing, radii, shadows, typography, layout } from './theme';
import { sendDeviceCommand, fetchRegisteredSerialNumber } from '../services/deviceApi';
import IPCONFIG from '../services/ip.json';
import DeviceOfflineGuard from '../components/DeviceOfflineGuard';

const SOCKET_URL = IPCONFIG.BASE_URL;
const PAUSE_TIMEOUT_MS = 120000; // 2 minute
const START_TIMEOUT_MS = 120000; // 2 minute

// When START / PAUSE is pressed on the machine display, the machine sends:
//   click -> "...Button Select Screen" -> wait screen -> "...Button Select Screen"
// The first select screen is only an intermediate step. If the wait screen
// message never follows, accept that select screen as final after this delay.
const INTERMEDIATE_GRACE_MS = 4000;

// Route name of GrainConfirmationScreen in your navigator.
// Change this if you registered it under a different name.
const GRAIN_CONFIRMATION_ROUTE = 'GrainConfirmationScreen';

const getTextureLabel = (level, cfg) => {
  const min = cfg?.min ?? 0;
  const max = cfg?.max ?? 10;
  const pct = max > min ? (level - min) / (max - min) : 0;
  if (pct <= 0.3) return 'FINE';
  if (pct <= 0.7) return 'MEDIUM';
  return 'COARSE';
};

/* Brand green used for START + CHANGE TEXTURE */
const GREEN = '#7DC24D';
const GREEN_DARK = '#5E9C32';
const GREEN_BORDER = '#6AAE3B';
const GREEN_SOFT = '#EAF6DF';
const GREEN_SOFT_BORDER = '#BFE3A3';
const GREEN_LIGHTEST = '#F5FAEF';
const GREEN_LIGHTEST_BORDER = '#D6EDC3';

/* Static overflow (kebab) menu */
const HeaderMenu = () => {
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const insets = useSafeAreaInsets();

  const items = [
    { icon: 'help-circle', label: 'Help', onPress: () => setHelpOpen(true) },
  ];

  return (
    <>
      <IconButton name="more-vertical" variant="ghost" onPress={() => setOpen(true)} accessibilityLabel="More options" />

      <Modal transparent visible={open} animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.menuOverlay} onPress={() => setOpen(false)}>
          <View style={[styles.menuCard, { top: insets.top + layout.headerContentHeight + spacing.sm }]}>
            {items.map((item, i) => (
              <Pressable
                key={item.label}
                onPress={() => {
                  setOpen(false);
                  item.onPress();
                }}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.menuItem,
                  i > 0 && styles.menuItemBorder,
                  pressed && { backgroundColor: colors.primaryTint },
                ]}
              >
                <Feather name={item.icon} size={18} color={colors.primary} style={{ marginRight: spacing.md }} />
                <Text style={styles.menuItemText}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>

      <AppDialog
        visible={helpOpen}
        onClose={() => setHelpOpen(false)}
        icon="help-circle"
        title="Help"
        message="Tap START to load the grain and begin milling. Tap PAUSE to hold the process. Tap CHANGE TEXTURE to change the grind texture. Use the back arrow to return."
        confirmLabel="Got it"
        onConfirm={() => setHelpOpen(false)}
      />
    </>
  );
};

/* Animated Control Button Component */
const ControlButton = ({ active, icon, label, onPress, disabled, iconNudge = 0, variant = 'default' }) => {
  const isStart = variant === 'start';

  // Animation values
  const pressScale = useRef(new Animated.Value(1)).current;
  const idlePulse = useRef(new Animated.Value(1)).current;
  const rippleScale = useRef(new Animated.Value(1)).current;
  const rippleOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!isStart) return;

    let pulseLoop = null;
    let rippleLoop = null;

    if (active) {
      // Stop idle breathing
      idlePulse.setValue(1);

      // Start active expanding radar ring animation
      rippleScale.setValue(1);
      rippleOpacity.setValue(0.55);

      rippleLoop = Animated.loop(
        Animated.parallel([
          Animated.timing(rippleScale, {
            toValue: 1.38,
            duration: 1600,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(rippleOpacity, {
            toValue: 0,
            duration: 1600,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
        ])
      );
      rippleLoop.start();
    } else if (!disabled) {
      // Reset active ripple
      rippleOpacity.setValue(0);
      rippleScale.setValue(1);

      // Subtle professional breathing pulse when ready to start
      pulseLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(idlePulse, {
            toValue: 1.045,
            duration: 1300,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(idlePulse, {
            toValue: 1,
            duration: 1300,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ])
      );
      pulseLoop.start();
    } else {
      idlePulse.setValue(1);
      rippleOpacity.setValue(0);
    }

    return () => {
      if (pulseLoop) pulseLoop.stop();
      if (rippleLoop) rippleLoop.stop();
    };
  }, [isStart, active, disabled, idlePulse, rippleScale, rippleOpacity]);

  const handlePressIn = () => {
    Animated.spring(pressScale, {
      toValue: 0.92,
      speed: 35,
      bounciness: 4,
      useNativeDriver: true,
    }).start();
  };

  const handlePressOut = () => {
    Animated.spring(pressScale, {
      toValue: 1,
      speed: 25,
      bounciness: 8,
      useNativeDriver: true,
    }).start();
  };

  const iconColor = active
    ? '#FFFFFF'
    : isStart
      ? GREEN
      : colors.textMuted;

  return (
    <View style={styles.controlItem}>
      <View style={styles.circleWrapper}>
        {/* Expanding ripple ring when START is running */}
        {isStart && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.rippleRing,
              {
                opacity: rippleOpacity,
                transform: [{ scale: rippleScale }],
              },
            ]}
          />
        )}

        <Animated.View
          style={{
            transform: [
              { scale: pressScale },
              ...(isStart ? [{ scale: idlePulse }] : []),
            ],
          }}
        >
          <Pressable
            onPress={onPress}
            onPressIn={handlePressIn}
            onPressOut={handlePressOut}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityState={{ selected: active, busy: disabled }}
            style={[
              styles.outerCircle,
              isStart
                ? active
                  ? styles.startOuterActive
                  : styles.startOuterDefault
                : active
                  ? styles.outerActive
                  : styles.outerDefault,
            ]}
          >
            <View
              style={[
                styles.innerCircle,
                isStart
                  ? active
                    ? styles.startInnerActive
                    : styles.startInnerDefault
                  : active && styles.innerActive,
              ]}
            >
              <Feather
                name={icon}
                size={34}
                color={iconColor}
                style={{ marginLeft: iconNudge }}
              />
            </View>
          </Pressable>
        </Animated.View>
      </View>

      <Text
        style={[
          styles.controlLabel,
          isStart && !active && styles.startLabelDefault,
          active && (isStart ? styles.startLabelActive : styles.controlLabelActive),
        ]}
      >
        {label}
      </Text>
    </View>
  );
};

const resolveSerialNumber = async (route) => {
  const fromRoute = route?.params?.serialNumber;
  if (fromRoute) return fromRoute;

  const stored = await AsyncStorage.getItem('serial_number');
  if (stored) return stored;

  const customerId = (await AsyncStorage.getItem('customer_id')) || route?.params?.customerId;
  if (!customerId) {
    throw new Error('User session not found. Please log in again.');
  }

  const res = await fetchRegisteredSerialNumber(customerId);
  if (!res?.success) {
    throw new Error(res?.error || 'No registered machine found');
  }

  await AsyncStorage.setItem('serial_number', res.serial_number);
  return res.serial_number;
};

const MillingControlScreen = ({ navigation, route }) => {
  const serialNumber = route?.params?.serialNumber;
  const grainId = String(route?.params?.grain);
  const grainIdRef = useRef(grainId);
  grainIdRef.current = grainId;
  const selectedGrain = String(route?.params?.grainName || grainId);

  // Texture saved by SetGrindTexture / GrainConfirmationScreen.
  // Re-read every time this screen gets focus.
  const [savedTexture, setSavedTexture] = useState(null);

  useFocusEffect(
    useCallback(() => {
      AsyncStorage.getItem('milling_texture')
        .then((raw) => setSavedTexture(raw ? JSON.parse(raw) : null))
        .catch((e) => console.log('Texture load failed:', e.message));
    }, [])
  );

  const saved = savedTexture?.grain === grainId ? savedTexture : null;

  const rawTexture = saved?.texture ?? route?.params?.texture;
  const selectedTexture =
    typeof rawTexture === 'string' && rawTexture ? rawTexture.toUpperCase() : 'FINE';
  const textureValue = saved?.textureValue ?? route?.params?.textureValue;

  console.log('Milling params:', route?.key, route?.params, 'saved:', savedTexture);

  // Flow rate is only used for the "others" grain
  const flowRate = route?.params?.flowRate;
  const showFlowRate = grainId === 'others' && flowRate != null;

  // GrainConfirmationScreen sends waitForStart: true after publishing startGrinding.
  // The screen then shows "Please Wait" until the machine confirms the start.
  const waitForStart =
    route?.params?.waitForStart === true || route?.params?.waitForStart === 'true';

  const [processState, setProcessState] = useState(
    waitForStart ? null : (route?.params?.processState ?? null)
  ); // null | 'START' | 'PAUSE'
  const [pendingAction, setPendingAction] = useState(waitForStart ? 'START' : null); // null | 'START' | 'PAUSE'
  const [isLoading, setIsLoading] = useState(waitForStart);
  // Loading popup animation — UI only
  const loaderProgress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!isLoading) {
      loaderProgress.setValue(0);
      return;
    }

    const progressAnimation = Animated.loop(
      Animated.timing(loaderProgress, {
        toValue: 1,
        duration: 1700,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      })
    );

    progressAnimation.start();

    return () => {
      progressAnimation.stop();
      loaderProgress.setValue(0);
    };
  }, [isLoading, loaderProgress]);

  const loaderTranslateX = loaderProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [-110, 300],
  });
  const [error, setError] = useState(null);
  const [backWarningOpen, setBackWarningOpen] = useState(false);

  const socketRef = useRef(null);
  const pauseTimeoutRef = useRef(null);
  const startTimeoutRef = useRef(null);
  const startWaitingRef = useRef(waitForStart);
  const serialRef = useRef(null);
  const allowNavigationRef = useRef(false);
  const handleBackRef = useRef(null);

  // Flow started from the machine display: { action: 'START'|'PAUSE'|null, waitSeen }
  const deviceFlowRef = useRef({ action: null, waitSeen: false });
  const intermediateTimerRef = useRef(null);

  const sending = pendingAction !== null;
  const textureLocked = sending || isLoading;

  const isBackBlocked = processState === 'START' || sending || isLoading;

  const isBackBlockedRef = useRef(isBackBlocked);
  isBackBlockedRef.current = isBackBlocked;

  // Resolve serial number, and ask the server if the start reply already arrived
  useEffect(() => {
    resolveSerialNumber(route)
      .then((sn) => {
        serialRef.current = sn;
        // Did the machine already report a START / PAUSE click before we mounted?
        socketRef.current?.emit('check_milling_pending', { serial_number: sn });
        if (startWaitingRef.current) {
          socketRef.current?.emit('check_start', { serial_number: sn });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Timeout for the initial wait (coming from GrainConfirmationScreen)
  useEffect(() => {
    if (!waitForStart) return undefined;

    startTimeoutRef.current = setTimeout(() => {
      startWaitingRef.current = false;
      setIsLoading(false);
      setPendingAction(null);
      setError({
        title: 'No response',
        message: 'Machine did not confirm start. Please try again.',
      });
    }, START_TIMEOUT_MS);

    return () => clearTimeout(startTimeoutRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const incoming = route?.params?.processState;
    if (incoming !== undefined) setProcessState(incoming);
  }, [route?.params?.processState]);

  // Swipe-back gesture is always off, so the only ways back are the header arrow
  // and the hardware back button, and both go through handleBack (publish + navigate).
  useEffect(() => {
    navigation?.setOptions?.({
      gestureEnabled: false,
    });
  }, [navigation]);

  // When we come back to this screen (e.g. from SetGrindTexture), back is guarded again
  useEffect(() => {
    const unsub = navigation?.addListener?.('focus', () => {
      allowNavigationRef.current = false;
    });
    return unsub;
  }, [navigation]);

  useEffect(() => {
    const unsubscribe = navigation?.addListener?.('beforeRemove', (e) => {
      if (allowNavigationRef.current || !isBackBlockedRef.current) {
        return;
      }

      const actionType = e?.data?.action?.type;
      if (actionType === 'RESET' || actionType === 'REPLACE') {
        setBackWarningOpen(false);
        return;
      }

      e.preventDefault();
      setBackWarningOpen(true);
    });

    // Hardware back always goes through handleBack
    // (it shows the warning if blocked, otherwise publishes backButton and navigates)
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBackRef.current?.();
      return true;
    });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
      backHandler.remove();
    };
  }, [navigation]);

  useEffect(() => {
    const socket = io(SOCKET_URL, {
      transports: ['websocket'],
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      console.log('Connected to SocketIO server');
      if (serialRef.current) {
        socket.emit('check_milling_pending', { serial_number: serialRef.current });
      }
      // If we are still waiting for start, check whether the reply already came
      if (startWaitingRef.current && serialRef.current) {
        socket.emit('check_start', { serial_number: serialRef.current });
      }
    });

    socket.on('connect_error', (e) => {
      console.log('Socket error:', e.message);
    });

    socket.on('grain_code_update', (data) => {
      const sn = serialRef.current?.toLowerCase();
      if (!sn || data?.serial_number?.toLowerCase() !== sn) return;
      if (data.grain !== grainIdRef.current) return;

      if (data.texture != null) {
        const next = {
          grain: data.grain,
          textureValue: data.texture,
          texture: getTextureLabel(data.texture, getGrainConfig(data.grain)),
        };
        setSavedTexture(next);
        AsyncStorage.setItem('milling_texture', JSON.stringify(next)).catch(() => { });
      }
      if (data.flow != null) navigation.setParams({ flowRate: data.flow });
    });

    const finalizeStart = () => {
      deviceFlowRef.current = { action: null, waitSeen: false };
      clearTimeout(intermediateTimerRef.current);
      startWaitingRef.current = false;
      clearTimeout(startTimeoutRef.current);
      setIsLoading(false);
      setPendingAction(null);
      setProcessState('START');
    };

    const finalizePause = () => {
      deviceFlowRef.current = { action: null, waitSeen: false };
      clearTimeout(intermediateTimerRef.current);
      clearTimeout(pauseTimeoutRef.current);
      setIsLoading(false);
      setProcessState('PAUSE');
      setPendingAction(null);
    };

    // START / PAUSE pressed on the machine display -> show "Please Wait"
    socket.on('milling_pending_update', (data) => {
      const sn = serialRef.current?.toLowerCase();
      if (sn && data?.serial_number?.toLowerCase() !== sn) return;
      if (data?.action !== 'START' && data?.action !== 'PAUSE') return;

      deviceFlowRef.current = {
        action: data.action,
        waitSeen: data.stage === 'wait',
      };
      clearTimeout(intermediateTimerRef.current);

      setPendingAction(data.action);
      setIsLoading(true);

      if (data.action === 'START') {
        startWaitingRef.current = true; // so start_status_update is accepted
        clearTimeout(startTimeoutRef.current);
        startTimeoutRef.current = setTimeout(() => {
          startWaitingRef.current = false;
          deviceFlowRef.current = { action: null, waitSeen: false };
          setIsLoading(false);
          setPendingAction(null);
          setError({
            title: 'No response',
            message: 'Machine did not confirm start. Please try again.',
          });
        }, START_TIMEOUT_MS);
      } else {
        clearTimeout(pauseTimeoutRef.current);
        pauseTimeoutRef.current = setTimeout(() => {
          deviceFlowRef.current = { action: null, waitSeen: false };
          setIsLoading(false);
          setPendingAction(null);
          setError({
            title: 'No response',
            message: 'Machine did not confirm pause. Please try again.',
          });
        }, PAUSE_TIMEOUT_MS);
      }
    });

    socket.on('pause_status_update', (data) => {
      console.log('Pause update:', data);

      const sn = serialRef.current?.toLowerCase();
      if (sn && data?.serial_number?.toLowerCase() !== sn) return;

      if (data?.status === 'pause_screen') {
        const flow = deviceFlowRef.current;
        if (flow.action === 'PAUSE' && !flow.waitSeen) {
          // Intermediate select screen right after the click: keep showing
          // "Please Wait" until "Pause In Progress" -> final select screen.
          clearTimeout(intermediateTimerRef.current);
          intermediateTimerRef.current = setTimeout(
            finalizePause,
            INTERMEDIATE_GRACE_MS
          );
          return;
        }
        finalizePause();
      }
    });

    socket.on('start_status_update', (data) => {
      console.log('Start update:', data);

      const sn = serialRef.current?.toLowerCase();
      if (sn && data?.serial_number?.toLowerCase() !== sn) return;

      // Ignore start messages we are not waiting for
      if (!startWaitingRef.current) return;

      if (data?.status === 'start_screen') {
        const flow = deviceFlowRef.current;
        if (flow.action === 'START' && !flow.waitSeen) {
          // Intermediate select screen right after the click: keep showing
          // "Please Wait" until the wait screen -> final select screen.
          clearTimeout(intermediateTimerRef.current);
          intermediateTimerRef.current = setTimeout(
            finalizeStart,
            INTERMEDIATE_GRACE_MS
          );
          return;
        }
        finalizeStart();
      }
    });

    return () => {
      clearTimeout(pauseTimeoutRef.current);
      clearTimeout(startTimeoutRef.current);
      clearTimeout(intermediateTimerRef.current);
      socket.disconnect();
      socketRef.current = null;
    };
  }, []);

  const publish = async (command) => {
    const sn = await resolveSerialNumber(route);

    console.log(`Sending ${command} to`, sn);
    const res = await sendDeviceCommand(sn, command);

    if (!res?.success) {
      throw new Error(res?.error || `Could not send ${command} to machine`);
    }
    return sn;
  };

  const handleBack = async () => {
    if (isBackBlocked) {
      setBackWarningOpen(true);
      return;
    }

    // Machine is paused: tell it we are leaving, and only navigate if publish succeeded
    if (processState === 'PAUSE') {
      setIsLoading(true);
      try {
        await publish('backButton');
      } catch (e) {
        setError({ title: "Couldn't go back", message: e.message });
        setIsLoading(false);
        return;
      }
      setIsLoading(false);
    }

    allowNavigationRef.current = true;

    const params = {
      grain: grainId,
      grainName: route?.params?.grainName,
      flowRate,
      serialNumber: route?.params?.serialNumber,
    };
    // GrainConfirmationScreen reads the numeric level from `texture`
    if (textureValue != null) params.texture = textureValue;

    navigation.navigate(GRAIN_CONFIRMATION_ROUTE, params);
  };
  handleBackRef.current = handleBack;

  const handleGoHome = () => {
    if (isBackBlocked) {
      setBackWarningOpen(true);
      return;
    }
    navigation.navigate('Main');
  };

  const handleEditTexture = async () => {
    if (textureLocked) return;

    setIsLoading(true);
    try {
      await publish('textureButtonFromStartPauseTextureScreen');
    } catch (e) {
      setError({ title: "Couldn't change texture", message: e.message });
      setIsLoading(false);
      return;
    }
    setIsLoading(false);

    allowNavigationRef.current = true;
    navigation.navigate('SetGrindTexture', {
      grain: grainId,
      grainName: route?.params?.grainName,
      textureValue,
      flowRate,
      serialNumber: route?.params?.serialNumber,
      fromMilling: true,
      processState,
    });
  };

  const handleToggleStart = async () => {
    if (sending || isLoading || processState === 'START') return;

    setPendingAction('START');
    setIsLoading(true);
    startWaitingRef.current = true;

    // Timeout is set BEFORE publish, so a fast machine reply can't race it
    clearTimeout(startTimeoutRef.current);
    startTimeoutRef.current = setTimeout(() => {
      startWaitingRef.current = false;
      setIsLoading(false);
      setPendingAction(null);
      setError({
        title: 'No response',
        message: 'Machine did not confirm start. Please try again.',
      });
    }, START_TIMEOUT_MS);

    try {
      const sn = await resolveSerialNumber(route);
      serialRef.current = sn;

      socketRef.current?.emit('start_start', { serial_number: sn });

      await publish('startGrinding');
    } catch (e) {
      startWaitingRef.current = false;
      clearTimeout(startTimeoutRef.current);
      setIsLoading(false);
      setPendingAction(null);
      setError({ title: "Couldn't start", message: e.message });
    }
  };

  const handleTogglePause = async () => {
    if (sending || isLoading) return;

    if (processState === 'PAUSE') {
      setProcessState(null);
      return;
    }

    setPendingAction('PAUSE');
    setIsLoading(true);

    // Timeout is set BEFORE publish, so a fast machine reply can't race it
    clearTimeout(pauseTimeoutRef.current);
    pauseTimeoutRef.current = setTimeout(() => {
      setIsLoading(false);
      setPendingAction(null);
      setError({
        title: 'No response',
        message: 'Machine did not confirm pause. Please try again.',
      });
    }, PAUSE_TIMEOUT_MS);

    try {
      const sn = await resolveSerialNumber(route);
      serialRef.current = sn;

      socketRef.current?.emit('start_pause', { serial_number: sn });

      await publish('pauseGrinding');
    } catch (e) {
      clearTimeout(pauseTimeoutRef.current);
      setIsLoading(false);
      setPendingAction(null);
      setError({ title: "Couldn't pause", message: e.message });
    }
  };

  const statusLabel =
    isLoading ? 'Please Wait...'
      : pendingAction === 'START' ? 'Starting'
        : pendingAction === 'PAUSE' ? 'Pausing'
          : processState === 'START' ? 'Running'
            : processState === 'PAUSE' ? 'Paused'
              : 'Ready';

  const backWarningTitle =
    pendingAction === 'START' ? 'Starting Machine'
      : pendingAction === 'PAUSE' || isLoading ? 'Pausing Machine'
        : 'Milling in Progress';

  const backWarningMessage =
    pendingAction === 'START'
      ? 'The machine is starting. Please wait until start is confirmed before leaving this screen.'
      : pendingAction === 'PAUSE' || isLoading
        ? 'The machine is currently pausing. Please wait until pause is confirmed before leaving this screen.'
        : 'The machine is currently running. Please tap PAUSE and wait for it to pause before leaving this screen.';

  return (
    <Screen background={colors.background}>
      {/* <DeviceOfflineGuard navigation={navigation} serialNumber={serialNumber} /> */}

      <MainHeader
        greeting="Machine Control"
        title="Milling"
        onBack={handleBack}
        right={
          <View style={styles.headerRight}>
            <IconButton
              name="home"
              variant="ghost"
              onPress={handleGoHome}
              accessibilityLabel="Go to home"
            />
            <HeaderMenu />
          </View>
        }
      />

      <View style={styles.body}>
        {/* ===== TOP SECTION: status + settings card ===== */}
        <View style={styles.topSection}>
          <StatusBadge
            label={statusLabel}
            variant={processState === 'PAUSE' ? 'warning' : 'info'}
            icon={processState === 'PAUSE' ? 'pause' : 'zap'}
            style={{ marginBottom: spacing.xl }}
          />

          <View style={styles.infoCard}>
            {/* Texture level chip */}
            <View style={styles.textureChip}>
              <Feather name="sliders" size={18} color={colors.primary} style={{ marginRight: spacing.sm }} />
              <Text style={styles.textureChipText}>
                {selectedTexture}
                {textureValue != null ? ` (LEVEL ${textureValue})` : ''}
              </Text>
            </View>

            <View style={styles.infoDivider} />

            {/* Grain chip on left, Change Texture button on right */}
            <View style={styles.actionRow}>
              <View style={styles.configChip}>
                <Feather name="box" size={15} color={colors.primary} style={{ marginRight: spacing.xs }} />
                <Text style={styles.configText} numberOfLines={1}>
                  {selectedGrain.toUpperCase()}
                </Text>
              </View>

              {/* Static style: START / PAUSE / loading never change how this button looks */}
              <Pressable
                onPress={handleEditTexture}
                disabled={textureLocked}
                accessibilityRole="button"
                accessibilityLabel={`Current texture: ${selectedTexture}. Tap to change texture`}
                accessibilityState={{ disabled: textureLocked }}
                style={styles.changeTextureBtn}
              >
                <Feather name="sliders" size={16} color="#FFFFFF" style={{ marginRight: spacing.xs }} />
                <Text style={styles.changeTextureText} numberOfLines={1}>
                  CHANGE TEXTURE
                </Text>
                <Feather name="chevron-right" size={16} color="#FFFFFF" style={{ marginLeft: 2 }} />
              </Pressable>
            </View>

            {showFlowRate && (
              <View style={styles.flowRow}>
                <View style={styles.configChip}>
                  <Feather name="activity" size={14} color={colors.primary} style={{ marginRight: spacing.sm }} />
                  <Text style={styles.configText}>FLOW {flowRate}%</Text>
                </View>
              </View>
            )}
          </View>
        </View>

        {/* ===== BOTTOM SECTION: prompt + controls (fills remaining space, centered) ===== */}
        <View style={styles.controlsSection}>
          <Text style={styles.prompt}>
            {isLoading ? 'Waiting for machine response...' : 'Choose an action to control milling'}
          </Text>

          <View style={styles.controlsRow}>
            <ControlButton
              variant="start"
              active={processState === 'START'}
              disabled={sending || isLoading}
              icon="play"
              label="START"
              onPress={handleToggleStart}
              iconNudge={4}
            />
            <ControlButton
              active={processState === 'PAUSE'}
              disabled={sending || isLoading}
              icon="pause"
              label="PAUSE"
              onPress={handleTogglePause}
            />
          </View>
        </View>
      </View>


      {/* Progress Dialog (Spinner Modal) */}
      <Modal
        transparent
        visible={isLoading}
        animationType="fade"
        onRequestClose={() => setBackWarningOpen(true)}
      >
        <View style={styles.loaderOverlay}>
          <View style={styles.loaderCard}>

            {/* Machine Communication Icon */}
            <View style={styles.loaderIconContainer}>
              <View style={styles.loaderMachineIcon}>
                <Feather
                  name="wifi"
                  size={18}
                  color={colors.primary}
                />

                <Feather
                  name="cpu"
                  size={30}
                  color={colors.primary}
                />
              </View>
            </View>

            {/* Popup Title */}
            <Text style={styles.loaderTitle}>
              Please Wait
            </Text>

            {/* Communication Message */}
            <Text style={styles.loaderSubtitle}>
              Connecting to the machine.{'\n'}
              Please wait...
            </Text>

            {/* Animated Progress Bar */}
            <View style={styles.loaderProgressTrack}>
              <Animated.View
                style={[
                  styles.loaderProgressFill,
                  {
                    transform: [
                      { translateX: loaderTranslateX },
                    ],
                  },
                ]}
              />
            </View>

            {/* Connection Status */}
            <View style={styles.loaderStatusRow}>
              <Feather
                name="refresh-cw"
                size={12}
                color={colors.primary}
              />

              <Text style={styles.loaderStatusText}>
                Establishing connection
              </Text>
            </View>

          </View>
        </View>
      </Modal>

      {/* Back Warning Dialog */}
      <AppDialog
        visible={backWarningOpen}
        onClose={() => setBackWarningOpen(false)}
        icon="alert-triangle"
        title={backWarningTitle}
        message={backWarningMessage}
        confirmLabel="OK"
        onConfirm={() => setBackWarningOpen(false)}
      />

      {/* Error Dialog */}
      <AppDialog
        visible={!!error}
        onClose={() => setError(null)}
        icon="alert-circle"
        title={error?.title || 'Something went wrong'}
        message={error?.message}
        confirmLabel="OK"
        onConfirm={() => setError(null)}
      />

    </Screen>
  );
};
export default MillingControlScreen;

const styles = StyleSheet.create({
  headerRight: { flexDirection: 'row', alignItems: 'center' },
  menuOverlay: { flex: 1, backgroundColor: 'transparent' },
  menuCard: {
    position: 'absolute',
    right: layout.screenPaddingHorizontal,
    minWidth: 180,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: spacing.xs,
    ...shadows.card,
  },
  menuItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.md, paddingHorizontal: spacing.lg },
  menuItemBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  menuItemText: { fontSize: 15, fontWeight: '700', color: colors.textPrimary },

  /* ---------- Layout ---------- */
  body: {
    flex: 1,
    paddingTop: 36,               // space between header (Milling) and status badge
    paddingBottom: spacing.xxl,
    paddingHorizontal: spacing.lg,
  },
  topSection: {
    alignItems: 'center',
    width: '100%',
  },
  controlsSection: {
    flex: 1,                      // takes all remaining space
    alignItems: 'center',
    justifyContent: 'flex-start', // controls start right below the card
    paddingTop: 56,               // space between card and prompt; reduce/increase to move controls up/down
  },

  /* ---------- Settings card ---------- */
  infoCard: {
    width: '100%',
    alignItems: 'center',
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.card,
  },
  infoDivider: {
    width: '100%',
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.divider,
    marginVertical: spacing.lg,
  },
  textureChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.primaryTint,
    borderWidth: 1.5,
    borderColor: colors.primaryTintBorder,
    ...shadows.subtle,
  },
  textureChipText: {
    fontSize: 16,
    fontWeight: '800',
    color: colors.primary,
    letterSpacing: 0.6,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    gap: spacing.sm,
  },
  flowRow: {
    alignItems: 'center',
    marginTop: spacing.lg,
  },
  configChip: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.primaryTint,
    borderWidth: 1,
    borderColor: colors.primaryTintBorder,
  },
  configText: { fontSize: 13, fontWeight: '800', color: colors.primary, letterSpacing: 0.4 },
  changeTextureBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: GREEN,
    borderWidth: 1.5,
    borderColor: GREEN_BORDER,
    ...shadows.subtle,
  },
  changeTextureText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: 0.4,
  },

  /* ---------- Controls ---------- */
  prompt: {
    ...typography.subtitle,
    color: colors.textSecondary,
    marginBottom: spacing.xxl,
    textAlign: 'center',
  },
  controlsRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 44 },
  controlItem: { alignItems: 'center' },
  circleWrapper: {
    width: 108,
    height: 108,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rippleRing: {
    position: 'absolute',
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: GREEN,
  },
  outerCircle: { width: 104, height: 104, borderRadius: 52, alignItems: 'center', justifyContent: 'center' },
  outerDefault: { backgroundColor: colors.primarySubtle, ...shadows.subtle },
  outerActive: { backgroundColor: colors.primary, ...shadows.button },
  innerCircle: { width: 78, height: 78, borderRadius: 39, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  innerActive: { backgroundColor: colors.primaryPressed },
  controlLabel: { marginTop: spacing.md, fontSize: 15, fontWeight: '800', color: colors.textMuted, letterSpacing: 1.5 },
  controlLabelActive: { color: colors.primary },

  // START button green shades (based on #7DC24D)
  startOuterDefault: {
    backgroundColor: GREEN_SOFT,
    borderWidth: 1.5,
    borderColor: GREEN_SOFT_BORDER,
    shadowColor: GREEN,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 8,
    elevation: 4,
  },
  startOuterActive: {
    backgroundColor: GREEN,
    borderWidth: 1.5,
    borderColor: '#9AD16F',
    shadowColor: GREEN,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4,
    shadowRadius: 14,
    elevation: 9,
  },
  startInnerDefault: {
    backgroundColor: GREEN_LIGHTEST,
    borderWidth: 1,
    borderColor: GREEN_LIGHTEST_BORDER,
  },
  startInnerActive: {
    backgroundColor: GREEN_DARK,
    borderWidth: 1,
    borderColor: GREEN_BORDER,
  },
  startLabelDefault: {
    color: GREEN,
  },
  startLabelActive: {
    color: GREEN_DARK,
  },

  // ========================================
  // Machine Communication Popup Styles
  // ========================================

  loaderOverlay: {
    flex: 1,
    backgroundColor: 'rgba(24, 17, 32, 0.48)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },

  loaderCard: {
    width: '100%',
    maxWidth: 300,
    backgroundColor: colors.surface,
    borderRadius: 24,
    paddingTop: 28,
    paddingBottom: 24,
    paddingHorizontal: 24,
    alignItems: 'center',
    justifyContent: 'center',

    shadowColor: '#281C35',
    shadowOffset: {
      width: 0,
      height: 10,
    },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 12,
  },

  /* ---------- Machine Icon ---------- */

  loaderIconContainer: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: colors.primaryTint,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 20,
  },

  loaderMachineIcon: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },

  /* ---------- Popup Text ---------- */

  loaderTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: colors.textPrimary,
    textAlign: 'center',
    letterSpacing: 0.2,
  },

  loaderSubtitle: {
    marginTop: 12,
    fontSize: 15,
    fontWeight: '400',
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 23,
  },

  /* ---------- Animated Progress Bar ---------- */

  loaderProgressTrack: {
    width: '100%',
    height: 4,
    borderRadius: 10,
    backgroundColor: colors.primaryTint,
    overflow: 'hidden',
    marginTop: 25,
  },

  loaderProgressFill: {
    width: '40%',
    height: '100%',
    backgroundColor: colors.primary,
    borderRadius: 10,
  },

  /* ---------- Connection Status ---------- */

  loaderStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 14,
  },

  loaderStatusText: {
    fontSize: 11,
    fontWeight: '500',
    color: colors.primary,
    letterSpacing: 0.2,
  },
});