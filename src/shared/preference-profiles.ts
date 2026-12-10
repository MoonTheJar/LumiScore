import { CAM_KEY, PREF_KEYS, SURF_KEY } from '../shell/project-state'

export type PreferenceProfileKind = 'local' | 'imported'

export interface PreferenceProfile {
  id: string
  name: string
  kind: PreferenceProfileKind
  values: Record<string, string>
  createdAt: number
  updatedAt: number
}

const DB_NAME = 'lumiscore-preferences'
const DB_VERSION = 1
const STORE = 'profiles'
const LOCAL_ID = 'local'
const ACTIVE_KEY = 'lumiscore.activePrefProfile'
const SNAPSHOT_KEY = 'lumiscore.activePrefSnapshot'
const LOCAL_SNAPSHOT_KEY = 'lumiscore.localPrefSnapshot'
const AUTOSAVE_KEY = 'lumiscore.prefs.autosave'
const AUTOCLEAR_KEY = 'lumiscore.prefs.autoClearImported'
const PROFILE_EVENT = 'lumi:preference-profile'

const managedKeys = new Set<string>([...PREF_KEYS, SURF_KEY, CAM_KEY])
const nativeSet = window.localStorage.setItem.bind(window.localStorage)
const nativeRemove = window.localStorage.removeItem.bind(window.localStorage)
const nativeGet = window.localStorage.getItem.bind(window.localStorage)

let dbPromise: Promise<IDBDatabase> | null = null
let activeId: string = nativeGet(ACTIVE_KEY) ?? LOCAL_ID
let saveTimer = 0
let suspended = false
let patched = false

function isManaged(key: string): boolean {
  return managedKeys.has(key) || key.startsWith('lumiscore.float.')
}

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    const timer = window.setTimeout(() => reject(new Error('偏好配置存储打开超时')), 4000)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    req.onsuccess = () => {
      window.clearTimeout(timer)
      resolve(req.result)
    }
    req.onerror = () => {
      window.clearTimeout(timer)
      reject(req.error)
    }
  })
  return dbPromise
}

function dbGet(id: string): Promise<PreferenceProfile | undefined> {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(id)
    req.onsuccess = () => resolve(req.result as PreferenceProfile | undefined)
    req.onerror = () => reject(req.error)
  }))
}

function dbPut(profile: PreferenceProfile): Promise<void> {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(profile, profile.id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  }))
}

function dbDelete(id: string): Promise<void> {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  }))
}

function dbAll(): Promise<PreferenceProfile[]> {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll()
    req.onsuccess = () => resolve(req.result as PreferenceProfile[])
    req.onerror = () => reject(req.error)
  }))
}

export function snapshotPreferences(): Record<string, string> {
  const values: Record<string, string> = {}
  for (const key of managedKeys) {
    const value = nativeGet(key)
    if (value !== null) values[key] = value
  }
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)
      if (!key?.startsWith('lumiscore.float.')) continue
      const value = nativeGet(key)
      if (value !== null) values[key] = value
    }
  } catch {
    // 隐私模式下仍返回固定键快照。
  }
  return values
}

function applyValues(values: Record<string, string>): void {
  suspended = true
  try {
    for (const key of managedKeys) nativeRemove(key)
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i)
        if (key?.startsWith('lumiscore.float.')) nativeRemove(key)
      }
    } catch {
      // 忽略存储枚举失败。
    }
    for (const [key, value] of Object.entries(values)) {
      if (isManaged(key)) nativeSet(key, value)
    }
  } finally {
    suspended = false
  }
}

function writeSnapshot(): void {
  nativeSet(SNAPSHOT_KEY, JSON.stringify(snapshotPreferences()))
}

function emit(): void {
  window.dispatchEvent(new CustomEvent(PROFILE_EVENT, { detail: activeId }))
}

async function saveActiveProfile(): Promise<void> {
  if (suspended || activeId === 'none' || !isAutosave()) return
  const now = Date.now()
  const values = snapshotPreferences()
  const existing = await dbGet(activeId)
  const profile: PreferenceProfile = existing
    ? { ...existing, values, updatedAt: now }
    : {
        id: activeId,
        name: activeId === LOCAL_ID ? '本地偏好' : '导入偏好',
        kind: activeId === LOCAL_ID ? 'local' : 'imported',
        values,
        createdAt: now,
        updatedAt: now,
      }
  await dbPut(profile)
  if (activeId === LOCAL_ID) nativeSet(LOCAL_SNAPSHOT_KEY, JSON.stringify(values))
}

function scheduleSave(): void {
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    void saveActiveProfile().catch(() => { /* 存储不可用时保留运行时快照 */ })
  }, 180)
}

function installStorageMirror(): void {
  if (patched) return
  patched = true
  window.localStorage.setItem = (key: string, value: string): void => {
    nativeSet(key, value)
    if (suspended || !isManaged(key)) return
    writeSnapshot()
    scheduleSave()
  }
  window.localStorage.removeItem = (key: string): void => {
    nativeRemove(key)
    if (suspended || !isManaged(key)) return
    writeSnapshot()
    scheduleSave()
  }
}

export function getActiveProfileId(): string {
  return activeId
}

export function isAutosave(): boolean {
  return nativeGet(AUTOSAVE_KEY) !== '0'
}

export function setAutosave(enabled: boolean): void {
  nativeSet(AUTOSAVE_KEY, enabled ? '1' : '0')
  if (enabled) scheduleSave()
}

