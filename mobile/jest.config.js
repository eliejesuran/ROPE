/**
 * Batterie de tests mobile — cible la couche crypto (X3DH, Double Ratchet,
 * AES-256-GCM) et le stockage local chiffré.
 *
 * Les modules natifs Expo sont remplacés par des mocks en mémoire
 * (src/__tests__/__mocks__) qui savent simuler PLUSIEURS appareils : c'est ce
 * qui permet de faire tourner un vrai dialogue Alice ↔ Bob dans un seul
 * process Node.
 */
module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/src/__tests__/**/*.test.ts'],
  moduleNameMapper: {
    '^expo-secure-store$':        '<rootDir>/src/__tests__/__mocks__/expo-secure-store.ts',
    '^expo-crypto$':              '<rootDir>/src/__tests__/__mocks__/expo-crypto.ts',
    '^expo-file-system$':         '<rootDir>/src/__tests__/__mocks__/expo-file-system.ts',
    '^expo-file-system/legacy$':  '<rootDir>/src/__tests__/__mocks__/expo-file-system-legacy.ts',
    '^expo-contacts$':            '<rootDir>/src/__tests__/__mocks__/expo-contacts.ts',
    '^expo-notifications$':       '<rootDir>/src/__tests__/__mocks__/expo-notifications.ts',
    '^expo-sharing$':             '<rootDir>/src/__tests__/__mocks__/expo-sharing.ts',
    '^socket.io-client$':         '<rootDir>/src/__tests__/__mocks__/socket.io-client.ts',
    '^react-native$':             '<rootDir>/src/__tests__/__mocks__/react-native.ts',
  },
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      diagnostics: false,
      tsconfig: {
        module: 'commonjs',
        target: 'es2020',
        moduleResolution: 'node',
        esModuleInterop: true,
        allowSyntheticDefaultImports: true,
        skipLibCheck: true,
        strict: false,
        lib: ['es2020', 'dom'],
      },
    }],
  },
  testTimeout: 30000,
  verbose: true,
};
