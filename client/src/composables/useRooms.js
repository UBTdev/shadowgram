import { ref, onMounted, onUnmounted } from 'vue'
import { ClientEvent, RoomEvent, MatrixEventEvent, NotificationCountType } from 'matrix-js-sdk'

// 1. Finds the last message in the room. Returns the event itself, not the text
function lastMessageEvent(room) {
  const events = room.getLiveTimeline().getEvents()
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (ev.getType() === 'm.room.message' || ev.getType() === 'm.room.encrypted') return ev
  }
  return null // no messages in the room
}

// 2. Turns the event into the preview text
function lastMessagePreview(client, room, ev) {
  if (!ev) return ''
  // No key to decrypt it: the device isn't verified or the key hasn't arrived yet
  if (ev.isDecryptionFailure()) return '🔒 Не удалось расшифровать'
  // Still decrypting
  if (ev.getType() === 'm.room.encrypted') return '🔒 …'

  const body = ev.getContent().body ?? ''
  if (ev.getSender() === client.getUserId()) return 'You: ' + body
  const name = room.getMember(ev.getSender())?.name ?? ev.getSender()
  return name + ': ' + body
}

// 3. Status of your last message: null (not yours) | 'sent' | 'read'
function messageStatus(client, room, ev) {
  const myId = client.getUserId()
  if (!ev || ev.getSender() !== myId) return null

  // All members except you
  const others = room.getJoinedMembers().filter((member) => member.userId !== myId)
  // Has at least one of them read it
  const someoneRead = others.some((member) => room.hasUserReadEvent(member.userId, ev.getId()))
  return someoneRead ? 'read' : 'sent'
}

// Snapshot of the rooms as plain objects. The SDK objects themselves don't go into
// Vue's reactive state: they are large and change on their own
function snapshot(client) {
  return client
    .getRooms()
    .filter((room) => room.getMyMembership() === 'join')
    .map((room) => {
      const ev = lastMessageEvent(room) // look it up only ONCE
      return {
        id: room.roomId,
        name: room.name,
        preview: lastMessagePreview(client, room, ev),
        ts: room.getLastActiveTimestamp(),
        unread: room.getUnreadNotificationCount(NotificationCountType.Total),
        status: messageStatus(client, room, ev),
      }
    })
    .sort((a, b) => b.ts - a.ts)
}

// Events after which the list has to be rebuilt
const CLIENT_EVENTS = [
  ClientEvent.Sync, // every sync; it also updates the unread counters
  ClientEvent.Room, // a new room appeared
  ClientEvent.DeleteRoom, // a room was removed from the client
  RoomEvent.Timeline, // a new message, including your own
  RoomEvent.Name, // a room was renamed
  RoomEvent.MyMembership, // you were invited, joined or left
  RoomEvent.Receipt, // someone read messages
  MatrixEventEvent.Decrypted, // a message was decrypted (including old ones, from the backup)
]

export function useRooms(client) {
  const rooms = ref(snapshot(client))
  const update = () => {
    rooms.value = snapshot(client)
  }

  onMounted(() => CLIENT_EVENTS.forEach((e) => client.on(e, update)))
  onUnmounted(() => CLIENT_EVENTS.forEach((e) => client.off(e, update)))

  return rooms
}
