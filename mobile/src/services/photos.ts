/**
 * Photos de la galerie ou de l'appareil photo. Le sélecteur et l'appareil photo
 * sont ceux du téléphone : l'app ne voit que les photos choisies ou prises, et
 * ne demande aucun accès à la galerie. Une photo prise ici n'y est pas ajoutée.
 */
import { Platform } from 'react-native';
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

/** Android 9 et avant voudrait un accès à tous les fichiers : pas d'appareil photo là-bas. */
export const CAN_TAKE_PHOTO = Platform.OS !== 'android' || Number(Platform.Version) >= 29;

export async function askCamera(): Promise<boolean> {
  return (await ImagePicker.requestCameraPermissionsAsync()).granted;
}

export async function takePhoto(): Promise<ImagePicker.ImagePickerAsset[]> {
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false });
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
    await forgetFile(asset.uri);      // copie faite pour l'app, pas l'original de la galerie
  }
}
