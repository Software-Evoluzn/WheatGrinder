import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Image,
  Pressable,
  Modal,
  Animated,
  Easing,
  BackHandler,
} from 'react-native';

import { useFocusEffect } from '@react-navigation/native';
import Feather from 'react-native-vector-icons/Feather';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  Screen,
  MainHeader,
  IconButton,
  PrimaryButton,
  BottomActionBar,
  AppDialog,
} from './ui';

import {
  colors,
  spacing,
  radii,
  shadows,
  layout,
} from './theme';

import {
  sendDeviceCommand,
  fetchRegisteredSerialNumber,
} from '../services/deviceApi';

import DeviceOfflineGuard from '../components/DeviceOfflineGuard';
import { getGrainConfig } from '../services/grainLevels';

const BRAND_GREEN = '#7DC24D';
const BRAND_PURPLE = '#3E1A5B';

// Home screen route name (App.jsx ke <Stack.Screen name="..."> se match hona chahiye)
const HOME_ROUTE = 'Main';

// ========================M==============================
// HEADER MENU
// ======================================================

const HeaderMenu = () => {
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const insets = useSafeAreaInsets();

  const items = [
    {
      icon: 'help-circle',
      label: 'Help',
      onPress: () => setHelpOpen(true),
    },
  ];

  return (
    <>
      <IconButton
        name="more-vertical"
        variant="ghost"
        onPress={() => setOpen(true)}
        accessibilityLabel="More options"
      />

      <Modal
        transparent
        visible={open}
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <Pressable
          style={styles.menuOverlay}
          onPress={() => setOpen(false)}
        >
          <View
            style={[
              styles.menuCard,
              {
                top:
                  insets.top +
                  layout.headerContentHeight +
                  spacing.sm,
              },
            ]}
          >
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
                  pressed && {
                    backgroundColor: colors.primaryTint,
                  },
                ]}
              >
                <Feather
                  name={item.icon}
                  size={18}
                  color={colors.primary}
                  style={{ marginRight: spacing.md }}
                />

                <Text style={styles.menuItemText}>
                  {item.label}
                </Text>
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
        message="Pick the grain you want to grind, then tap NEXT to continue."
        confirmLabel="Got it"
        onConfirm={() => setHelpOpen(false)}
      />
    </>
  );
};

// ======================================================
// GRAIN CONFIGURATION
// ======================================================

const GRAINS = [
  {
    id: 'wheat',
    command: 'wheat',
    label: 'WHEAT',
    image: require('../assets/images/wheat.png'),
  },
  {
    id: 'chana_dal',
    command: 'chanaDal',
    label: 'CHANA DAL',
    image: require('../assets/images/chana_dal.png'),
  },
  {
    id: 'rice',
    command: 'rice',
    label: 'RICE',
    image: require('../assets/images/rice.png'),
  },
  {
    id: 'ragi',
    command: 'ragi',
    label: 'RAGI',
    image: require('../assets/images/ragi.png'),
  },
  {
    id: 'fada',
    command: 'fada',
    label: 'SPLITS (FADA)',
    image: require('../assets/images/splits.png'),
  },
  {
    id: 'jowar',
    command: 'jowar',
    label: 'JOWAR',
    image: require('../assets/images/jowar.png'),
  },
  {
    id: 'bajra',
    command: 'bajra',
    label: 'BAJRA',
    image: require('../assets/images/bajra.png'),
  },
  {
    id: 'masala',
    command: 'masala',
    label: 'MASALA',
    image: require('../assets/images/masala.png'),
  },
  {
    id: 'others',
    command: 'other',
    label: 'USER CHOICE',
    isOthers: true,
  },
];

// ======================================================
// RESOLVE MACHINE SERIAL NUMBER
// ======================================================

const resolveSerialNumber = async (route) => {
  const fromRoute = route?.params?.serialNumber;
  if (fromRoute) return fromRoute;

  const stored = await AsyncStorage.getItem('serial_number');
  if (stored) return stored;

  const customerId =
    (await AsyncStorage.getItem('customer_id')) ||
    route?.params?.customerId;

  if (!customerId) {
    throw new Error('User session not found. Please log in again.');
  }

  const res = await fetchRegisteredSerialNumber(customerId);
  if (!res?.success && !res?.serial_number) {
    throw new Error(res?.error || 'No registered machine found');
  }

  const serial = res.serial_number || res.data?.serial_number;
  await AsyncStorage.setItem('serial_number', serial);

  return serial;
};

