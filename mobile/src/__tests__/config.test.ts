/**
 * URL du backend selon le type de build (services/config.ts) et garde-fou
 * de build (app.config.js).
 */
import { resolveApiUrl } from '../services/config';

describe('resolveApiUrl — développement', () => {
  it('prend localhost par défaut', () => {
    expect(resolveApiUrl(undefined, true)).toBe('http://localhost:3000');
    expect(resolveApiUrl('  ', true)).toBe('http://localhost:3000');
  });

  it('accepte http sur le réseau local (mobile/.env)', () => {
    expect(resolveApiUrl('http://192.168.1.20:3000', true)).toBe('http://192.168.1.20:3000');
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
