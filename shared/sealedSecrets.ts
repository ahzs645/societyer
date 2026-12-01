/**
 * Password-sealed secrets for a workspace backup (`secrets.sealed.json`).
 *
 * The vault's ciphertext is sealed with one deployment's SECRET_VAULT_ENCRYPTION_KEY,
 * so it is useless anywhere else. An Owner who exports "passwords and tokens"
 * gets the workspace's stored values re-sealed under a key derived from a backup
 * password they choose:
 *
 *   PBKDF2-SHA256 (>= 600,000 iterations, random 16-byte salt) -> AES-256-GCM key,
 *   random 12-byte IV, additional data binding the source workspace and export id.
 *
 * Only WebCrypto is used, so the same code seals on the server (Convex Node
 * action), verifies a password in the browser (import preview) and opens the
 * file in the operator CLI (workspace transfer `restore-secrets`). Nothing here
 * logs or stores a value or the password.
 */

export const SEALED_SECRETS_FORMAT = "societyer-sealed-secrets";
export const SEALED_SECRETS_VERSION = 1;
export const SEALED_SECRETS_FILE = "secrets.sealed.json";
export const SEALED_SECRETS_MIN_ITERATIONS = 600_000;
/** Refuses files that would make the opener spin for minutes. */
const SEALED_SECRETS_MAX_ITERATIONS = 10_000_000;
export const BACKUP_PASSWORD_MIN_LENGTH = 12;
const MAX_SEALED_BYTES = 32 * 1024 * 1024;

/** Locked with a backup password (the default). */
export type ProtectedSecretsFile = {
  format: typeof SEALED_SECRETS_FORMAT;
  version: typeof SEALED_SECRETS_VERSION;
  protection?: "password";
  createdAtISO: string;
  /** In the clear so a reader can recompute the additional data; changing it breaks decryption. */
  binding: { sourceSocietyId: string; exportId: string };
  /** How many values are sealed (checked again against the decrypted payload). */
  count: number;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  cipher: { name: "AES-GCM"; keyLength: 256; tagLength: 128; iv: string; aad: "binding-v1" };
  ciphertext: string;
};

/**
 * Exported without a backup password, at the Owner's choice: the values are
 * readable by anyone who has the ZIP. Same file name and header, so every
 * reader handles both kinds.
 */
export type OpenSecretsFile = {
  format: typeof SEALED_SECRETS_FORMAT;
  version: typeof SEALED_SECRETS_VERSION;
  protection: "none";
  createdAtISO: string;
  binding: { sourceSocietyId: string; exportId: string };
  count: number;
  payload: SealedSecretsPayload;
};

export type SealedSecretsFile = ProtectedSecretsFile | OpenSecretsFile;

/** Whether opening the file needs the backup password. */
export function secretsFileNeedsPassword(file: SealedSecretsFile): boolean {
  return file.protection !== "none";
}

/** A connection row that uses the vault item, with its status when sealed (restore puts it back). */
export type SealedSecretUse = { table: string; id: string; status?: string };

export type SealedSecretItem = {
  vaultItemId: string;
  name: string;
  service: string;
  credentialType: string;
  value: string;
  usedBy: SealedSecretUse[];
};

export type SealedSecretsPayload = {
  kind: "societyer.sealedSecretsPayload";
  version: 1;
  sourceSocietyId: string;
  exportId: string;
  sealedAtISO: string;
  items: SealedSecretItem[];
};

/** What `exportsActions:sealSecrets` returns to the browser: ciphertext and ids, or, when the Owner chose no password, the readable file. */
export type SealSecretsResult = {
  sealed: SealedSecretsFile;
  /** Ids of the vault items inside the blob, for connections.json. */
  sealedVaultItemIds: string[];
  /** Values the deployment could not decrypt (for example after a vault key change). */
  failed: Array<{ vaultItemId: string; name: string }>;
};

