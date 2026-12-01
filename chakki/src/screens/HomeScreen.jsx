import React, { useEffect, useState, useRef } from 'react';
import {
    View,
    Text,
    StyleSheet,
    StatusBar,
    FlatList,
    Image,
    ActivityIndicator,
    RefreshControl,
    Alert
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { io } from 'socket.io-client';
import { useAppTheme } from '../services/theme';
import { colors, spacing, radii, typography, shadows, layout } from './theme';
import IP_CONFIG from '../services/ip.json';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MainHeader, Eyebrow, StatusBadge, PrimaryButton, PillButton, IconButton } from './ui';
import { sendDeviceCommand } from '../services/deviceApi';
const BRAND_GREEN = '#7DC24d';
const ADD_PRODUCT_PURPLE = '#55327A';
const API_BASE_URL = IP_CONFIG.BASE_URL;

const HomeScreen = ({ navigation, route }) => {
    const { isDark } = useAppTheme();

    const [devices, setDevices] = useState([]);
    const [loading, setLoading] = useState(true);
    const [connectingSerial, setConnectingSerial] = useState(null);
    const [refreshing, setRefreshing] = useState(false);
    const socketRef = useRef(null);

    // Fetch user's registered devices list
    // HomeScreen.js me fetchUserDevices update karein
    const fetchUserDevices = async (silent = false) => {
        try {
            if (!silent) setLoading(true);

            let customerId = route?.params?.customer_id;
            if (!customerId) {
                customerId = await AsyncStorage.getItem('customer_id');
            }
            if (!customerId) return;

            const response = await fetch(`${API_BASE_URL}/customer-products/${customerId}`);
            const data = await response.json();

            if (response.ok) {
                const fetchedDevices = (data.devices || []).map(dev => ({
                    ...dev,
                    // Make sure is_online from DB maps correctly on initial load
                    status: dev.is_online === 1 || dev.status === 'online' ? 'online' : 'offline'
                }));

                setDevices(fetchedDevices);

                if (socketRef.current && socketRef.current.connected) {
                    fetchedDevices.forEach((dev) => {
                        socketRef.current.emit('get_device_status', { serial_number: dev.serial_number });
                    });
                }
            }
        } catch (error) {
            console.error('Error fetching devices:', error);
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    };

    // 2. Real-Time Socket setup for status updates
    useEffect(() => {
        const socket = io(API_BASE_URL, {
            transports: ['websocket'],
            reconnection: true,
            reconnectionDelay: 1000,
        });

        socketRef.current = socket;

        socket.on('connect', () => {
            // Request latest in-memory statuses for all currently loaded devices on socket connect
            setDevices((currentDevices) => {
                currentDevices.forEach((dev) => {
                    socket.emit('get_device_status', { serial_number: dev.serial_number });
                });
                return currentDevices;
            });
        });

        // Listen for real-time status changes
        socket.on('device_status_update', ({ serial_number, status }) => {
            if (!serial_number) return;
            if (status !== 'online' && status !== 'offline') return; // ignore raw messages

            setDevices((prevDevices) =>
                prevDevices.map((device) =>
                    device.serial_number.toLowerCase() === serial_number.toLowerCase()
                        ? { ...device, status }
                        : device
                )
            );
        });

        return () => {
            socket.disconnect();
        };
    }, []);

    // 3. Screen focus event listener
    useEffect(() => {
        const unsub = navigation?.addListener('focus', () => {
            fetchUserDevices(true);
        });
        return unsub;
    }, [navigation]);

    const onRefresh = () => {
        setRefreshing(true);
        fetchUserDevices(true);
    };

    const handleControlDevice = async (item) => {
        if (item.status !== 'online') {
            Alert.alert(
                'Device Offline',
                'Device is offline. Please bring the device online first, then control it.'
            );
            return;
        }

        // Double tap se command do baar na jaye
        if (connectingSerial) return;
        setConnectingSerial(item.serial_number);

        try {
            const res = await sendDeviceCommand(item.serial_number, 'pleaseEnsureCollectionScreen');

            if (!res?.success) {
                throw new Error(res?.error || 'Could not send command to machine');
            }

            navigation.navigate('CollectionCloth', {
                device: item,
                serialNumber: item.serial_number,
            });
        } catch (e) {
            Alert.alert("Couldn't connect to device", e.message);
        } finally {
            setConnectingSerial(null);
        }
    };

    const renderDeviceItem = ({ item }) => {
        const isReady = item.is_active;
        const isOnline = item.status === 'online';

        return (
            <View style={styles.cardWrapper}>
                <View style={styles.toolCard}>
                    {/* Header Image Frame */}
                    <View style={styles.imageFrame}>
                        <Image
                            source={require('../assets/images/grinder.png')}
                            style={styles.toolImage}
                            resizeMode="cover"
                        />
                        {/* Status Badges */}
                        <View style={styles.badgeFloat}>
                            <StatusBadge
                                label={isReady ? 'Warranty Active' : 'Expired'}
                                variant={isReady ? 'success' : 'danger'}
                                icon={isReady ? 'check-circle' : 'alert-circle'}
                            />

                            {/* Real-Time Socket Status Badge */}
                            <View
                                style={[
                                    styles.statusBadge,
                                    { backgroundColor: isOnline ? '#2e7d32' : '#c62828' },
                                ]}
                            >
                                <View
                                    style={[
                                        styles.dot,
                                        { backgroundColor: isOnline ? '#4caf50' : '#ef5350' },
                                    ]}
                                />
                                <Text style={styles.statusBadgeText}>
                                    {isOnline ? 'ONLINE' : 'OFFLINE'}
                                </Text>
                            </View>
                        </View>
                    </View>

                    {/* Card Content Body */}
                    <View style={styles.toolBody}>
                        <Eyebrow>{item.model_number}</Eyebrow>
                        <Text style={styles.toolTitle}>{item.product_name}</Text>

                        {/* Meta Details */}
                        <View style={styles.metaContainer}>
                            <View style={styles.metaRow}>
                                <Text style={styles.metaLabel}>DEVICE ID / SN:</Text>
                                <Text style={styles.metaValue}>{item.serial_number}</Text>
                            </View>
                            <View style={styles.metaRow}>
                                <Text style={styles.metaLabel}>MAC ADDRESS:</Text>
                                <Text style={styles.metaValue}>{item.mac_id}</Text>
                            </View>
                            <View style={styles.metaRow}>
                                <Text style={styles.metaLabel}>WARRANTY TILL:</Text>
                                <Text style={styles.metaValue}>{item.warranty_expiry}</Text>
                            </View>
                        </View>

                        <PrimaryButton
                            title={connectingSerial === item.serial_number ? 'CONNECTING...' : 'CONTROL DEVICE'}
                            icon="arrow-right"
                            onPress={() => handleControlDevice(item)}
                            style={{ marginTop: spacing.lg }}
                        />
                    </View>
                </View>
            </View>
        );
    };

    return (
        <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
            <StatusBar
                barStyle={isDark ? 'light-content' : 'dark-content'}
                backgroundColor={colors.background}
            />

            <MainHeader
                greeting="Welcome back"
                title="MY DEVICES"
                right={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                        <PillButton
                            title="Add Product"
                            icon="plus"
                            buttonStyle={styles.addProductButton}
                            onPress={() => navigation.navigate('Product Register')}
                        />
                        <IconButton
                            name="user"
                            variant="solid"
                            onPress={() => navigation?.navigate('SettingsScreen')}
                            accessibilityLabel="Settings"
                        />
                    </View>
                }
            />
            {loading ? (
                <View style={styles.centerContainer}>
                    <ActivityIndicator size="large" color={colors.primary} />
                </View>
            ) : (
                <FlatList
                    data={devices}
                    keyExtractor={(item) => item.id.toString()}
                    renderItem={renderDeviceItem}
                    extraData={[devices , connectingSerial]}
                    contentContainerStyle={styles.scrollContent}
                    showsVerticalScrollIndicator={false}
                    refreshControl={
                        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
                    }
                    ListHeaderComponent={
                        <View style={styles.bannerCard}>
                            <Image
                                source={require('../assets/images/capture.png')}
                                style={styles.logoImage}
                                resizeMode="contain"
                            />
                            <Text style={styles.tagline}>Smart Home Automation Products</Text>
                        </View>
                    }
                    ListEmptyComponent={
                        <View style={styles.emptyContainer}>
                            <Text style={styles.emptyText}>No registered devices found.</Text>
                        </View>
                    }
                />
            )}
        </SafeAreaView>
    );
};

export default HomeScreen;

const styles = StyleSheet.create({
    safe: {
        flex: 1,
        backgroundColor: colors.background,
    },
    addProductButton: {
        backgroundColor: ADD_PRODUCT_PURPLE,
        borderColor: ADD_PRODUCT_PURPLE,
    },
    scrollContent: {
        paddingHorizontal: layout.screenPaddingHorizontal,
        paddingBottom: spacing.huge,
    },
    centerContainer: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    bannerCard: {
        alignItems: 'center',
        paddingTop: spacing.md,
        paddingBottom: spacing.lg,
    },
    logoImage: {
        height: 120,
        width: 400,
        marginBottom: spacing.xs,
    },
    tagline: {
        ...typography.caption,
        color: colors.textMuted,
        fontWeight: '600',
        letterSpacing: 0.3,
    },
    cardWrapper: {
        width: '100%',
        marginBottom: spacing.xl,
    },
    toolCard: {
        backgroundColor: colors.surface,
        borderRadius: radii.xxl,
        borderWidth: 1,
        borderColor: colors.border,
        overflow: 'hidden',
        ...shadows.card,
    },
    imageFrame: {
        width: '100%',
        height: 180,
        backgroundColor: colors.primaryTint,
    },
    toolImage: {
        width: '100%',
        height: '100%',
    },
    badgeFloat: {
        position: 'absolute',
        top: spacing.md,
        left: spacing.md,
        right: spacing.md,
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
    },
    statusBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 12,
    },
    dot: {
        width: 8,
        height: 8,
        borderRadius: 4,
        marginRight: 6,
    },
    statusBadgeText: {
        color: '#ffffff',
        fontSize: 10,
        fontWeight: '700',
        letterSpacing: 0.5,
    },
    toolBody: {
        padding: spacing.xl,
    },
    toolTitle: {
        ...typography.title,
        color: colors.textPrimary,
        marginTop: spacing.xs,
        fontSize: 20,
        fontWeight: '700',
    },
    metaContainer: {
        backgroundColor: colors.background,
        borderRadius: radii.md,
        padding: spacing.md,
        marginTop: spacing.md,
        borderWidth: 1,
        borderColor: colors.border,
    },
    metaRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        marginBottom: 6,
    },
    metaLabel: {
        fontSize: 11,
        fontWeight: '700',
        color: colors.textMuted,
        letterSpacing: 0.5,
    },
    metaValue: {
        fontSize: 12,
        fontWeight: '600',
        color: colors.textPrimary,
    },
    emptyContainer: {
        padding: spacing.xxl,
        alignItems: 'center',
    },
    emptyText: {
        ...typography.body,
        color: colors.textMuted,
    },
});