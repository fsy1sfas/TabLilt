import { fail, isRecord } from '../shared/errors.ts';
import type { Registration, Credentials } from './protocol.ts';

/*
 * IndexedDB holds only registration metadata, file handles and non-extractable
 * WebCrypto keys. No OAuth credentials in extension storage, localStorage, or
 * IndexedDB. Persistent sign-in is an explicitly selected, sealed local file.
 */
interface SavedLink {
  file: FileSystemFileHandle;
  key: CryptoKey;
}

export interface Profile extends Registration {
  file?: SavedLink;
  welcomed?: boolean;
}

export interface Registry {
  host: string;
  profiles: Profile[];
  selected: string;
}

const dbName = 'tablilt.accounts.v1';
const storeName = 'registry';
const permission = { mode: 'readwrite' } as const;

interface GrantHandle extends FileSystemFileHandle {
  queryPermission(options: typeof permission): Promise<PermissionState>;
  requestPermission(options: typeof permission): Promise<PermissionState>;
}

let dbPromise: Promise<IDBDatabase> | undefined;
function database() {
  return (dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}

async function useStore<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await database();
  const transaction = db.transaction(storeName, mode);
  const request = op(transaction.objectStore(storeName));
  return new Promise<T>((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function loadRegistry(): Promise<Registry> {
  const stored = (await useStore('readonly', (store) => store.get('accounts'))) as
    Registry | undefined;
  if (stored) return stored;
  const registry: Registry = {
    host: 'urn:uuid:' + crypto.randomUUID(),
    profiles: [],
    selected: '',
  };
  await saveRegistry(registry);
  return registry;
}

export async function saveRegistry(registry: Registry) {
  await useStore('readwrite', (store) => store.put(registry, 'accounts'));
}

export async function prepareKeyfile(client: string) {
  const picker = (
    window as unknown as { showSaveFilePicker?: (config: object) => Promise<FileSystemFileHandle> }
  ).showSaveFilePicker;
  if (!picker)
    fail('unsupported_file', '这个浏览器不支持本机登录文件，仍可在本次浏览器会话内使用。');
  const file = await picker.call(window, {
    id: 'tablilt-sign-in',
    suggestedName: 'TabLilt-' + client.slice(-6) + '.tabkey',
    types: [
      { description: '声页私密登录文件', accept: { 'application/octet-stream': ['.tabkey'] } },
    ],
    excludeAcceptAllOption: true,
  });
  if (!file.name.toLowerCase().endsWith('.tabkey') || (await file.getFile()).size !== 0)
    fail('not_empty', '请选择全新的 .tabkey 文件，以免覆盖已有文件。');
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  await useStore('readwrite', (store) => store.put({ key, file }, 'pending:' + client));
}

export async function takeKeyfile(client: string): Promise<SavedLink> {
  const link = (await useStore('readonly', (store) => store.get('pending:' + client))) as
    SavedLink | undefined;
  if (!link) fail('no_file', '请先选择一个本机登录文件。');
  await useStore('readwrite', (store) => store.delete('pending:' + client));
  return link;
}

// Run in a visible extension document, inside the user's click.
export async function allowKeyfile(client: string) {
  const registry = await loadRegistry();
  const link = registry.profiles.find((p) => p.client === client)?.file;
  if (!link) fail('no_file', '此账号还没有登录文件。');
  if ((await (link.file as GrantHandle).requestPermission(permission)) !== 'granted')
    fail('file_denied', '没有获得登录文件权限。仍可重新登录。');
}

const prefix = new TextEncoder().encode('TabLilt secure session v1\n');
const aad = (profile: Registration) =>
  new TextEncoder().encode(JSON.stringify([profile.client, profile.subject]));
const hasPrefix = (bytes: Uint8Array) => prefix.every((v, i) => v === bytes[i]);
const maxBytes = 192 * 1024;

export async function seal(profile: Registration, key: CryptoKey, session: Credentials) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(session));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(profile) },
    key,
    data,
  );
  const bytes = new Uint8Array(prefix.length + iv.length + encrypted.byteLength);
  bytes.set(prefix);
  bytes.set(iv, prefix.length);
  bytes.set(new Uint8Array(encrypted), prefix.length + iv.length);
  return bytes;
}

export async function unseal(
  profile: Registration,
  key: CryptoKey,
  bytes: Uint8Array,
): Promise<Credentials> {
  if (bytes.length > maxBytes || !hasPrefix(bytes))
    fail('file_changed', '这个文件不是当前账号的登录文件。');
  try {
    const iv = bytes.slice(prefix.length, prefix.length + 12);
    const payload = bytes.slice(prefix.length + 12);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad(profile) },
      key,
      payload,
    );
    const session: unknown = JSON.parse(new TextDecoder().decode(decrypted));
    if (
      !isRecord(session) ||
      typeof session.access !== 'string' ||
      typeof session.expires !== 'number' ||
      typeof session.identity !== 'string' ||
      typeof session.refresh !== 'string' ||
      !Array.isArray(session.scopes)
    )
      throw new Error();
    return session as unknown as Credentials;
  } catch {
    fail('file_changed', '登录文件与当前浏览器或账号不匹配，请重新连接。');
  }
}

async function currentBytes(link: SavedLink) {
  if ((await (link.file as GrantHandle).queryPermission(permission)) !== 'granted')
    fail('file_locked', '请允许声页重新访问你选择的本机登录文件。');
  const file = await link.file.getFile();
  if (file.size > maxBytes) fail('file_changed', '登录文件已变化，已停止读写。');
  return new Uint8Array(await file.arrayBuffer());
}

export async function readSession(profile: Profile): Promise<Credentials | undefined> {
  if (!profile.file) return;
  const bytes = await currentBytes(profile.file);
  return unseal(profile, profile.file.key, bytes);
}

export async function writeSession(profile: Profile, session?: Credentials, initial = false) {
  if (!profile.file) return;
  const link = profile.file;
  const contents = await currentBytes(link);
  // Never replace an unrelated file or a session from a different profile.
  if (contents.length > 0) {
    if (initial) fail('not_empty', '请选择一个新文件。');
    await unseal(profile, link.key, contents);
  } else if (!initial) fail('file_changed', '登录文件已被清空，请重新选择。');
  const bytes = session ? await seal(profile, link.key, session) : new Uint8Array(0);
  const out = await link.file.createWritable({ keepExistingData: false });
  try {
    await out.write(bytes);
    await out.close();
  } catch (e) {
    await out.abort().catch(() => {});
    throw e;
  }
}
