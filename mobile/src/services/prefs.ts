/** Préférences de l'app sur ce téléphone (effacées avec le compte, comme le reste). */
import { getJSON, setJSON } from './secureFiles';

export interface Prefs {
  sort: 'recent' | 'closest';     // ordre de la liste des conversations
  nameAsked: boolean;             // « Comment vous appelez-vous ? » déjà proposé
}

const FILE = 'prefs';
const DEFAULTS: Prefs = { sort: 'recent', nameAsked: false };

export async function getPrefs(): Promise<Prefs> {
  return { ...DEFAULTS, ...(await getJSON<Prefs>(FILE)) };
}

export async function setPrefs(change: Partial<Prefs>): Promise<void> {
  await setJSON(FILE, { ...(await getPrefs()), ...change });
}