export function shouldAutoClearImported(): boolean {
  return nativeGet(AUTOCLEAR_KEY) === '1'
}

export function setAutoClearImported(enabled: boolean): void {
  nativeSet(AUTOCLEAR_KEY, enabled ? '1' : '0')
}

export async function getPreferenceProfiles(): Promise<PreferenceProfile[]> {
  const profiles = await dbAll()
  if (!profiles.some((profile) => profile.id === LOCAL_ID)) {
    const now = Date.now()
    const local: PreferenceProfile = {
      id: LOCAL_ID,
      name: '本地偏好',
      kind: 'local',
      values: snapshotPreferences(),
      createdAt: now,
      updatedAt: now,
    }
    await dbPut(local)
    profiles.push(local)
  }
  return profiles.sort((a, b) => a.kind === b.kind ? a.createdAt - b.createdAt : a.kind === 'local' ? -1 : 1)
}

export async function createImportedProfile(name: string, values: Record<string, string>): Promise<PreferenceProfile> {
  const profiles = await getPreferenceProfiles()
  const index = profiles.filter((profile) => profile.kind === 'imported').length + 1
  const now = Date.now()
  const profile: PreferenceProfile = {
    id: `imported-${globalThis.crypto?.randomUUID?.() ?? `${now.toString(36)}-${Math.random().toString(36).slice(2)}`}`,
    name: name || `导入偏好${index}`,
    kind: 'imported',
    values,
    createdAt: now,
    updatedAt: now,
  }
  await dbPut(profile)
  return profile
}

export async function activatePreferenceProfile(id: string | null, saveCurrent = true): Promise<void> {
  if (saveCurrent && activeId !== 'none') await saveActiveProfile()
  if (id === null) {
    activeId = 'none'
    nativeSet(ACTIVE_KEY, 'none')
    emit()
    return
  }
  const profile = id === LOCAL_ID ? await dbGet(LOCAL_ID) : await dbGet(id)
  if (!profile) throw new Error('偏好配置不存在')
  activeId = profile.id
  nativeSet(ACTIVE_KEY, profile.id)
  applyValues(profile.values)
  writeSnapshot()
  emit()
}

export async function deleteImportedProfile(id: string): Promise<void> {
  if (id === LOCAL_ID) throw new Error('本地偏好不能删除')
  const profile = await dbGet(id)
  if (!profile || profile.kind !== 'imported') throw new Error('只能删除导入偏好')
  await dbDelete(id)
  if (activeId === id) await activatePreferenceProfile(LOCAL_ID, false)
  emit()
}

export async function clearImportedProfiles(): Promise<void> {
  const profiles = await getPreferenceProfiles()
  for (const profile of profiles) {
    if (profile.kind === 'imported') await dbDelete(profile.id)
  }
  if (activeId !== LOCAL_ID && activeId !== 'none') await activatePreferenceProfile(LOCAL_ID, false)
  emit()
}

export function subscribePreferenceProfiles(cb: (id: string) => void): () => void {
  const listener = (event: Event): void => cb((event as CustomEvent<string>).detail)
  window.addEventListener(PROFILE_EVENT, listener)
  return () => window.removeEventListener(PROFILE_EVENT, listener)
}

export function initPreferenceProfiles(): void {
  installStorageMirror()
  activeId = nativeGet(ACTIVE_KEY) ?? LOCAL_ID
  if (activeId === 'imported' || activeId.startsWith('imported-')) {
    try {
      const snapshot = JSON.parse(nativeGet(SNAPSHOT_KEY) ?? '{}') as Record<string, string>
      if (snapshot && typeof snapshot === 'object') applyValues(snapshot)
    } catch {
      // 快照损坏时保留当前 localStorage，稍后用 IndexedDB 覆盖。
    }
  }
  let localValues: Record<string, string> = {}
  if (activeId === LOCAL_ID) {
    localValues = snapshotPreferences()
  } else {
    try {
      localValues = JSON.parse(nativeGet(LOCAL_SNAPSHOT_KEY) ?? '{}') as Record<string, string>
    } catch {
      localValues = {}
    }
  }
  const now = Date.now()
  const local: PreferenceProfile = {
    id: LOCAL_ID,
    name: '本地偏好',
    kind: 'local',
    values: localValues,
    createdAt: now,
    updatedAt: now,
  }
  void dbGet(LOCAL_ID).then(async (existing) => {
    if (!existing) await dbPut(local)
    else if (activeId === LOCAL_ID && isAutosave()) {
      await dbPut({ ...existing, values: localValues, updatedAt: now })
      nativeSet(LOCAL_SNAPSHOT_KEY, JSON.stringify(localValues))
    } else if (activeId === LOCAL_ID) {
      applyValues(existing.values)
      writeSnapshot()
    }
    if (activeId !== LOCAL_ID && activeId !== 'none') {
      const active = await dbGet(activeId)
      if (active) {
        activeId = active.id
        applyValues(active.values)
        writeSnapshot()
      } else {
        await activatePreferenceProfile(LOCAL_ID, false)
      }
    }
  }).catch(() => { /* IndexedDB 不可用时仍可使用当前 localStorage */ })
  window.addEventListener('pagehide', () => { void saveActiveProfile() })
  window.addEventListener('lumi:flush-state', () => { void saveActiveProfile() })
}

initPreferenceProfiles()
