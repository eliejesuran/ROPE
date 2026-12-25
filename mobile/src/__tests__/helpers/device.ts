/**
 * Simulation multi-appareils.
 *
 * crypto.ts, messageStore.ts et secureFiles.ts gardent leur état dans des
 * singletons de module (trousseau, caches, mutex). Pour rejouer un vrai
 * échange Alice ↔ Bob dans un seul process Node, on donne à chaque appareil
 * SON registre de modules Jest : deux instances complètes et étanches, chacune
 * avec son propre trousseau et son propre système de fichiers.
 */
import type * as AesModule          from '../../services/aes';
import type * as CryptoModule       from '../../services/crypto';
import type * as ContentModule      from '../../services/content';
import type * as CacheModule        from '../../services/conversationCache';
import type * as GroupsModule       from '../../services/groups';
import type * as GroupStoreModule   from '../../services/groupStore';
import type * as InboxModule        from '../../services/inbox';
import type * as MediaModule        from '../../services/media';
import type * as MediaFilesModule   from '../../services/mediaFiles';
import type * as MessageStoreModule from '../../services/messageStore';
import type * as OutboxModule       from '../../services/outbox';
import type * as SecureFilesModule  from '../../services/secureFiles';
import type * as SessionModule      from '../../services/session';
import type * as ApiModule          from '../../services/api';
import type * as SecureStoreMock    from '../__mocks__/expo-secure-store';
import type * as FileSystemMock     from '../__mocks__/expo-file-system-legacy';

export interface Device {
  name:         string;
  aes:          typeof AesModule;
  crypto:       typeof CryptoModule;
  content:      typeof ContentModule;
  cache:        typeof CacheModule;
  groups:       typeof GroupsModule;
  groupStore:   typeof GroupStoreModule;
  inbox:        typeof InboxModule;
  media:        typeof MediaModule;
  mediaFiles:   typeof MediaFilesModule;
  messageStore: typeof MessageStoreModule;
  outbox:       typeof OutboxModule.outbox;
  secureFiles:  typeof SecureFilesModule;
  session:      typeof SessionModule;
  api:          typeof ApiModule.api;     // client HTTP (utilisé par les tests de bout en bout)
  ApiError:     typeof ApiModule.ApiError;
  store:        typeof SecureStoreMock;   // trousseau de CET appareil
  fs:           typeof FileSystemMock;    // disque de CET appareil
}

export function createDevice(name: string): Device {
  let device: Device;
  jest.isolateModules(() => {
    device = {
      name,
      aes:          require('../../services/aes'),
      crypto:       require('../../services/crypto'),
      content:      require('../../services/content'),
      cache:        require('../../services/conversationCache'),
      groups:       require('../../services/groups'),
      groupStore:   require('../../services/groupStore'),
      inbox:        require('../../services/inbox'),
      media:        require('../../services/media'),
      mediaFiles:   require('../../services/mediaFiles'),
      messageStore: require('../../services/messageStore'),
      outbox:       require('../../services/outbox').outbox,
      secureFiles:  require('../../services/secureFiles'),
      session:      require('../../services/session'),
      api:          require('../../services/api').api,
      ApiError:     require('../../services/api').ApiError,
      store:        require('../__mocks__/expo-secure-store'),
      fs:           require('../__mocks__/expo-file-system-legacy'),
    };
  });
  return device!;
}

/**
 * Redémarrage de l'app : nouveau registre de modules (caches mémoire, mutex et
 * état vidés) mais MÊME trousseau et MÊME disque. C'est ce qui permet de
 * vérifier ce qui survit réellement à une fermeture de l'application.
 */
export function restartDevice(device: Device): Device {
  const keychain = device.store.__export();
  const disk     = device.fs.__export();
  const fresh    = createDevice(device.name);
  fresh.store.__import(keychain);
  fresh.fs.__import(disk);
  return fresh;
}

// ── Faux serveur de clés ────────────────────────────────────────────────────
// Reproduit la sémantique de backend/src/routes/keys.js : une OPK consommée
// par récupération de bundle, un seul init X3DH par conversation (premier
// arrivé, premier servi), purge des OPKs/inits quand l'IK change.

export interface KeyBundle {
  ikPub: string; ikSigningPub: string;
  spkPub: string; spkSig: string; spkId: number;
  opk: { id: number; pub: string } | null;
}

export interface X3DHInit {
  initiatorId: string; ikPub: string; ekPub: string;
  opkId: number | null; spkId: number | null;
}

interface StoredBundle {
  ikPub: string; ikSigningPub: string;
  spkPub: string; spkSig: string; spkId: number;
  opks: Array<{ id: number; pub: string }>;
}

export class FakeKeyServer {
  private bundles = new Map<string, StoredBundle>();
  private inits   = new Map<string, X3DHInit>();

  /** PUT /api/keys/bundle */
  async uploadBundle(device: Device, userId: string, opkCount = 5): Promise<void> {
    const { publicKey: ikPub } = await device.crypto.getOrCreateDeviceKeypair();
    const spk  = await device.crypto.getOrCreateSignedPreKey();
    const opks = opkCount > 0 ? await device.crypto.generateOneTimePreKeys(opkCount) : [];

    const previous = this.bundles.get(userId);
    if (previous && previous.ikPub !== ikPub) {
      // Nouvelle identité (réinstallation) → OPKs et inits en attente invalidés
      previous.opks = [];
      for (const [convId, init] of [...this.inits]) {
        if (init.initiatorId === userId || this.participants.get(convId)?.includes(userId)) {
          this.inits.delete(convId);
        }
      }
    }

    this.bundles.set(userId, {
      ikPub,
      ikSigningPub: spk.ikSigningPub,
      spkPub: spk.spkPub, spkSig: spk.spkSig, spkId: spk.spkId,
      opks: [...(previous && previous.ikPub === ikPub ? previous.opks : []), ...opks],
    });
  }

