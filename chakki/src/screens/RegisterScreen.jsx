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

// ==========================================
// VALIDATION HELPERS
// ==========================================
// Common misspellings of popular email domains
const EMAIL_TYPO_FIXES = {
  'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gamil.com': 'gmail.com',
  'gnail.com': 'gmail.com', 'gmaill.com': 'gmail.com', 'gmail.con': 'gmail.com',
  'gmail.co': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.comm': 'gmail.com',
  'yahooo.com': 'yahoo.com', 'yaho.com': 'yahoo.com', 'yahoo.con': 'yahoo.com',
  'hotmial.com': 'hotmail.com', 'hotmail.con': 'hotmail.com',
  'outlok.com': 'outlook.com', 'outlook.con': 'outlook.com',
};

// Returns an error message, or null if the email looks valid
const validateEmail = (value) => {
  const mail = (value || '').trim().toLowerCase();
  if (!mail) return 'Please enter email';
  if (/\s/.test(mail)) return 'Email must not contain spaces';

  const parts = mail.split('@');
  if (parts.length !== 2) return 'Enter a valid email address (e.g. name@gmail.com)';
  const [local, domain] = parts;

  if (
    !local ||
    local.length > 64 ||
    !/^[a-z0-9._%+-]+$/.test(local) ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..')
  ) {
    return 'Enter a valid email address (e.g. name@gmail.com)';
  }

  const labels = domain.split('.');
  if (
    labels.length < 2 ||
    labels.some((l) => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) ||
    !/^[a-z]{2,24}$/.test(labels[labels.length - 1])
  ) {
    return 'Enter a valid email address (e.g. name@gmail.com)';
  }

  if (EMAIL_TYPO_FIXES[domain]) {
    return `Did you mean ${local}@${EMAIL_TYPO_FIXES[domain]} ?`;
  }

  // Gmail usernames: 6-30 letters, numbers or dots
  if (domain === 'gmail.com') {
    const base = local.split('+')[0];
    if (
      base.length < 6 ||
      base.length > 30 ||
      !/^[a-z0-9.]+$/.test(base) ||
      base.startsWith('.') ||
      base.endsWith('.')
    ) {
      return 'Enter a valid Gmail address (6-30 letters, numbers or dots before @)';
    }
  }

  return null;
};
const MOBILE_REGEX = /^[6-9]\d{9}$/; // Indian mobile numbers
const NAME_REGEX = /^[A-Za-z][A-Za-z .'-]{1,49}$/;

const getPasswordChecks = (pwd) => ({
  length: pwd.length >= 8,
  upper: /[A-Z]/.test(pwd),
  lower: /[a-z]/.test(pwd),
  number: /\d/.test(pwd),
  special: /[^A-Za-z0-9]/.test(pwd),
  noSpace: !/\s/.test(pwd),
});

const isPasswordStrong = (pwd) =>
  Object.values(getPasswordChecks(pwd)).every(Boolean);

const validateForm = ({ userName, mobileNumber, email, password, confirmPassword }) => {
  const errors = {};
  const name = userName.trim();
  const mail = email.trim();
  const mobile = mobileNumber.trim();

  if (!name) errors.userName = 'Please enter your name';
  else if (!NAME_REGEX.test(name)) errors.userName = 'Enter a valid name (letters only)';

  if (!mobile) errors.mobileNumber = 'Please enter mobile number';
  else if (!MOBILE_REGEX.test(mobile))
    errors.mobileNumber = 'Enter a valid 10 digit mobile number';

  const emailError = validateEmail(mail);
  if (emailError) errors.email = emailError;

  if (!password) errors.password = 'Please enter password';
  else if (!isPasswordStrong(password))
    errors.password = 'Password does not meet all the requirements below';

  if (!confirmPassword) errors.confirmPassword = 'Please confirm your password';
  else if (password !== confirmPassword)
    errors.confirmPassword = 'Passwords do not match';

  return errors;
};

// Detect "already exists" errors coming from the server
const isDuplicateError = (error) => {
  const msg = (error?.message || '').toLowerCase();
  return (
    error?.status === 409 ||
    error?.response?.status === 409 ||
    /already|exist|duplicate|registered/.test(msg)
  );
};

// Small row for the live password checklist
const Rule = ({ ok, text }) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 2 }}>
    <Feather
      name={ok ? 'check-circle' : 'circle'}
      size={13}
      color={ok ? '#2E9B3E' : '#999'}
    />
    <Text style={{ marginLeft: 6, fontSize: 12, color: ok ? '#2E9B3E' : '#777' }}>
      {text}
    </Text>
  </View>
);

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

  // Field-level errors
  const [errors, setErrors] = useState({});
  const clearError = (field) =>
    setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));

  const passwordChecks = getPasswordChecks(password);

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
    if (loading) return; // block double taps

    const formErrors = validateForm({
      userName,
      mobileNumber,
      email,
      password,
      confirmPassword,
    });

    if (Object.keys(formErrors).length > 0) {
      setErrors(formErrors);
      return;
    }
    setErrors({});

    // Only the title and OK button, no long message
    const showSuccess = () =>
      Alert.alert('Registration Successful', '', [
        { text: 'OK', onPress: () => navigation.replace('Login') },
      ]);

    try {
      setLoading(true);

      const data = await registerUser(
        userName.trim(),
        mobileNumber.trim(),
        email.trim().toLowerCase(), // A@x.com and a@x.com are the same account
        password
      );

      console.log('REGISTER RESPONSE:', data);

      if (sensorAvailable && enableBiometric && data.customer_id) {
        try {
          await rnBiometrics.deleteKeys();
          const { publicKey } = await rnBiometrics.createKeys();
          await registerBiometricOnServer(data.customer_id, publicKey);
        } catch (bioError) {
          // Account is already created, only biometric setup failed
          console.log('BIOMETRIC SETUP ERROR:', bioError);
        }
      }

      showSuccess();
    } catch (error) {
      console.log('REGISTER ERROR:', error);

      if (isDuplicateError(error)) {
        const msg = (error.message || '').toLowerCase();
        if (msg.includes('mobile') || msg.includes('phone')) {
          setErrors({ mobileNumber: 'This mobile number is already registered' });
        } else {
          setErrors({ email: 'This email is already registered. Try logging in.' });
        }
        return;
      }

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
              style={[
                styles.input,
                isCompact && styles.inputCompact,
                errors.userName && styles.inputError,
              ]}
              value={userName}
              onChangeText={(t) => {
                setUserName(t);
                clearError('userName');
              }}
              placeholder="User Name"
              placeholderTextColor="#555"
              autoCapitalize="words"
            />
            {!!errors.userName && (
              <Text style={styles.errorText}>{errors.userName}</Text>
            )}

            {/* Password */}
            <View
              style={[
                styles.passwordContainer,
                isCompact && styles.inputCompact,
                errors.password && styles.inputError,
              ]}
            >
              <TextInput
                style={styles.passwordInput}
                value={password}
                onChangeText={(t) => {
                  setPassword(t);
                  clearError('password');
                }}
                placeholder="Password"
                placeholderTextColor="#777"
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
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
            {!!errors.password && (
              <Text style={styles.errorText}>{errors.password}</Text>
            )}

            {/* Live password rules checklist */}
            {password.length > 0 && (
              <View style={styles.rulesBox}>
                <Rule ok={passwordChecks.length} text="At least 8 characters" />
                <Rule ok={passwordChecks.upper} text="One uppercase letter (A-Z)" />
                <Rule ok={passwordChecks.lower} text="One lowercase letter (a-z)" />
                <Rule ok={passwordChecks.number} text="One number (0-9)" />
                <Rule ok={passwordChecks.special} text="One special character (!@#$%...)" />
                <Rule ok={passwordChecks.noSpace} text="No spaces" />
              </View>
            )}

            {/* Confirm Password */}
            <View
              style={[
                styles.passwordContainer,
                isCompact && styles.inputCompact,
                errors.confirmPassword && styles.inputError,
              ]}
            >
              <TextInput
                style={styles.passwordInput}
                value={confirmPassword}
                onChangeText={(t) => {
                  setConfirmPassword(t);
                  clearError('confirmPassword');
                }}
                placeholder="Confirm Password"
                placeholderTextColor="#777"
                secureTextEntry={!showConfirmPassword}
                autoCapitalize="none"
                autoCorrect={false}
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
            {!!errors.confirmPassword && (
              <Text style={styles.errorText}>{errors.confirmPassword}</Text>
            )}

            {/* Email */}
            <TextInput
              style={[
                styles.input,
                isCompact && styles.inputCompact,
                errors.email && styles.inputError,
              ]}
              value={email}
              onChangeText={(t) => {
                setEmail(t);
                // once an error is showing, re-check live so it clears when fixed
                if (errors.email) {
                  const err = validateEmail(t);
                  setErrors((prev) => ({ ...prev, email: err || undefined }));
                }
              }}
              onBlur={() => {
                if (email.trim()) {
                  const err = validateEmail(email);
                  setErrors((prev) => ({ ...prev, email: err || undefined }));
                }
              }}
              placeholder="Email ID"
              placeholderTextColor="#555"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
            />
            {!!errors.email && <Text style={styles.errorText}>{errors.email}</Text>}

            {/* Mobile Number */}
            <TextInput
              style={[
                styles.input,
                isCompact && styles.inputCompact,
                errors.mobileNumber && styles.inputError,
              ]}
              value={mobileNumber}
              onChangeText={(t) => {
                setMobileNumber(t.replace(/[^0-9]/g, ''));
                clearError('mobileNumber');
              }}
              placeholder="Mobile Number"
              placeholderTextColor="#555"
              keyboardType="number-pad"
              maxLength={10}
            />
            {!!errors.mobileNumber && (
              <Text style={styles.errorText}>{errors.mobileNumber}</Text>
            )}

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

  inputError: {
    borderWidth: 1,
    borderColor: '#D32F2F',
  },

  errorText: {
    color: '#D32F2F',
    fontSize: 12,
    marginTop: -7,
    marginBottom: 9,
    marginLeft: 2,
  },

  rulesBox: {
    marginTop: -4,
    marginBottom: 10,
    paddingHorizontal: 2,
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