export type SealOptions = {
  /** Defaults to SEALED_SECRETS_MIN_ITERATIONS; never lower. */
  iterations?: number;
  /** WebCrypto implementation; defaults to globalThis.crypto (pass node:crypto's webcrypto on older Node). */
  crypto?: Crypto;
  now?: () => Date;
};

export class SealedSecretsError extends Error {}

export function backupPasswordProblem(password: string, confirmation?: string): string | null {
  if (password.length < BACKUP_PASSWORD_MIN_LENGTH) return `Use a backup password of at least ${BACKUP_PASSWORD_MIN_LENGTH} characters.`;
  if (password.length > 1024) return "Use a backup password of at most 1,024 characters.";
  if (!password.trim()) return "The backup password can't be only spaces.";
  if (confirmation !== undefined && confirmation !== password) return "The two backup passwords don't match.";
  return null;
}

const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
export function validExportId(value: string): boolean {
  return ID_PATTERN.test(value);
}

function webcrypto(options?: { crypto?: Crypto }): Crypto {
  const implementation = options?.crypto ?? (globalThis as { crypto?: Crypto }).crypto;
  if (!implementation?.subtle) throw new SealedSecretsError("WebCrypto is not available in this runtime.");
  return implementation;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) throw new SealedSecretsError("The sealed secrets file is damaged (invalid base64).");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** The additional authenticated data: a changed workspace or export id fails decryption. */
export function sealedSecretsAad(binding: { sourceSocietyId: string; exportId: string }): Uint8Array {
  return new TextEncoder().encode(`${SEALED_SECRETS_FORMAT}/v${SEALED_SECRETS_VERSION}|${binding.sourceSocietyId}|${binding.exportId}`);
}

async function deriveKey(crypto: Crypto, password: string, salt: Uint8Array, iterations: number, usage: KeyUsage) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password) as BufferSource, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

export async function sealSecretsPayload(payload: SealedSecretsPayload, password: string, options: SealOptions = {}): Promise<ProtectedSecretsFile> {
  const problem = backupPasswordProblem(password);
  if (problem) throw new SealedSecretsError(problem);
  if (!validExportId(payload.exportId) || !validExportId(payload.sourceSocietyId)) throw new SealedSecretsError("Invalid workspace or export id.");
  const iterations = options.iterations ?? SEALED_SECRETS_MIN_ITERATIONS;
  if (!Number.isSafeInteger(iterations) || iterations < SEALED_SECRETS_MIN_ITERATIONS || iterations > SEALED_SECRETS_MAX_ITERATIONS) {
    throw new SealedSecretsError(`PBKDF2 needs between ${SEALED_SECRETS_MIN_ITERATIONS} and ${SEALED_SECRETS_MAX_ITERATIONS} iterations.`);
  }
  const crypto = webcrypto(options);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const binding = { sourceSocietyId: payload.sourceSocietyId, exportId: payload.exportId };
  const key = await deriveKey(crypto, password, salt, iterations, "encrypt");
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: sealedSecretsAad(binding) as BufferSource, tagLength: 128 },
    key,
    plaintext as BufferSource,
  ));
  plaintext.fill(0);
  return {
    format: SEALED_SECRETS_FORMAT,
    version: SEALED_SECRETS_VERSION,
    createdAtISO: (options.now?.() ?? new Date()).toISOString(),
    binding,
    count: payload.items.length,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: bytesToBase64(salt) },
    cipher: { name: "AES-GCM", keyLength: 256, tagLength: 128, iv: bytesToBase64(iv), aad: "binding-v1" },
    ciphertext: bytesToBase64(ciphertext),
  };
}