// ======================================================
// SELECT GRAIN SCREEN
// ======================================================

const SelectGrainScreen = ({ navigation, route }) => {
  const [selectedGrain, setSelectedGrain] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [showSwipeHint, setShowSwipeHint] = useState(false);

  // State for the "OTHERS" technical guidance modal
  const [othersModalVisible, setOthersModalVisible] = useState(false);
  const [resolvedSerialForOthers, setResolvedSerialForOthers] = useState('');
  const [confirmingOthers, setConfirmingOthers] = useState(false);

  const insets = useSafeAreaInsets();
  const scrollRef = useRef(null);
  const swipeAnimation = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!showSwipeHint) {
      swipeAnimation.setValue(0);
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(swipeAnimation, {
          toValue: 1,
          duration: 850,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(swipeAnimation, {
          toValue: 0,
          duration: 650,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ])
    );
    animation.start();
    return () => animation.stop();
  }, [showSwipeHint, swipeAnimation]);

  const swipeTranslateY = swipeAnimation.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -8],
  });

  const swipeOpacity = swipeAnimation.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.55, 1, 0.75],
  });

  const swipeScale = swipeAnimation.interpolate({
    inputRange: [0, 1],
    outputRange: [0.98, 1.06],
  });

  const serialNumber = route?.params?.serialNumber;

  // ====================================================
  // BACK -> HOME SCREEN
  // ====================================================

  const handleBack = useCallback(() => {
    navigation.reset({
      index: 0,
      routes: [{ name: HOME_ROUTE, params: { serialNumber } }],
    });
  }, [navigation, serialNumber]);

  // Android hardware back button bhi Home par jaaye
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        handleBack();
        return true;
      });
      return () => sub.remove();
    }, [handleBack])
  );

  // ====================================================
  // SCROLL INDICATOR LOGIC
  // ====================================================

  const scrollMetrics = useRef({
    offset: 0,
    contentHeight: 0,
    viewportHeight: 0,
  });

  const updateSwipeHint = () => {
    const { offset, contentHeight, viewportHeight } = scrollMetrics.current;
    const remainingHeight = contentHeight - viewportHeight - Math.max(0, offset);
    setShowSwipeHint(viewportHeight > 0 && remainingHeight > 15);
  };

  const handleScroll = ({ nativeEvent }) => {
    scrollMetrics.current = {
      offset: nativeEvent.contentOffset.y,
      contentHeight: nativeEvent.contentSize.height,
      viewportHeight: nativeEvent.layoutMeasurement.height,
    };
    updateSwipeHint();
  };

  const handleSwipePress = () => {
    const { offset, viewportHeight, contentHeight } = scrollMetrics.current;
    const maxOffset = Math.max(0, contentHeight - viewportHeight);

    scrollRef.current?.scrollTo({
      y: Math.min(maxOffset, offset + viewportHeight * 0.65),
      animated: true,
    });
  };

  // ====================================================
  // CLEAN STONE HANDLER
  // ====================================================

  const handleCleanStone = async () => {
    if (sending) return;

    try {
      setSending(true);
      navigation.navigate('ReadyToInitiateSelfCleaning', {
        serialNumber,
        device: route?.params?.device,
      });
    } catch (e) {
      setErrorMsg(e?.message || 'Could not find registered machine');
    } finally {
      setSending(false);
    }
  };

  // ====================================================
  // NEXT BUTTON HANDLER
  // ====================================================

  const handleNext = async () => {
    if (sending) return;

    const grain = GRAINS.find((g) => g.id === selectedGrain);
    if (!grain) {
      setErrorMsg('Please select a grain.');
      return;
    }

    setSending(true);

    try {
      const activeSerial = await resolveSerialNumber(route);

      // SPECIAL FLOW FOR "OTHERS":
      // 1. Publish userChoiceOptionSelectAlert
      // 2. Show the technical guidance modal
      if (grain.id === 'others') {
        const alertRes = await sendDeviceCommand(
          activeSerial,
          'userChoiceOptionSelectAlert'
        );

        const isAlertSuccess =
          alertRes?.success ||
          alertRes?.status === 'success' ||
          alertRes?.status === 200;

        if (!isAlertSuccess) {
          throw new Error(
            alertRes?.error ||
              alertRes?.message ||
              'Could not trigger option alert on machine'
          );
        }

        setResolvedSerialForOthers(activeSerial);
        setOthersModalVisible(true);
        return;
      }

      // STANDARD FLOW FOR ALL OTHER GRAINS
      const res = await sendDeviceCommand(activeSerial, grain.command);

      const isSuccess =
        res?.success ||
        res?.status === 'success' ||
        res?.status === 200;

      if (!isSuccess) {
        throw new Error(
          res?.error ||
            res?.message ||
            'Could not send grain selection to machine'
        );
      }

      const grainConfig = getGrainConfig(grain.id);

      navigation.navigate('GrainConfirmationScreen', {
        serialNumber: activeSerial,
        grain: grain.id,
        grainCommand: grain.command,
        texture: grainConfig.default,
      });
    } catch (e) {
      setErrorMsg(e.message || 'Network error, please try again.');
    } finally {
      setSending(false);
    }
  };

  // ====================================================
  // OTHERS MODAL "OKAY" HANDLER
  // ====================================================

  const handleOthersOkay = async () => {
    if (confirmingOthers) return;
    setConfirmingOthers(true);

    try {
      const activeSerial =
        resolvedSerialForOthers || (await resolveSerialNumber(route));

      const res = await sendDeviceCommand(
        activeSerial,
        'startSetTextureSetFlowRateScreen'
      );

      const isSuccess =
        res?.success ||
        res?.status === 'success' ||
        res?.status === 200;

      if (!isSuccess) {
        throw new Error(
          res?.error ||
            res?.message ||
            'Could not proceed to texture & flow rate setup'
        );
      }

      const othersGrain = GRAINS.find((g) => g.id === 'others');
      const grainConfig = getGrainConfig('others');

      setOthersModalVisible(false);

      navigation.navigate('GrainConfirmationScreen', {
        serialNumber: activeSerial,
        grain: 'others',
        grainCommand: othersGrain?.command || 'other',
        texture: grainConfig.default,
      });
    } catch (e) {
      setOthersModalVisible(false);
      setErrorMsg(e.message || 'Network error, please try again.');
    } finally {
      setConfirmingOthers(false);
    }
  };

  // ====================================================
  // SCREEN UI
  // ====================================================

  return (
    <Screen background={colors.background}>
      <DeviceOfflineGuard
        navigation={navigation}
        serialNumber={serialNumber}
      />

      {/* HEADER */}
      <MainHeader
        greeting="Machine Setup"
        title="Select Grain"
        onBack={handleBack}
        backButtonStyle={styles.backButton}
        right={<HeaderMenu />}
      />

      {/* SCROLLABLE GRAIN LIST */}
      <View style={styles.scrollWrapper}>
        <ScrollView
          ref={scrollRef}
          style={styles.scrollView}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}
          onScroll={handleScroll}
          scrollEventThrottle={16}
          onLayout={(event) => {
            scrollMetrics.current.viewportHeight =
              event.nativeEvent.layout.height;
            updateSwipeHint();
          }}
          onContentSizeChange={(width, height) => {
            scrollMetrics.current.contentHeight = height;
            updateSwipeHint();
          }}
        >
          <Text style={styles.heading}>Choose a grain to grind</Text>

          <View style={styles.grid}>
            {GRAINS.map((item) => {
              const isSelected = selectedGrain === item.id;

              return (
                <Pressable
                  key={item.id}
                  onPress={() => setSelectedGrain(item.id)}
                  disabled={sending}
                  accessibilityRole="button"
                  accessibilityState={{
                    selected: isSelected,
                    disabled: sending,
                  }}
                  style={[
                    styles.card,
                    isSelected && styles.cardSelected,
                  ]}
                >
                  <View style={styles.thumbWrap}>
                    {item.isOthers ? (
                      <Feather
                        name="more-horizontal"
                        size={44}
                        color={colors.primary}
                      />
                    ) : (
                      <Image
                        source={item.image}
                        style={[
                          styles.thumb,
                          item.id === 'wheat' && styles.wheatThumb,
                        ]}
                        resizeMode="contain"
                      />
                    )}
                  </View>

                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    style={[
                      styles.label,
                      isSelected && styles.labelSelected,
                    ]}
                  >
                    {item.label}
                  </Text>

                  {isSelected && (
                    <View style={styles.checkDot}>
                      <Feather name="check" size={12} color="#FFFFFF" />
                    </View>
                  )}
                </Pressable>
              );
            })}
          </View>
        </ScrollView>

        {/* FLOATING TRANSPARENT SWIPE-UP INDICATOR */}
        <View pointerEvents="box-none" style={styles.swipeHintContainer}>
          {showSwipeHint && (
            <Pressable
              onPress={handleSwipePress}
              accessibilityRole="button"
              accessibilityLabel="Scroll to more grains"
              style={({ pressed }) => [
                styles.swipeHint,
                pressed && { opacity: 0.6 },
              ]}
            >
              <Animated.View
                style={{
                  opacity: swipeOpacity,
                  transform: [
                    { translateY: swipeTranslateY },
                    { scale: swipeScale },
                  ],
                }}
              >
                <Feather
                  name="chevrons-up"
                  size={32}
                  color="rgba(48, 48, 54, 0.78)"
                  style={styles.swipeIcon}
                />
              </Animated.View>
              <Text style={styles.swipeHintText}>SWIPE UP</Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* BOTTOM BUTTONS */}
      <BottomActionBar
        lift={0}
        divider={false}
        style={[
          styles.bottomBar,
          { paddingBottom: insets.bottom + 8 },
        ]}
      >
        <View style={styles.actions}>
          <Pressable
            onPress={handleCleanStone}
            disabled={sending}
            accessibilityRole="button"
            accessibilityState={{ disabled: sending }}
            style={({ pressed }) => [
              styles.cleanStoneButton,
              pressed && { opacity: 0.85 },
              sending && { opacity: 0.5 },
            ]}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={styles.cleanStoneText}
            >
              CLEAN STONE
            </Text>
          </Pressable>

          <PrimaryButton
            title={sending ? 'SENDING...' : 'NEXT'}
            icon="arrow-right"
            iconColor="#FFFFFF"
            fullWidth={false}
            style={styles.nextButtonWrapper}
            buttonStyle={styles.greenButton}
            onPress={handleNext}
            disabled={sending}
          />
        </View>
      </BottomActionBar>

      {/* OTHERS MANUAL SETTINGS GUIDANCE CARD MODAL */}
      <Modal
        transparent
        visible={othersModalVisible}
        animationType="fade"
        onRequestClose={() => {
          if (!confirmingOthers) setOthersModalVisible(false);
        }}
      >
        <View style={styles.guidanceOverlay}>
          <View style={styles.guidanceCard}>
            <View style={styles.guidanceIconWrap}>
              <Feather
                name="file-text"
                size={34}
                color={BRAND_PURPLE}
              />
            </View>

            <View style={styles.guidanceBulletRow}>
              <Feather
                name="check-square"
                size={20}
                color={BRAND_PURPLE}
                style={styles.guidanceBulletIcon}
              />
              <Text style={styles.guidanceBulletText}>
                We recommend using the Predefined Settings only
              </Text>
            </View>

            <View style={styles.guidanceBulletRow}>
              <Feather
                name="check-square"
                size={20}
                color={BRAND_PURPLE}
                style={styles.guidanceBulletIcon}
              />
              <Text style={styles.guidanceBulletText}>
                Please Use these Manual User Settings Carefully under Technical Guidance
              </Text>
            </View>

            <Pressable
              onPress={handleOthersOkay}
              disabled={confirmingOthers}
              accessibilityRole="button"
              accessibilityLabel="Okay"
              style={({ pressed }) => [
                styles.guidanceOkayButton,
                pressed && { opacity: 0.85 },
                confirmingOthers && { opacity: 0.6 },
              ]}
            >
              <Text style={styles.guidanceOkayText}>
                {confirmingOthers ? 'PLEASE WAIT...' : 'OKAY'}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* ERROR DIALOG */}
      <AppDialog
        visible={!!errorMsg}
        onClose={() => setErrorMsg('')}
        icon="alert-circle"
        title="Couldn't select grain"
        message={errorMsg}
        confirmLabel="OK"
        onConfirm={() => setErrorMsg('')}
      />
    </Screen>
  );
};

