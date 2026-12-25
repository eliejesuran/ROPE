import React, { useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity,
  KeyboardAvoidingView, Platform,
  ActivityIndicator, Alert, ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isTransient } from '../services/api';
import { useAuth } from '../services/authContext';
import { toE164In } from '../services/phone';
import { deviceRegion } from '../services/region';
import { PRIVACY_URL, TERMS_URL } from '../services/legal';
import { openLink } from '../services/links';
import { makeStyles, useTheme, TOUCH, TOUCH_PRIMARY, INPUT_RESET } from '../services/theme';

type Step = 'phone' | 'otp';

export default function AuthScreen({ onSuccess }: { onSuccess: () => void }) {
  const { requestOtp, verifyOtp } = useAuth();
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  // Acceptation des conditions (Apple 1.2) : obligatoire avant de recevoir le code.
  const [accepted, setAccepted] = useState(false);
  // « 0470 12 34 56 » suffit : l'indicatif vient de la région du téléphone. Il
  // est montré avant l'envoi, un numéro mal complété irait à un inconnu.
  const [region] = useState(deviceRegion);
  const fullPhone = toE164In(phone, region);
  const completed = fullPhone !== null && !/^\s*(\+|00)/.test(phone);

  const handleRequestOtp = async () => {
    if (!phone.trim() || !accepted) return;
    if (!fullPhone) {
      Alert.alert(
        'Numéro invalide',
        'Vérifiez le numéro. S\'il n\'est pas de votre pays, commencez par l\'indicatif : +32 471 23 45 67.',
      );
      return;
    }
    setLoading(true);
    try {
      const result = await requestOtp(fullPhone);
      if (result.devCode) {
        setDevCode(result.devCode);
        Alert.alert(
          '🛠 Mode dev',
          `Code OTP : ${result.devCode}\n\n(En production, ce code sera envoyé par SMS)`
        );
      }
      setStep('otp');
    } catch (err: any) {
      Alert.alert('Erreur', err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (!code.trim() || !fullPhone) return;
    setLoading(true);
    try {
      await verifyOtp(fullPhone, code.trim());
      onSuccess();
    } catch (err: any) {
      Alert.alert(isTransient(err) ? 'Connexion impossible' : 'Code invalide', err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={[styles.inner, { paddingTop: insets.top + 8 }]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.logo}>ROPE</Text>
        <Text style={styles.tagline}>Messaging. Private. European.</Text>

        {step === 'phone' ? (
          <>
            <Text style={styles.label}>Votre numéro de téléphone</Text>
            <TextInput
              style={[styles.input, completed && styles.inputCompleted]}
              placeholder="+32 471 23 45 67"
              placeholderTextColor={theme.textFaint}
              keyboardType="phone-pad"
              autoComplete="tel"
              textContentType="telephoneNumber"
              accessibilityLabel="Votre numéro de téléphone"
              value={phone}
              onChangeText={setPhone}
              autoFocus
            />
            {completed && <Text style={styles.fullPhone}>Numéro complet : {fullPhone}</Text>}
            <TouchableOpacity
              style={styles.termsRow}
              onPress={() => setAccepted(a => !a)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: accepted }}
            >
              <View style={[styles.checkbox, accepted && styles.checkboxOn]}>
                {accepted && <Text style={styles.checkmark}>✓</Text>}
              </View>
              <Text style={styles.termsText}>
                J'accepte les{' '}
                <Text style={styles.link} onPress={() => openLink(TERMS_URL)}>
                  conditions d'utilisation
                </Text>
                {' '}et la{' '}
                <Text style={styles.link} onPress={() => openLink(PRIVACY_URL)}>
                  politique de confidentialité
                </Text>
                .
              </Text>
            </TouchableOpacity>
            <Text style={styles.zeroTolerance}>
              Tolérance zéro pour les contenus abusifs et le harcèlement : tout contact peut
              être signalé ou bloqué, et les comptes en cause peuvent être suspendus.
            </Text>
            <TouchableOpacity
              style={[styles.button, (loading || !accepted) && styles.buttonDisabled]}
              onPress={handleRequestOtp}
              disabled={loading || !accepted}
              accessibilityRole="button"
            >
              {loading
                ? <ActivityIndicator color={theme.onAccent} />
                : <Text style={styles.buttonText}>Recevoir le code →</Text>
              }
            </TouchableOpacity>
            <Text style={styles.hint}>
              Nos serveurs ne stockent jamais votre numéro en clair.{'\n'}
              Conformité RGPD garantie. Hébergé en UE.
            </Text>
          </>
        ) : (
          <>
            <Text style={styles.label}>Code de vérification</Text>
            <Text style={styles.forPhone}>Pour le numéro {fullPhone}</Text>
            {devCode && (
              <Text style={styles.devBanner}>
                🛠 DEV — Code : {devCode}
              </Text>
            )}
            <TextInput
              style={[styles.input, styles.otpInput]}
              placeholder="······"
              placeholderTextColor={theme.textFaint}
              keyboardType="number-pad"
              autoComplete="sms-otp"
              textContentType="oneTimeCode"
              accessibilityLabel="Code de vérification"
              maxLength={6}
              value={code}
              onChangeText={setCode}
              autoFocus
            />
            <TouchableOpacity
              style={[styles.button, loading && styles.buttonDisabled]}
              onPress={handleVerifyOtp}
              disabled={loading}
              accessibilityRole="button"
            >
              {loading
                ? <ActivityIndicator color={theme.onAccent} />
                : <Text style={styles.buttonText}>Valider</Text>
              }
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => { setStep('phone'); setCode(''); }}
              accessibilityRole="button"
            >
              <Text style={styles.back}>← Changer de numéro</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles(t => ({
  container: { flex: 1, backgroundColor: t.bg },
  inner: {
    flexGrow: 1, justifyContent: 'center',
    paddingHorizontal: 32, paddingBottom: 48,
  },
  logo: {
    fontSize: 42, fontWeight: '800',
    color: t.accent, letterSpacing: -1,
    marginBottom: 6,
  },
  tagline: { fontSize: 16, color: t.textSoft, marginBottom: 48 },
  label: {
    fontSize: 13, color: t.textSoft,
    marginBottom: 8, fontWeight: '600',
    textTransform: 'uppercase', letterSpacing: 1,
  },
  input: {
    minHeight: TOUCH_PRIMARY, backgroundColor: t.surface,
    borderWidth: 1, borderColor: t.border,
    borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12,
    fontSize: 18, ...INPUT_RESET, color: t.text, marginBottom: 16,
  },
  inputCompleted: { marginBottom: 8 },
  fullPhone: { color: t.textSoft, fontSize: 15, marginBottom: 16 },
  forPhone: { color: t.textSoft, fontSize: 15, marginBottom: 12 },
  otpInput: { fontSize: 28, textAlign: 'center', letterSpacing: 8 },
  button: {
    minHeight: TOUCH_PRIMARY, backgroundColor: t.accentFill,
    borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12,
    alignItems: 'center', justifyContent: 'center', marginBottom: 16,
  },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: t.onAccent, fontSize: 17, fontWeight: '700' },
  termsRow: {
    minHeight: TOUCH, flexDirection: 'row', alignItems: 'center',
    gap: 12, paddingVertical: 8, marginBottom: 8,
  },
  checkbox: {
    width: 28, height: 28, borderRadius: 7,
    borderWidth: 1.5, borderColor: t.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: t.accentFill, borderColor: t.accentFill },
  checkmark: { color: t.onAccent, fontSize: 17, fontWeight: '800' },
  termsText: { flex: 1, color: t.textSoft, fontSize: 15, lineHeight: 22 },
  link: { color: t.accent, textDecorationLine: 'underline' },
  zeroTolerance: { color: t.textFaint, fontSize: 13, lineHeight: 18, marginBottom: 16 },
  hint: {
    color: t.textFaint, fontSize: 13,
    textAlign: 'center', lineHeight: 18, marginTop: 16,
  },
  backBtn: { minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  back: { color: t.accent, textAlign: 'center', fontSize: 16 },
  devBanner: {
    backgroundColor: t.warnBg, borderWidth: 1, borderColor: t.ephemeral,
    borderRadius: 8, padding: 10,
    color: t.ephemeral, fontSize: 13,
    textAlign: 'center', marginBottom: 12,
  },
}));