/** The passwordless kind: the payload as it is, with the same header. */
export function openSecretsFile(payload: SealedSecretsPayload, options: { now?: () => Date } = {}): OpenSecretsFile {
  if (!validExportId(payload.exportId) || !validExportId(payload.sourceSocietyId)) throw new SealedSecretsError("Invalid workspace or export id.");
  return {
    format: SEALED_SECRETS_FORMAT,
    version: SEALED_SECRETS_VERSION,
    protection: "none",
    createdAtISO: (options.now?.() ?? new Date()).toISOString(),
    binding: { sourceSocietyId: payload.sourceSocietyId, exportId: payload.exportId },
    count: payload.items.length,
    payload,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural check of an untrusted file; never decrypts. */
export function parseSealedSecretsFile(value: unknown): SealedSecretsFile {
  if (!isRecord(value) || value.format !== SEALED_SECRETS_FORMAT) throw new SealedSecretsError("This is not a Societyer sealed secrets file.");
  if (value.version !== SEALED_SECRETS_VERSION) throw new SealedSecretsError("This sealed secrets file was written by a newer version of Societyer.");
  const { binding, kdf, cipher } = value;
  if (!isRecord(binding) || typeof binding.sourceSocietyId !== "string" || typeof binding.exportId !== "string" || !validExportId(binding.sourceSocietyId) || !validExportId(binding.exportId)) {
    throw new SealedSecretsError("The sealed secrets file has no valid workspace binding.");
  }
  if (value.protection === "none") {
    if (typeof value.count !== "number" || !Number.isSafeInteger(value.count) || value.count < 0) throw new SealedSecretsError("The secrets file is damaged.");
    if (JSON.stringify(value.payload ?? null).length > MAX_SEALED_BYTES) throw new SealedSecretsError("The secrets file is too large.");
    const header = { sourceSocietyId: binding.sourceSocietyId, exportId: binding.exportId };
    const open: OpenSecretsFile = {
      format: SEALED_SECRETS_FORMAT, version: SEALED_SECRETS_VERSION, protection: "none",
      createdAtISO: typeof value.createdAtISO === "string" ? value.createdAtISO : "",
      binding: header, count: value.count,
      payload: { kind: "societyer.sealedSecretsPayload", version: 1, sourceSocietyId: header.sourceSocietyId, exportId: header.exportId, sealedAtISO: "", items: [] },
    };
    open.payload = parsePayload(value.payload, open);
    return open;
  }
  if (value.protection !== undefined && value.protection !== "password") throw new SealedSecretsError("The sealed secrets file uses an unsupported protection.");
  if (!isRecord(kdf) || kdf.name !== "PBKDF2" || kdf.hash !== "SHA-256" || typeof kdf.salt !== "string" || typeof kdf.iterations !== "number"
    || !Number.isSafeInteger(kdf.iterations) || kdf.iterations < SEALED_SECRETS_MIN_ITERATIONS || kdf.iterations > SEALED_SECRETS_MAX_ITERATIONS) {
    throw new SealedSecretsError("The sealed secrets file uses an unsupported key derivation.");
  }
  if (!isRecord(cipher) || cipher.name !== "AES-GCM" || cipher.keyLength !== 256 || cipher.tagLength !== 128 || cipher.aad !== "binding-v1" || typeof cipher.iv !== "string") {
    throw new SealedSecretsError("The sealed secrets file uses an unsupported cipher.");
  }
  if (typeof value.ciphertext !== "string" || value.ciphertext.length > MAX_SEALED_BYTES) throw new SealedSecretsError("The sealed secrets file is damaged.");
  if (typeof value.count !== "number" || !Number.isSafeInteger(value.count) || value.count < 0) throw new SealedSecretsError("The sealed secrets file is damaged.");
  if (base64ToBytes(kdf.salt).length !== 16 || base64ToBytes(cipher.iv).length !== 12) throw new SealedSecretsError("The sealed secrets file is damaged.");
  return {
    format: SEALED_SECRETS_FORMAT,
    version: SEALED_SECRETS_VERSION,
    createdAtISO: typeof value.createdAtISO === "string" ? value.createdAtISO : "",
    binding: { sourceSocietyId: binding.sourceSocietyId, exportId: binding.exportId },
    count: value.count,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: kdf.iterations, salt: kdf.salt },
    cipher: { name: "AES-GCM", keyLength: 256, tagLength: 128, iv: cipher.iv, aad: "binding-v1" },
    ciphertext: value.ciphertext,
  };
}

function parsePayload(value: unknown, file: SealedSecretsFile): SealedSecretsPayload {
  if (!isRecord(value) || value.kind !== "societyer.sealedSecretsPayload" || value.version !== 1 || !Array.isArray(value.items)) {
    throw new SealedSecretsError("The sealed secrets are damaged.");
  }
  if (value.sourceSocietyId !== file.binding.sourceSocietyId || value.exportId !== file.binding.exportId || value.items.length !== file.count) {
    throw new SealedSecretsError("The sealed secrets don't match their file header.");
  }
  const items: SealedSecretItem[] = value.items.map((item) => {
    if (!isRecord(item) || typeof item.vaultItemId !== "string" || typeof item.value !== "string" || typeof item.name !== "string") {
      throw new SealedSecretsError("The sealed secrets are damaged.");
    }
    const usedBy = Array.isArray(item.usedBy) ? item.usedBy.filter(isRecord).flatMap((use) =>
      typeof use.table === "string" && typeof use.id === "string" ? [{ table: use.table, id: use.id, ...(typeof use.status === "string" ? { status: use.status } : {}) }] : []) : [];
    return {
      vaultItemId: item.vaultItemId, name: item.name, value: item.value,
      service: typeof item.service === "string" ? item.service : "",
      credentialType: typeof item.credentialType === "string" ? item.credentialType : "",
      usedBy,
    };
  });
  return { kind: "societyer.sealedSecretsPayload", version: 1, sourceSocietyId: file.binding.sourceSocietyId, exportId: file.binding.exportId,
    sealedAtISO: typeof value.sealedAtISO === "string" ? value.sealedAtISO : "", items };
}

/**
 * Decrypts a sealed file. A wrong password, a changed header (workspace or
 * export id) or changed ciphertext all fail the same way. `expect` adds a check
 * that the file belongs to the workspace or export the caller is restoring.
 */
export async function openSealedSecrets(
  input: unknown,
  password: string,
  expect: { sourceSocietyId?: string; exportId?: string } = {},
  options: { crypto?: Crypto } = {},
): Promise<SealedSecretsPayload> {
  const file = parseSealedSecretsFile(input);
  if (expect.sourceSocietyId !== undefined && expect.sourceSocietyId !== file.binding.sourceSocietyId) {
    throw new SealedSecretsError("These sealed secrets belong to a different workspace.");
  }
  if (expect.exportId !== undefined && expect.exportId !== file.binding.exportId) {
    throw new SealedSecretsError("These sealed secrets belong to a different export.");
  }
  // Exported without a password: nothing to open.
  if (file.protection === "none") return file.payload;
  const crypto = webcrypto(options);
  const key = await deriveKey(crypto, password, base64ToBytes(file.kdf.salt), file.kdf.iterations, "decrypt");
  let plaintext: Uint8Array;
  try {
    plaintext = new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(file.cipher.iv) as BufferSource, additionalData: sealedSecretsAad(file.binding) as BufferSource, tagLength: 128 },
      key,
      base64ToBytes(file.ciphertext) as BufferSource,
    ));
  } catch {
    throw new SealedSecretsError("The backup password is wrong, or the sealed secrets file was changed.");
  }
  try {
    return parsePayload(JSON.parse(new TextDecoder().decode(plaintext)), file);
  } finally {
    plaintext.fill(0);
  }
}

/** Import preview: proves the password opens the file and reports what it holds, never a value. */
export async function checkSealedSecretsPassword(input: unknown, password: string, options: { crypto?: Crypto } = {}) {
  const payload = await openSealedSecrets(input, password, {}, options);
  return {
    count: payload.items.length,
    items: payload.items.map((item) => ({ name: item.name, service: item.service, credentialType: item.credentialType, usedBy: item.usedBy.length })),
  };
}