  /** PUT /api/keys/bundle — publication d'un SPK tourné (sans nouvelles OPKs) */
  async uploadRotatedSpk(device: Device, userId: string): Promise<void> {
    const spk = await device.crypto.rotateSignedPreKey();
    const b = this.bundles.get(userId);
    if (!b) throw new Error(`no bundle for ${userId}`);
    b.spkPub = spk.spkPub; b.spkSig = spk.spkSig; b.spkId = spk.spkId;
  }

  /** GET /api/keys/bundle/:userId — consomme une OPK */
  getBundle(userId: string): KeyBundle {
    const b = this.bundles.get(userId);
    if (!b) throw new Error('No key bundle for this user');
    const opk = b.opks.shift() ?? null;
    return {
      ikPub: b.ikPub, ikSigningPub: b.ikSigningPub,
      spkPub: b.spkPub, spkSig: b.spkSig, spkId: b.spkId,
      opk,
    };
  }

  /** GET /api/keys/identity/:userId — sans consommer d'OPK */
  getIdentity(userId: string): { ikPub: string } {
    const b = this.bundles.get(userId);
    if (!b) throw new Error('No key bundle for this user');
    return { ikPub: b.ikPub };
  }

  opkCount(userId: string): number {
    return this.bundles.get(userId)?.opks.length ?? 0;
  }

  private participants = new Map<string, string[]>();

  registerConversation(convId: string, userIds: string[]): void {
    this.participants.set(convId, userIds);
  }

  /** POST /api/keys/x3dh-init — 409 si un init existe déjà */
  postInit(convId: string, init: X3DHInit): void {
    if (this.inits.has(convId)) throw new Error('X3DH init already exists');
    this.inits.set(convId, init);
  }

  /** GET /api/keys/x3dh-init/:convId — 404 pour l'initiateur lui-même (ancien comportement) */
  getInit(convId: string, requesterId: string): X3DHInit {
    const init = this.inits.get(convId);
    if (!init || init.initiatorId === requesterId) throw new Error('No X3DH init found');
    return init;
  }

  /** GET /api/keys/x3dh-init/:convId — comportement actuel : l'init est renvoyée à tous les participants */
  peekInit(convId: string): X3DHInit | null {
    return this.inits.get(convId) ?? null;
  }

  /** DELETE /api/keys/x3dh-init/:convId */
  deleteInit(convId: string): void {
    this.inits.delete(convId);
  }

  hasInit(convId: string): boolean {
    return this.inits.has(convId);
  }
}

/**
 * Adaptateur « API clés » tel qu'utilisé par l'app (services/session.ts).
 * Les erreurs reprennent les messages renvoyés par le backend.
 */
export function keysApiFor(server: FakeKeyServer, selfId: string) {
  return {
    async getX3DHInit(convId: string): Promise<X3DHInit | null> {
      return server.peekInit(convId);
    },
    async getBundle(userId: string): Promise<KeyBundle> {
      return server.getBundle(userId);
    },
    async postX3DHInit(
      convId: string,
      data: { ikPub: string; ekPub: string; opkId: number | null; spkId: number | null },
    ): Promise<void> {
      server.postInit(convId, { initiatorId: selfId, ...data });
    },
    async deleteX3DHInit(convId: string): Promise<void> {
      server.deleteInit(convId);
    },
  };
}

/**
 * Reproduit ChatScreen.establishSession() : l'appareil devient répondeur si un
 * init existe déjà, initiateur sinon.
 */
export async function establishSession(
  device: Device, selfId: string, peerId: string,
  convId: string, server: FakeKeyServer,
): Promise<'initiator' | 'responder'> {
  let init: X3DHInit | null = null;
  try { init = server.getInit(convId, selfId); } catch { /* pas encore d'init */ }

  if (init) {
    await device.crypto.x3dhResponder(convId, init);
    return 'responder';
  }

  const bundle = server.getBundle(peerId);
  const myIkPub = (await device.crypto.getOrCreateDeviceKeypair()).publicKey;
  const { ekPub, opkId, spkId } = await device.crypto.x3dhInitiator(convId, bundle);
  server.postInit(convId, { initiatorId: selfId, ikPub: myIkPub, ekPub, opkId, spkId });
  return 'initiator';
}

/** Le transport : ce que le serveur stocke réellement d'un message. */
export interface WireMessage {
  id: string;
  senderId: string;
  ciphertext: string;
  iv: string;
  ratchetHeader: string;
  expiresAt?: string | null;
}

let wireSeq = 0;

/** Chiffre côté expéditeur et renvoie exactement ce qui transite sur le réseau. */
export async function send(device: Device, convId: string, text: string): Promise<WireMessage> {
  const { ciphertext, iv, header } = await device.crypto.drEncrypt(convId, text);
  return {
    id: `msg-${++wireSeq}`,
    senderId: device.name,
    ciphertext, iv,
    ratchetHeader: JSON.stringify(header),
  };
}

/** Déchiffre côté destinataire à partir du message réseau. */
export async function receive(device: Device, convId: string, wire: WireMessage): Promise<string> {
  return device.crypto.drDecrypt(convId, wire.ciphertext, wire.iv, JSON.parse(wire.ratchetHeader));
}
