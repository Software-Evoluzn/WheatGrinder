import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Alert,
  StatusBar,
  useWindowDimensions,
  Image,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Feather from 'react-native-vector-icons/Feather';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import ReactNativeBiometrics from 'react-native-biometrics';
import {
  registerUser,
  registerBiometricOnServer,
} from '../services/AuthService';
import { BrandLogo } from './ui';

const SOFTEL_LOGO = require('../assets/images/Softel Millet mill logo 2.png');
const RASOI_LOGO = require('../assets/images/capture12.png');

const rnBiometrics = new ReactNativeBiometrics();

const RegisterScreen = ({ navigation }) => {
  const { height: screenH } = useWindowDimensions();
  const isCompact = screenH < 760;

  // Where the purple area starts (follows the card so the card straddles white/purple)
  const [purpleTop, setPurpleTop] = useState(Math.round(screenH * 0.55));
  const onCardLayout = (e) => {
    const { y, height } = e.nativeEvent.layout;
    setPurpleTop(Math.round(y + height * 0.78));
  };

  const [userName, setUserName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [email, setEmail] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');

  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Biometric states
  const [sensorAvailable, setSensorAvailable] = useState(false);
  const [enableBiometric, setEnableBiometric] = useState(true);

  const [loading, setLoading] = useState(false);

  useEffect(() => {
    checkSensor();
  }, []);

  const checkSensor = async () => {
    try {
      const { available } = await rnBiometrics.isSensorAvailable();
      setSensorAvailable(available);
      setEnableBiometric(available);
    } catch (e) {
      console.log('Sensor check error:', e);
      setSensorAvailable(false);
      setEnableBiometric(false);
    }
  };

  // ==========================================
  // REGISTER + BIOMETRIC SETUP
  // ==========================================
  const handleRegister = async () => {
    if (!userName.trim()) {
      Alert.alert('Error', 'Please enter your name');
      return;
    }

    if (!mobileNumber.trim()) {
      Alert.alert('Error', 'Please enter mobile number');
      return;
    }

    if (mobileNumber.trim().length !== 10) {
      Alert.alert('Error', 'Please enter a valid 10 digit mobile number');
      return;
    }

    if (!email.trim()) {
      Alert.alert('Error', 'Please enter email');
      return;
    }

    if (!password.trim()) {
      Alert.alert('Error', 'Please enter password');
      return;
    }

    if (password.length < 6) {
      Alert.alert('Error', 'Password must be at least 6 characters');
      return;
    }

    if (!confirmPassword.trim()) {
      Alert.alert('Error', 'Please confirm your password');
      return;
    }

    if (password !== confirmPassword) {
      Alert.alert('Error', 'Password and confirm password do not match');
      return;
    }

    try {
      setLoading(true);

      const data = await registerUser(
        userName,
        mobileNumber,
        email,
        password
      );

      console.log('REGISTER RESPONSE:', data);

      if (sensorAvailable && enableBiometric && data.customer_id) {
        try {
          await rnBiometrics.deleteKeys();
          const { publicKey } = await rnBiometrics.createKeys();
          await registerBiometricOnServer(data.customer_id, publicKey);

          Alert.alert(
            'Registration Successful',
            'Account created & Biometric login enabled! You can now login with Email/Password or Biometric.',
            [
              {
                text: 'OK',
                onPress: () => navigation.replace('Login'),
              },
            ]
          );
          return;
        } catch (bioError) {
          console.log('BIOMETRIC SETUP ERROR:', bioError);
          Alert.alert(
            'Account Created',
            'Account created successfully, but biometric setup could not be completed. You can still login with Email & Password.',
            [
              {
                text: 'OK',
                onPress: () => navigation.replace('Login'),
              },
            ]
          );
          return;
        }
      }

      Alert.alert(
        'Registration Successful',
        data.message || 'Account created successfully',
        [
          {
            text: 'OK',
            onPress: () => {
              navigation.replace('Login');
            },
          },
        ]
      );
    } catch (error) {
      console.log('REGISTER ERROR:', error);
      Alert.alert(
        'Registration Failed',
        error.message || 'Unable to create account'
      );
    } finally {
      setLoading(false);
    }
  };

  // ==========================================
  // UI
  // ==========================================
  return (
    <SafeAreaView
      style={styles.container}
      edges={['top', 'bottom', 'left', 'right']}
    >
      <StatusBar
        barStyle="dark-content"
        backgroundColor="transparent"
        translucent
      />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 20}
      >
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.scrollContainer}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          bounces={true}
          nestedScrollEnabled={true}
        >
          {/* Purple area behind the lower part of the card */}
          <View style={[styles.purpleBg, { top: purpleTop }]} />

          {/* Softel logo above Rasoi Shop logo with "by" in between */}
          <View style={[styles.logoWrap, isCompact && styles.logoWrapCompact]}>
            <Image
              source={SOFTEL_LOGO}
              style={[styles.millLogo, isCompact && styles.millLogoCompact]}
              resizeMode="contain"
            />
            <Text style={[styles.byText, isCompact && styles.byTextCompact]}>by</Text>
            <View style={styles.rasoiLogoWrap}>
              <BrandLogo
                source={RASOI_LOGO}
                ratio={320 / 60}
                variant="header"
              />
            </View>
          </View>

          {/* Sign Up card */}
          <View
            style={[styles.registerCard, isCompact && styles.registerCardCompact]}
            onLayout={onCardLayout}
          >
            <Text style={[styles.registerTitle, isCompact && styles.registerTitleCompact]}>
              Sign Up
            </Text>

            {/* User Name */}
            <TextInput
              style={[styles.input, isCompact && styles.inputCompact]}
              value={userName}
              onChangeText={setUserName}
              placeholder="User Name"
              placeholderTextColor="#555"
              autoCapitalize="words"
            />

            {/* Password */}
            <View style={[styles.passwordContainer, isCompact && styles.inputCompact]}>
              <TextInput
                style={styles.passwordInput}
                value={password}
                onChangeText={setPassword}
                placeholder="Password"
                placeholderTextColor="#777"
                secureTextEntry={!showPassword}
              />
              <TouchableOpacity
                onPress={() => setShowPassword(!showPassword)}
                style={styles.eyeButton}
              >
                <Feather
                  name={showPassword ? 'eye-off' : 'eye'}
                  size={19}
                  color="#222"
                />
              </TouchableOpacity>
            </View>

            {/* Confirm Password */}
            <View style={[styles.passwordContainer, isCompact && styles.inputCompact]}>
              <TextInput
                style={styles.passwordInput}
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                placeholder="Confirm Password"
                placeholderTextColor="#777"
                secureTextEntry={!showConfirmPassword}
              />
              <TouchableOpacity
                onPress={() => setShowConfirmPassword(!showConfirmPassword)}
                style={styles.eyeButton}
              >
                <Feather
                  name={showConfirmPassword ? 'eye-off' : 'eye'}
                  size={19}
                  color="#222"
                />
              </TouchableOpacity>
            </View>

            {/* Email */}
            <TextInput
              style={[styles.input, isCompact && styles.inputCompact]}
              value={email}
              onChangeText={setEmail}
              placeholder="Email ID"
              placeholderTextColor="#555"
              keyboardType="email-address"
              autoCapitalize="none"
            />

            {/* Mobile Number */}
            <TextInput
              style={[styles.input, isCompact && styles.inputCompact]}
              value={mobileNumber}
              onChangeText={setMobileNumber}
              placeholder="Mobile Number"
              placeholderTextColor="#555"
              keyboardType="phone-pad"
              maxLength={10}
            />

            {/* Enable Biometric Option */}
            {sensorAvailable && (
              <TouchableOpacity
                style={styles.biometricCheckboxRow}
                onPress={() => setEnableBiometric(!enableBiometric)}
                activeOpacity={0.7}
              >
                <Feather
                  name={enableBiometric ? 'check-square' : 'square'}
                  size={20}
                  color="#55327A"
                />
                <MaterialCommunityIcons
                  name="fingerprint"
                  size={20}
                  color="#55327A"
                />
                <Text style={styles.biometricCheckboxLabel}>
                  Enable Biometric Login
                </Text>
              </TouchableOpacity>
            )}

            {/* Sign Up Button */}
            <TouchableOpacity
              style={[styles.signupButton, isCompact && styles.signupButtonCompact]}
              onPress={handleRegister}
              disabled={loading}
              activeOpacity={0.8}
            >
              <Text style={styles.signupButtonText}>
                {loading ? 'Creating Account...' : 'SIGN UP'}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Back to Login (on purple) */}
          <View
            style={[
              styles.loginLinkContainer,
              isCompact && styles.loginLinkContainerCompact,
            ]}
          >
            <Text style={styles.loginLinkText}>Already Registered?</Text>
            <TouchableOpacity
              style={styles.loginLinkButton}
              onPress={() => navigation.replace('Login')}
            >
              <Text style={styles.loginLinkButtonText}>LOGIN</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

