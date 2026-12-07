// =============================================================================
//  ResetPasswordScreen
//  - Strong password rules (same as Sign Up and the backend):
//    8+ chars, upper, lower, number, special character, no spaces
//  - Live checklist while typing
//  - Inline error messages under each field
// =============================================================================
import React, { useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  StatusBar,
  TextInput,
  TouchableOpacity,
  Image,
  Keyboard,
  TouchableWithoutFeedback,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Feather from 'react-native-vector-icons/Feather';

import IP_CONFIG from '../services/ip.json';
import { PrimaryButton, AppFooter } from './ui';
import { colors, spacing, radii, typography, shadows } from './theme';

const API_BASE_URL = IP_CONFIG.BASE_URL;

// ==========================================
// PASSWORD VALIDATION
// ==========================================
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

// Compact row for the live checklist
const Rule = ({ ok, text }) => (
  <View style={styles.ruleItem}>
    <Feather
      name={ok ? 'check-circle' : 'circle'}
      size={12}
      color={ok ? '#2E9B3E' : colors.textMuted}
    />
    <Text style={[styles.ruleText, ok && styles.ruleTextOk]}>{text}</Text>
  </View>
);

const ResetPasswordScreen = ({ route, navigation }) => {
  // Receive params passed from VerifyOtpScreen
  const email = (route?.params?.email || '').trim().toLowerCase();
  const otp = route?.params?.otp || '';

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});

  // Toggle visible passwords
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const checks = getPasswordChecks(newPassword);

  const clearError = (field) =>
    setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));

  const handleResetPassword = async () => {
    if (loading) return; // block double taps

    // 1. Client-side validations
    if (!email || !otp) {
      Alert.alert('Error', 'Session expired. Please restart the forgot password process.');
      return;
    }

    const formErrors = {};

    if (!newPassword) formErrors.newPassword = 'Please enter a new password';
    else if (!isPasswordStrong(newPassword))
      formErrors.newPassword = 'Password does not meet all the requirements below';

    if (!confirmPassword) formErrors.confirmPassword = 'Please confirm your password';
    else if (newPassword !== confirmPassword)
      formErrors.confirmPassword = 'Passwords do not match';

    if (Object.keys(formErrors).length > 0) {
      setErrors(formErrors);
      return;
    }
    setErrors({});

    setLoading(true);

    try {
      // 2. Call Flask backend endpoint `/reset-password`
      const response = await fetch(`${API_BASE_URL}/reset-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: email,
          otp: otp,
          new_password: newPassword,
        }),
      });

      const data = await response.json();

      if (response.ok) {
        Alert.alert('Success', data.message || 'Password successfully reset!', [
          {
            text: 'Login Now',
            onPress: () => {
              if (navigation?.navigate) {
                navigation.navigate('Login');
              }
            },
          },
        ]);
      } else {
        // Show server password-rule errors under the field, others as an alert
        if (response.status === 400 && /password/i.test(data.error || '')) {
          setErrors({ newPassword: data.error });
        } else {
          Alert.alert('Error', data.error || 'Failed to reset password.');
        }
      }
    } catch (error) {
      console.error('Reset Password Error:', error);
      Alert.alert('Error', 'Unable to connect to server. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleBackToLogin = () => {
    if (navigation?.navigate) {
      navigation.navigate('LoginScreen');
    }
  };

  return (
    <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
      <SafeAreaView style={styles.safeArea}>
        <StatusBar barStyle="dark-content" backgroundColor={colors.surface} />

        <View style={styles.mainContainer}>
          {/* TOP SECTION WITH LOGO */}
          <View style={styles.topSection}>
            <View style={styles.logoContainer}>
              <Image
                source={require('../assets/images/capture.png')}
                style={styles.logoImage}
                resizeMode="contain"
              />
            </View>
          </View>

          {/* BOTTOM PURPLE SECTION */}
          <View style={styles.bottomSection}>
            <TouchableOpacity onPress={handleBackToLogin} activeOpacity={0.7}>
              <Text style={styles.backToLoginText}>
                Remember your password? <Text style={styles.loginBoldText}>Login</Text>
              </Text>
            </TouchableOpacity>

            <AppFooter variant="onDark" inline />
          </View>

          {/* FLOATING RESET PASSWORD CARD */}
          <View style={styles.cardContainer}>
            <Text style={styles.cardTitle}>Reset Password</Text>
            <Text style={styles.cardSubtitle}>Create a new password for your account</Text>

            {/* NEW PASSWORD INPUT */}
            <View
              style={[
                styles.inputContainer,
                errors.newPassword && styles.inputContainerError,
              ]}
            >
              <TextInput
                style={styles.passwordInput}
                placeholder="New Password"
                placeholderTextColor={colors.textMuted}
                value={newPassword}
                onChangeText={(t) => {
                  setNewPassword(t);
                  clearError('newPassword');
                }}
                secureTextEntry={!showNewPassword}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!loading}
              />
              <TouchableOpacity
                style={styles.eyeButton}
                onPress={() => setShowNewPassword(!showNewPassword)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Feather name={showNewPassword ? 'eye-off' : 'eye'} size={18} color={colors.primary} />
              </TouchableOpacity>
            </View>
            {!!errors.newPassword && (
              <Text style={styles.errorText}>{errors.newPassword}</Text>
            )}

            {/* LIVE PASSWORD RULES CHECKLIST */}
            {newPassword.length > 0 && (
              <View style={styles.rulesBox}>
                <Rule ok={checks.length} text="8+ characters" />
                <Rule ok={checks.upper} text="Uppercase (A-Z)" />
                <Rule ok={checks.lower} text="Lowercase (a-z)" />
                <Rule ok={checks.number} text="Number (0-9)" />
                <Rule ok={checks.special} text="Special (!@#$%)" />
                <Rule ok={checks.noSpace} text="No spaces" />
              </View>
            )}

            {/* CONFIRM PASSWORD INPUT */}
            <View
              style={[
                styles.inputContainer,
                errors.confirmPassword && styles.inputContainerError,
              ]}
            >
              <TextInput
                style={styles.passwordInput}
                placeholder="Confirm New Password"
                placeholderTextColor={colors.textMuted}
                value={confirmPassword}
                onChangeText={(t) => {
                  setConfirmPassword(t);
                  clearError('confirmPassword');
                }}
                secureTextEntry={!showConfirmPassword}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!loading}
              />
              <TouchableOpacity
                style={styles.eyeButton}
                onPress={() => setShowConfirmPassword(!showConfirmPassword)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Feather name={showConfirmPassword ? 'eye-off' : 'eye'} size={18} color={colors.primary} />
              </TouchableOpacity>
            </View>
            {!!errors.confirmPassword && (
              <Text style={styles.errorText}>{errors.confirmPassword}</Text>
            )}

            {/* SUBMIT BUTTON */}
            <PrimaryButton
              title="Update Password"
              onPress={handleResetPassword}
              loading={loading}
              disabled={loading}
              style={{ marginTop: spacing.xs }}
            />
          </View>
        </View>
      </SafeAreaView>
    </TouchableWithoutFeedback>
  );
};

export default ResetPasswordScreen;

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  mainContainer: {
    flex: 1,
    position: 'relative',
  },

  /* TOP HALF (WHITE BACKGROUND) */
  topSection: {
    height: '42%',
    backgroundColor: colors.surface,
    justifyContent: 'center',
    alignItems: 'center',
    paddingBottom: 40,
  },
  logoContainer: {
    width: 220,
    height: 70,
    justifyContent: 'center',
    alignItems: 'center',
  },
  logoImage: {
    width: '100%',
    height: '100%',
  },

  /* BOTTOM HALF (BRAND PURPLE BACKGROUND) */
  bottomSection: {
    height: '58%',
    backgroundColor: colors.primary,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 200, // extra space: the card is taller now (checklist + errors)
    paddingBottom: spacing.xxl,
  },
  backToLoginText: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: 14,
    fontWeight: '500',
  },
  loginBoldText: {
    color: colors.textOnPrimary,
    fontWeight: '700',
  },

  /* OVERLAY CARD DESIGN */
  cardContainer: {
    position: 'absolute',
    top: '20%',
    left: '8%',
    right: '8%',
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.xl,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.card,
  },
  cardTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: colors.textPrimary,
    textAlign: 'center',
    marginBottom: spacing.xs,
    letterSpacing: 0.2,
  },
  cardSubtitle: {
    ...typography.body,
    fontSize: 13,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.lg,
    lineHeight: 18,
  },

  /* INPUT CONTAINERS */
  inputContainer: {
    width: '100%',
    height: 52,
    backgroundColor: colors.surfaceAlt,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md,
  },
  inputContainerError: {
    borderColor: '#D32F2F',
  },
  passwordInput: {
    flex: 1,
    height: '100%',
    fontSize: 15,
    fontWeight: '500',
    color: colors.textPrimary,
  },
  eyeButton: {
    paddingLeft: spacing.md,
  },

  /* ERRORS + CHECKLIST */
  errorText: {
    color: '#D32F2F',
    fontSize: 12,
    marginTop: -spacing.sm,
    marginBottom: spacing.sm,
    marginLeft: 2,
  },
  rulesBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: -spacing.xs,
    marginBottom: spacing.md,
  },
  ruleItem: {
    width: '50%',
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 3,
  },
  ruleText: {
    marginLeft: 5,
    fontSize: 11,
    color: colors.textMuted,
  },
  ruleTextOk: {
    color: '#2E9B3E',
  },
});