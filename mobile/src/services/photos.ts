/**
 * Photos de la galerie. Le sélecteur est celui du téléphone : l'app ne voit que
 * les photos choisies, et ne demande aucun accès à la galerie.
 */
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { forgetFile } from './mediaFiles';

export interface ReadyPhoto { uri: string; width: number; height: number }

export const PHOTOS_MAX = 10;
const LONG_SIDE = 1600;
const QUALITY = 0.7;

export async function pickPhotos(limit: number): Promise<ImagePicker.ImagePickerAsset[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: limit > 1,
    selectionLimit: limit,
    orderedSelection: true,
    quality: 1,
    exif: false,
  });
  return result.canceled ? [] : result.assets;
}

/**
 * Photo prête à partir : réduite et réenregistrée en JPEG. L'image est
 * reconstruite, ses métadonnées (lieu, date, appareil) ne suivent pas.
 */
export async function preparePhoto(asset: { uri: string; width: number; height: number }): Promise<ReadyPhoto> {
  try {
    const context = ImageManipulator.manipulate(asset.uri);
    if (Math.max(asset.width, asset.height) > LONG_SIDE) {
      context.resize(asset.width >= asset.height ? { width: LONG_SIDE } : { height: LONG_SIDE });
    }
    const image = await context.renderAsync();
    const { uri, width, height } = await image.saveAsync({ format: SaveFormat.JPEG, compress: QUALITY });
    return { uri, width, height };
  } finally {
    await forgetFile(asset.uri);      // copie faite par le sélecteur, pas l'original
  }
}