export default RegisterScreen;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },

  scrollContainer: {
    flexGrow: 1,
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    paddingBottom: 56,
  },

  purpleBg: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#55327A',
  },

  logoWrap: {
    alignItems: 'center',
    paddingTop: 8,
    paddingBottom: 14,
  },

  logoWrapCompact: {
    paddingTop: 6,
    paddingBottom: 10,
  },

  millLogo: {
    width: 230,
    height: 82,
    marginBottom: 8,
  },

  millLogoCompact: {
    width: 200,
    height: 68,
    marginBottom: 4,
  },

  byText: {
    fontSize: 13,
    fontStyle: 'italic',
    fontWeight: '400',
    color: '#666666',
    marginVertical: 2,
    letterSpacing: 0.4,
  },

  byTextCompact: {
    fontSize: 12,
    marginVertical: 2,
  },

  rasoiLogoWrap: {
    transform: [{ scale: 0.88 }],
  },

  registerCard: {
    width: '88%',
    maxWidth: 340,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 8,
  },

  registerCardCompact: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 16,
  },

  registerTitle: {
    fontSize: 24,
    fontWeight: '400',
    color: '#111111',
    textAlign: 'center',
    marginBottom: 14,
  },

  registerTitleCompact: {
    fontSize: 21,
    marginBottom: 10,
  },

  input: {
    height: 44,
    backgroundColor: '#E9E9E9',
    borderRadius: 8,
    paddingHorizontal: 14,
    fontSize: 14,
    color: '#222222',
    marginBottom: 11,
  },

  inputCompact: {
    height: 40,
    marginBottom: 8,
  },

  passwordContainer: {
    height: 44,
    backgroundColor: '#E9E9E9',
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 14,
    paddingRight: 10,
    marginBottom: 11,
  },

  passwordInput: {
    flex: 1,
    fontSize: 14,
    color: '#222222',
    paddingVertical: 0,
  },

  eyeButton: {
    padding: 4,
  },

  biometricCheckboxRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
    paddingVertical: 2,
  },

  biometricCheckboxLabel: {
    color: '#333333',
    fontSize: 13,
    fontWeight: '500',
  },

  signupButton: {
    height: 46,
    backgroundColor: '#7DC24D',
    borderRadius: 9,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 4,
  },

  signupButtonCompact: {
    height: 42,
  },

  signupButtonText: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
  },

  loginLinkContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
    gap: 14,
  },

  loginLinkContainerCompact: {
    marginTop: 14,
  },

  loginLinkText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '500',
  },

  loginLinkButton: {
    backgroundColor: '#7DC24D',
    borderWidth: 1,
    borderColor: '#7DC24D',
    borderRadius: 5,
    paddingHorizontal: 20,
    paddingVertical: 6,
  },

  loginLinkButtonText: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
  },
});        