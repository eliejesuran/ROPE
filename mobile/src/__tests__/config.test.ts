/**
 * URL du backend selon le type de build (services/config.ts) et garde-fou
 * de build (app.config.js).
 */
import { resolveApiUrl, devApiUrlFromHost } from '../services/config';

describe('resolveApiUrl — développement', () => {
  it('prend localhost par défaut', () => {
    expect(resolveApiUrl(undefined, true)).toBe('http://localhost:3000');
    expect(resolveApiUrl('  ', true)).toBe('http://localhost:3000');
  });

  it('accepte http sur le réseau local (mobile/.env)', () => {
    expect(resolveApiUrl('http://192.168.1.20:3000', true)).toBe('http://192.168.1.20:3000');
  });

  it('suit la machine qui sert Metro quand mobile/.env ne fixe rien', () => {
    expect(resolveApiUrl(undefined, true, '192.168.1.41:8081')).toBe('http://192.168.1.41:3000');
    expect(resolveApiUrl('', true, 'localhost:8081')).toBe('http://localhost:3000');
  });

  it('garde la priorité à une URL explicite (backend distant)', () => {
    expect(resolveApiUrl('https://abc.ngrok.app', true, '192.168.1.41:8081')).toBe('https://abc.ngrok.app');
  });

  it('ignore l\u2019hôte de Metro dans un build de distribution', () => {
    expect(resolveApiUrl('https://api.ropeapp.eu', false, '192.168.1.41:8081')).toBe('https://api.ropeapp.eu');
    expect(() => resolveApiUrl(undefined, false, '192.168.1.41:8081')).toThrow(/manquant/);
  });
});

describe('devApiUrlFromHost', () => {
  it('extrait l\u2019hôte du manifeste ou de l\u2019URL du bundle', () => {
    expect(devApiUrlFromHost('172.20.10.2:8081')).toBe('http://172.20.10.2:3000');
    expect(devApiUrlFromHost('http://localhost:8081/index.bundle?platform=ios&dev=true')).toBe('http://localhost:3000');
    expect(devApiUrlFromHost('[::1]:8081')).toBe('http://[::1]:3000');
    expect(devApiUrlFromHost('mac.local')).toBe('http://mac.local:3000');
  });

  it('renvoie null sans hôte', () => {
    expect(devApiUrlFromHost(undefined)).toBeNull();
    expect(devApiUrlFromHost('')).toBeNull();
    expect(devApiUrlFromHost('http://')).toBeNull();
  });
});

describe('resolveApiUrl — build de distribution', () => {
  it('accepte une URL https et retire la barre finale', () => {
    expect(resolveApiUrl('https://api.ropeapp.eu/', false)).toBe('https://api.ropeapp.eu');
  });

  it('refuse une URL absente', () => {
    expect(() => resolveApiUrl(undefined, false)).toThrow(/manquant/);
  });

  it('refuse http (données en clair) et localhost implicite', () => {
    expect(() => resolveApiUrl('http://api.ropeapp.eu', false)).toThrow(/https/);
    expect(() => resolveApiUrl('api.ropeapp.eu', false)).toThrow(/https/);
  });
});

describe('app.config.js — garde-fou de build', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const appConfig = require('../../app.config.js');
  const base = { name: 'ROPE', slug: 'rope-app' };
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  it('ne vérifie rien en développement', () => {
    delete process.env.ROPE_RELEASE;
    delete process.env.EXPO_PUBLIC_API_URL;
    expect(appConfig({ config: base })).toEqual(base);
  });

  it('laisse passer un build de distribution en https', () => {
    process.env.ROPE_RELEASE = '1';
    process.env.EXPO_PUBLIC_API_URL = 'https://api.ropeapp.eu';
    expect(appConfig({ config: base })).toEqual(base);
  });

  it('bloque un build de distribution sans URL ou en http', () => {
    process.env.ROPE_RELEASE = '1';
    delete process.env.EXPO_PUBLIC_API_URL;
    expect(() => appConfig({ config: base })).toThrow(/https/);
    process.env.EXPO_PUBLIC_API_URL = 'http://192.168.1.20:3000';
    expect(() => appConfig({ config: base })).toThrow(/https/);
  });
});