export default SelectGrainScreen;

// ======================================================
// STYLES
// ======================================================

const CARD_GAP = 12;

const styles = StyleSheet.create({
  menuOverlay: {
    flex: 1,
    backgroundColor: 'transparent',
  },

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

  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
  },

  menuItemBorder: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.divider,
  },

  menuItemText: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.textPrimary,
  },

  backButton: {
    backgroundColor: BRAND_PURPLE,
    borderColor: BRAND_PURPLE,
  },

  scrollWrapper: {
    flex: 1,
    minHeight: 0,
  },

  scrollView: {
    flex: 1,
  },

  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: spacing.md,
    paddingBottom: 16,
  },

  heading: {
    fontSize: 22,
    fontWeight: '800',
    color: colors.textPrimary,
    textAlign: 'center',
    letterSpacing: 0.2,
    marginTop: spacing.sm,
    marginBottom: spacing.xl,
  },

  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },

  card: {
    width: '48%',
    aspectRatio: 1.02,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
    paddingTop: 8,
    paddingBottom: 9,
    marginBottom: CARD_GAP,
    ...shadows.subtle,
  },

  cardSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primaryTint,
  },

  thumbWrap: {
    width: '100%',
    flex: 1,
    minHeight: 0,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
    overflow: 'hidden',
  },

  thumb: {
    width: '100%',
    height: '100%',
  },

  wheatThumb: {
    width: '100%',
    height: '100%',
    transform: [{ scale: 1.32 }],
  },

  label: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.textSecondary,
    letterSpacing: 0.4,
    textAlign: 'center',
    maxWidth: '100%',
    lineHeight: 18,
  },

  labelSelected: {
    color: colors.primary,
  },

  checkDot: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },

  swipeHintContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 4,
    height: 76,
    zIndex: 5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },

  swipeHint: {
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
    borderWidth: 0,
    borderRadius: 28,
    paddingHorizontal: 18,
    paddingVertical: 8,
  },

  swipeIcon: {
    opacity: 1,
  },

  swipeHintText: {
    color: 'rgba(48, 48, 54, 0.85)',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginTop: 0,
    textAlign: 'center',
  },

  bottomBar: {
    paddingTop: 12,
    paddingHorizontal: 20,
    gap: 0,
    marginTop: 0,
    marginBottom: 0,
    backgroundColor: colors.background,
  },

  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 0,
    marginBottom: 0,
    paddingBottom: 0,
  },

  cleanStoneButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 54,
    backgroundColor: BRAND_PURPLE,
    borderRadius: radii.lg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    ...shadows.button,
  },

  cleanStoneText: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
  },

  nextButtonWrapper: {
    flex: 1,
    minWidth: 0,
  },

  greenButton: {
    backgroundColor: BRAND_GREEN,
    minHeight: 54,
    paddingHorizontal: 8,
  },

  // OTHERS GUIDANCE MODAL STYLES
  guidanceOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },

  guidanceCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: colors.surface,
    borderRadius: radii.xl || 18,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 24,
    paddingHorizontal: 22,
    ...shadows.card,
  },

  guidanceIconWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },

  guidanceBulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 14,
  },

  guidanceBulletIcon: {
    marginRight: 10,
    marginTop: 2,
  },

  guidanceBulletText: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: colors.textPrimary,
    lineHeight: 23,
  },

  guidanceOkayButton: {
    alignSelf: 'center',
    minWidth: 160,
    minHeight: 48,
    backgroundColor: '#1E8E7E',
    borderRadius: radii.md || 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    paddingVertical: 12,
    marginTop: 12,
  },

  guidanceOkayText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
});