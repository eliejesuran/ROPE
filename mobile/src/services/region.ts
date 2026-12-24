/** Région réglée dans le téléphone (« BE »), pour compléter un numéro national. */
import { I18nManager, Platform, Settings } from 'react-native';
import { regionOf } from './phone';

export function deviceRegion(): string | null {
  const locale = Platform.OS === 'ios'
    ? Settings.get('AppleLocale')                       // Réglages › Général › Langue et région
    : I18nManager.getConstants().localeIdentifier;
  return typeof locale === 'string' ? regionOf(locale) : null;
}
