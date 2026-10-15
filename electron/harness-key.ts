/**
 * The key that encrypts the API keys and tokens the harness stores in its database.
 *
 * It is generated once, encrypted with the operating system's keychain (Electron safeStorage: DPAPI on Windows, Keychain on
 * macOS, libsecret on Linux) and kept in a file next to the app's other data; the harness is given it at each start. The
 * database files alone are then not enough to read a stored secret: whoever holds them also needs this user's keychain.
 *
 * Returns null when the keychain is unavailable; the harness then keeps its own random key in its data folder, which still
 * protects against a copied database file but not against someone with the whole folder.
 *
 * If the stored key cannot be decrypted (a different user, a reset keychain), a new one is made and `created` is true:
 * secrets stored under the lost key can no longer be read and the user will have to enter them again. That is the safe
 * outcome; the alternative is a key that silently fails.
 */
export interface KeyStorage {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface KeyFiles {
  read(path: string): Buffer | null;
  write(path: string, data: Buffer): void;
}

/** A Fernet key: 32 random bytes, URL-safe base64 with padding (44 characters). */
export function newFernetKey(random32: () => Buffer): string {
  return random32().toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
}

export function loadOrCreateHarnessKey(path: string, storage: KeyStorage, files: KeyFiles, random32: () => Buffer): { key: string; created: boolean } | null {
  if (!storage.isEncryptionAvailable()) return null;
  const stored = files.read(path);
  if (stored && stored.length > 0) {
    try {
      const key = storage.decryptString(stored);
      if (key) return { key, created: false };
    } catch { /* unreadable: replace it below */ }
  }
  const key = newFernetKey(random32);
  files.write(path, storage.encryptString(key));
  return { key, created: true };
}
