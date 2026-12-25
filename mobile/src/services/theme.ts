/**
 * Apparence : jour ou nuit, selon le réglage du téléphone (app.json,
 * userInterfaceStyle « automatic »), et tailles des zones tactiles.
 *
 * Contrastes vérifiés par theme.test.ts : 4,5:1 au moins pour tout texte
 * (WCAG 2.2, niveau AA), dans les deux modes.
 */
import { Platform, StyleSheet, useColorScheme } from 'react-native';

export interface Theme {
  dark: boolean;
  bg: string;
  surface: string;         // champs, feuilles
  raised: string;          // boutons secondaires posés sur une feuille
  border: string;
  line: string;            // séparateurs
  text: string;
  textSoft: string;        // texte secondaire
  textFaint: string;       // heures, indications
  accent: string;          // liens, icônes
  accentFill: string;      // fond des boutons principaux
  onAccent: string;
  avatar: string;
  bubbleMine: string;
  bubbleTheirs: string;
  danger: string;
  ok: string;
  ephemeral: string;
  star: string;
  starOff: string;         // étoile non obtenue
  infoBg: string;
  warnBg: string;
  errorBg: string;
  backdrop: string;
}

export const darkTheme: Theme = {
  dark: true,
  bg: '#0a0a0f', surface: '#161622', raised: '#22223a', border: '#34344e', line: '#1c1c2c',
  text: '#ffffff', textSoft: '#b4b4c0', textFaint: '#9292a2',
  accent: '#6aaeff', accentFill: '#2468c4', onAccent: '#ffffff', avatar: '#1a2a4a',
  bubbleMine: '#1a3a6a', bubbleTheirs: '#1e1e32',
  danger: '#ff8585', ok: '#62b962', ephemeral: '#eb9a7c', star: '#ffc83d', starOff: '#44445e',
  infoBg: '#0f1a2e', warnBg: '#221b06', errorBg: '#2a1206',
  backdrop: 'rgba(0,0,0,0.6)',
};

export const lightTheme: Theme = {
  dark: false,
  bg: '#ffffff', surface: '#f2f3f7', raised: '#e6e9f1', border: '#cdd1dc', line: '#e7e9ef',
  text: '#11131a', textSoft: '#4c5160', textFaint: '#5d6271',
  accent: '#0b5cc4', accentFill: '#0b5cc4', onAccent: '#ffffff', avatar: '#dce8fa',
  bubbleMine: '#d5e6ff', bubbleTheirs: '#eceef3',
  danger: '#b3261e', ok: '#1f6b2c', ephemeral: '#9a3d14', star: '#eba900', starOff: '#d0d4de',
  infoBg: '#e8f0fc', warnBg: '#fff4d6', errorBg: '#fde9e2',
  backdrop: 'rgba(0,0,0,0.4)',
};

/**
 * Côté minimal d'une zone tactile : 44 pt chez Apple (Human Interface
 * Guidelines), 48 dp chez Google (Material 3). Toujours en minHeight : le
 * bouton grandit avec la taille de texte choisie dans le téléphone.
 */
export const TOUCH = Platform.OS === 'android' ? 48 : 44;
/** Boutons d'action principaux, pleine largeur. */
export const TOUCH_PRIMARY = 52;

/**
 * À mettre dans le style de chaque TextInput : iOS réutilise les champs natifs
 * d'un écran à l'autre, et l'espacement du code SMS déteignait sur les suivants.
 */
export const INPUT_RESET = { letterSpacing: 0 };

export function useTheme(): Theme {
  return useColorScheme() === 'light' ? lightTheme : darkTheme;
}

/** Feuille de styles par thème, créée une seule fois pour chacun. */
export function makeStyles<T extends StyleSheet.NamedStyles<T>>(factory: (t: Theme) => T): () => T {
  const cache = new Map<Theme, T>();
  return function useStyles() {
    const theme = useTheme();
    let styles = cache.get(theme);
    if (!styles) {
      styles = StyleSheet.create(factory(theme));
      cache.set(theme, styles);
    }
    return styles;
  };
}
