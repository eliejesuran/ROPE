/** Export RGPD : le site promet un fichier lisible par machine, pas un résumé à l'écran. */
import type * as ExportModule from '../services/dataExport';
import type * as SharingMock  from './__mocks__/expo-sharing';
import type * as FsMock       from './__mocks__/expo-file-system-legacy';
import type * as RnMock       from './__mocks__/react-native';

let m: { exp: typeof ExportModule; sharing: typeof SharingMock; fs: typeof FsMock; rn: typeof RnMock };

beforeEach(() => {
  jest.isolateModules(() => {
    m = {
      exp:     require('../services/dataExport'),
      sharing: require('./__mocks__/expo-sharing'),
      fs:      require('./__mocks__/expo-file-system-legacy'),
      rn:      require('./__mocks__/react-native'),
    };
  });
});

const DATA = { exportedAt: '2026-12-23T21:00:00.000Z', user: { phoneLast4: '1111' }, conversations: [] };

it('partage un fichier JSON daté qui contient toutes les données', async () => {
  await m.exp.shareExport(DATA);
  expect(m.sharing.__shared).toHaveLength(1);
  const { uri, content, options } = m.sharing.__shared[0];
  expect(uri).toMatch(/\/rope-export-2026-12-23\.json$/);
  expect(JSON.parse(content)).toEqual(DATA);
  expect(options.mimeType).toBe('application/json');
});

it('iOS : ne laisse aucune copie sur le téléphone, même si le partage échoue', async () => {
  await m.exp.shareExport(DATA);
  expect(m.fs.__files()).toEqual([]);

  m.sharing.__failWith(new Error('échec'));
  await expect(m.exp.shareExport(DATA)).rejects.toThrow('échec');
  expect(m.fs.__files()).toEqual([]);
});

it('Android : garde le fichier, que l\'app choisie peut encore être en train de lire', async () => {
  m.rn.Platform.OS = 'android';
  await m.exp.shareExport(DATA);
  expect(m.fs.__files()).toHaveLength(1);
});

it('sans partage possible, le dit et n\'écrit rien', async () => {
  m.sharing.__setAvailable(false);
  await expect(m.exp.shareExport(DATA)).rejects.toThrow(/partage/);
  expect(m.fs.__files()).toEqual([]);
});
