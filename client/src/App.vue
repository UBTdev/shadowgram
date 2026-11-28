<script setup>
import { ref, shallowRef, onMounted } from 'vue'
import { loadSession, clearSession, startClient, logout } from './matrix'
import LoginForm from './components/LoginForm.vue'
import RoomList from './components/RoomList.vue'
import ChatView from './components/ChatView.vue'

// shallowRef, not ref: otherwise Vue wraps the whole SDK client in reactive proxies,
// which is slow and breaks the SDK's internal logic
const client = shallowRef(null)
const status = ref('loading') // loading | login | ready
const error = ref('')
const selectedRoomId = ref(null)

async function start(session) {
  status.value = 'loading'
  error.value = ''
  try {
    client.value = await startClient(session)
    status.value = 'ready'
  } catch (e) {
    // The token is no longer valid (e.g. the session was ended from Element), so forget it
    if (e.errcode === 'M_UNKNOWN_TOKEN') clearSession()
    error.value = `Не удалось подключиться: ${e.message}`
    status.value = 'login'
  }
}

async function onLogout() {
  await logout(client.value)
  client.value = null
  status.value = 'login'
  selectedRoomId.value = null
}

// On page load, try to resume the saved session
onMounted(() => {
  const session = loadSession()
  if (session) start(session)
  else status.value = 'login'
})
</script>

<template>
  <main class="min-h-screen bg-zinc-900 text-zinc-100">
    <div v-if="status === 'loading'" class="flex min-h-screen items-center justify-center text-zinc-400">Загрузка…</div>

    <div v-else-if="status === 'login'" class="flex min-h-screen flex-col items-center justify-center gap-4 p-4">
      <LoginForm @logged-in="start" />
      <p v-if="error" class="text-sm text-red-400">{{ error }}</p>
    </div>
    <div class="flex" v-else>
      <RoomList :client="client" @logout="onLogout" @select="selectedRoomId = $event" />
      <ChatView
        v-if="selectedRoomId"
        :key="selectedRoomId"
        :client="client"
        :room-id="selectedRoomId"
        @close="selectedRoomId = null"
      />
      <div v-else class="flex flex-1 items-center justify-center text-zinc-500 select-none bg-mist-900">Выберите чат</div>
    </div>
  </main>
</template>
