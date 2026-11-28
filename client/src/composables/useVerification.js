import { ref, onMounted, onUnmounted } from 'vue'
import {
  CryptoEvent,
  VerificationPhase,
  VerificationRequestEvent,
  VerifierEvent,
} from 'matrix-js-sdk/lib/crypto-api/index.js'

// Verifying this device from another of your own devices (e.g. Element)
// by comparing emoji. After verification:
//  - the device is signed with your cross-signing key, so your contacts trust it;
//  - the old device sends the backup key by itself, and the old history gets decrypted.
export function useVerification(client) {
  const crypto = client.getCrypto()

  // null: not known yet; true/false: whether this device is verified
  const deviceVerified = ref(null)
  // idle | waiting | emoji | confirming | done | cancelled
  const state = ref('idle')
  const emojis = ref([])
  const error = ref('')

  let request = null
  let sas = null
  let verifierAttached = false

  async function refreshStatus() {
    // If the user has no cross-signing at all (never logged in to Element),
    // there's nothing to verify against. We'll handle this case later; for now no banner
    const hasCrossSigning = await crypto.userHasCrossSigningKeys()
    if (!hasCrossSigning) {
      deviceVerified.value = true
      return
    }
    const status = await crypto.getDeviceVerificationStatus(client.getUserId(), client.getDeviceId())
    deviceVerified.value = !!status?.crossSigningVerified
  }

  function attachVerifier(verifier) {
    if (verifierAttached) return
    verifierAttached = true

    // Both sides computed the same emoji, so show them to the user
    verifier.on(VerifierEvent.ShowSas, (callbacks) => {
      sas = callbacks
      emojis.value = callbacks.sas.emoji ?? []
      state.value = 'emoji'
    })

    verifier
      .verify()
      .then(async () => {
        state.value = 'done'
        await refreshStatus()
      })
      .catch((e) => {
        if (state.value === 'done') return
        state.value = 'cancelled'
        error.value = e?.message ?? ''
      })
  }

  function track(req) {
    request = req
    verifierAttached = false
    emojis.value = []
    error.value = ''
    state.value = 'waiting'

    const onChange = async () => {
      if (req.phase === VerificationPhase.Cancelled) {
        req.off(VerificationRequestEvent.Change, onChange)
        if (state.value !== 'done') state.value = 'cancelled'
        return
      }
      // The other side has already started the emoji comparison
      if (req.verifier) {
        attachVerifier(req.verifier)
        return
      }
      // Both sides are ready, so we start the emoji comparison ourselves
      if (req.phase === VerificationPhase.Ready && !verifierAttached) {
        try {
          attachVerifier(await req.startVerification('m.sas.v1'))
        } catch (e) {
          // If the other side started at the same moment, use its process
          if (req.verifier) attachVerifier(req.verifier)
          else {
            state.value = 'cancelled'
            error.value = e?.message ?? ''
          }
        }
      }
    }

    req.on(VerificationRequestEvent.Change, onChange)
    onChange()
  }

  // We ask to verify this device: the request goes to all your other clients
  async function start() {
    try {
      track(await crypto.requestOwnUserVerification())
    } catch (e) {
      state.value = 'cancelled'
      error.value = e?.message ?? ''
    }
  }

  // Verification was started from another device (e.g. in Element: "Verify session")
  async function onIncoming(req) {
    if (!req.isSelfVerification || state.value !== 'idle') return
    await req.accept()
    track(req)
  }

  async function confirm() {
    state.value = 'confirming'
    await sas?.confirm()
  }

  function mismatch() {
    sas?.mismatch()
    state.value = 'cancelled'
    error.value = 'Эмодзи не совпали. Возможно, кто-то вмешивается в соединение'
  }

  function close() {
    if (request && request.phase !== VerificationPhase.Done && request.phase !== VerificationPhase.Cancelled) {
      request.cancel().catch(() => {})
    }
    request = null
    sas = null
    state.value = 'idle'
  }

  const onTrustChanged = (userId) => {
    if (userId === client.getUserId()) refreshStatus()
  }

  onMounted(() => {
    refreshStatus()
    client.on(CryptoEvent.VerificationRequestReceived, onIncoming)
    client.on(CryptoEvent.UserTrustStatusChanged, onTrustChanged)
  })
  onUnmounted(() => {
    client.off(CryptoEvent.VerificationRequestReceived, onIncoming)
    client.off(CryptoEvent.UserTrustStatusChanged, onTrustChanged)
  })

  return { deviceVerified, state, emojis, error, start, confirm, mismatch, close }
}
