import { createClient, ClientEvent, SyncState } from 'matrix-js-sdk'

// Synapse URL. In production it comes from the VITE_HOMESERVER_URL environment variable
export const HOMESERVER_URL = import.meta.env.VITE_HOMESERVER_URL ?? 'http://localhost:8008'

const SESSION_KEY = 'shadowgram.session'

// Log in with username and password. The server returns an access token and a device ID;
// we save them so that a page reload doesn't require logging in again
export async function login(username, password) {
  const tempClient = createClient({ baseUrl: HOMESERVER_URL })
  const res = await tempClient.loginRequest({
    type: 'm.login.password',
    identifier: { type: 'm.id.user', user: username },
    password,
    initial_device_display_name: 'Shadowgram Web',
  })
  const session = {
    baseUrl: HOMESERVER_URL,
    userId: res.user_id,
    accessToken: res.access_token,
    deviceId: res.device_id,
  }
  localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  return session
}

export function loadSession() {
  const raw = localStorage.getItem(SESSION_KEY)
  return raw ? JSON.parse(raw) : null
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY)
}

// Creates a client from the session, enables encryption and starts syncing.
// Resolves with the client once the first sync has arrived and the room list is ready
export async function startClient(session) {
  const client = createClient({
    ...session,
    // Devices are verified by comparing emoji (SAS)
    verificationMethods: ['m.sas.v1'],
  })

  // Enable E2EE. This device's keys are stored in the browser's IndexedDB
  // and are never sent to the server unencrypted
  await client.initRustCrypto()

  // Subscribe in advance so we don't miss the event
  const firstSync = new Promise((resolve, reject) => {
    const onSync = (state, _prev, data) => {
      if (state === SyncState.Prepared) {
        client.off(ClientEvent.Sync, onSync)
        resolve()
      } else if (state === SyncState.Error) {
        client.off(ClientEvent.Sync, onSync)
        client.stopClient()
        reject(data?.error ?? new Error('Ошибка синхронизации'))
      }
    }
    client.on(ClientEvent.Sync, onSync)
  })

  await client.startClient({ initialSyncLimit: 20 })
  await firstSync
  return client
}

// Logout: the server deletes the token and the device; we delete the session and encryption keys from the browser
export async function logout(client) {
  try {
    await client.logout(true)
  } finally {
    clearSession()
    await client.clearStores()
  }
}
