import React, { useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity,
  StyleSheet, KeyboardAvoidingView, Platform,
  ActivityIndicator, Alert, ScrollView,
} from 'react-native';
import { useAuth } from '../services/authContext';
import { openLegalPage, PRIVACY_URL, TERMS_URL } from '../services/legal';

type Step = 'phone' | 'otp';

export default function AuthScreen({ onSuccess }: { onSuccess: () => void }) {
  const { requestOtp, verifyOtp } = useAuth();
  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  // Acceptation des conditions (Apple 1.2) : obligatoire avant de recevoir le code.
  const [accepted, setAccepted] = useState(false);

  const handleRequestOtp = async () => {
    if (!phone.trim() || !accepted) return;
    setLoading(true);
    try {
      const result = await requestOtp(phone.trim());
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
    if (!code.trim()) return;
    setLoading(true);
    try {
      await verifyOtp(phone.trim(), code.trim());
      onSuccess();
    } catch (err: any) {
      Alert.alert('Code invalide', err.message);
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
        contentContainerStyle={styles.inner}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.logo}>ROPE</Text>
        <Text style={styles.tagline}>Messaging. Private. European.</Text>

        {step === 'phone' ? (
          <>
            <Text style={styles.label}>Votre numéro de téléphone</Text>
            <TextInput
              style={styles.input}
              placeholder="+32 471 23 45 67"
              placeholderTextColor="#666"
              keyboardType="phone-pad"
              value={phone}
              onChangeText={setPhone}
              autoFocus
            />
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
                <Text style={styles.link} onPress={() => openLegalPage(TERMS_URL)}>
                  conditions d'utilisation
                </Text>
                {' '}et la{' '}
                <Text style={styles.link} onPress={() => openLegalPage(PRIVACY_URL)}>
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
            >
              {loading
                ? <ActivityIndicator color="#fff" />
                : <Text style={styles.buttonText}>Recevoir le code →</Text>
              }
            </TouchableOpacity>
            <Text style={styles.hint}>
              Nous ne stockons jamais votre numéro en clair.{'\n'}
              Conformité RGPD garantie. Hébergé en UE.
            </Text>
          </>
        ) : (
          <>
            <Text style={styles.label}>Code de vérification</Text>
            {devCode && (
              <Text style={styles.devBanner}>
                🛠 DEV — Code : {devCode}
              </Text>
            )}
            <TextInput
              style={[styles.input, styles.otpInput]}
              placeholder="123456"
              placeholderTextColor="#666"
              keyboardType="number-pad"
              maxLength={6}
              value={code}
              onChangeText={setCode}
              autoFocus
            />
            <TouchableOpacity
              style={[styles.button, loading && styles.buttonDisabled]}
              onPress={handleVerifyOtp}
              disabled={loading}
            >
              {loading
                ? <ActivityIndicator color="#fff" />
                : <Text style={styles.buttonText}>Valider</Text>
              }
            </TouchableOpacity>
            <TouchableOpacity onPress={() => { setStep('phone'); setCode(''); }}>
              <Text style={styles.back}>← Changer de numéro</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0a0a0f' },
  inner: {
    flexGrow: 1, justifyContent: 'center',
    paddingHorizontal: 32, paddingTop: 32, paddingBottom: 48,
  },
  logo: {
    fontSize: 42, fontWeight: '800',
    color: '#4f9eff', letterSpacing: -1,
    marginBottom: 6,
  },
  tagline: {
    fontSize: 15, color: '#888',
    marginBottom: 48,
  },
  label: {
    fontSize: 13, color: '#aaa',
    marginBottom: 8, fontWeight: '600',
    textTransform: 'uppercase', letterSpacing: 1,
  },
  input: {
    backgroundColor: '#161622',
    borderWidth: 1, borderColor: '#2a2a40',
    borderRadius: 12,
    padding: 16, fontSize: 18,
    color: '#fff', marginBottom: 16,
  },
  otpInput: {
    fontSize: 28, textAlign: 'center',
    letterSpacing: 8,
  },
  button: {
    backgroundColor: '#4f9eff',
    borderRadius: 12, padding: 16,
    alignItems: 'center', marginBottom: 16,
  },
  buttonDisabled: { opacity: 0.5 },
  termsRow: {
    flexDirection: 'row', alignItems: 'center',
    gap: 12, paddingVertical: 4, marginBottom: 8,
  },
  checkbox: {
    width: 24, height: 24, borderRadius: 6,
    borderWidth: 1.5, borderColor: '#4f9eff',
    alignItems: 'center', justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: '#4f9eff' },
  checkmark: { color: '#fff', fontSize: 15, fontWeight: '800' },
  termsText: { flex: 1, color: '#aaa', fontSize: 14, lineHeight: 20 },
  link: { color: '#4f9eff', textDecorationLine: 'underline' },
  zeroTolerance: {
    color: '#777', fontSize: 12, lineHeight: 17,
    marginBottom: 16,
  },
  buttonText: {
    color: '#fff', fontSize: 16,
    fontWeight: '700',
  },
  hint: {
    color: '#555', fontSize: 12,
    textAlign: 'center', lineHeight: 18,
    marginTop: 16,
  },
  back: {
    color: '#4f9eff', textAlign: 'center',
    fontSize: 14, marginTop: 8,
  },
  devBanner: {
    backgroundColor: '#2a1a00',
    borderWidth: 1, borderColor: '#f90',
    borderRadius: 8, padding: 10,
    color: '#f90', fontSize: 13,
    textAlign: 'center', marginBottom: 12,
  },
});
