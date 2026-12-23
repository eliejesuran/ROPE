/**
 * Export RGPD (art. 20) : un fichier JSON, lisible par machine, remis à la
 * feuille de partage du téléphone (Fichiers, e-mail…). C'est ce qu'annoncent la
 * politique de confidentialité et la page « Supprimer mon compte » du site.
 */
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

export async function shareExport(data: { exportedAt: string }): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('Le partage de fichiers n\'est pas disponible sur cet appareil.');
  }
  const uri = `${FileSystem.cacheDirectory}rope-export-${data.exportedAt.slice(0, 10)}.json`;
  await FileSystem.writeAsStringAsync(uri, JSON.stringify(data, null, 2));
  try {
    await Sharing.shareAsync(uri, {
      mimeType: 'application/json',
      UTI: 'public.json',
      dialogTitle: 'Exporter mes données',
    });
  } finally {
    // iOS rend la main une fois le partage fini. Android la rend dès que l'app
    // choisie s'ouvre, qui peut encore lire le fichier : le cache s'en charge.
    if (Platform.OS === 'ios') {
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
    }
  }
}
