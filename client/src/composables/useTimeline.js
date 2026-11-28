import { ref, onMounted, onUnmounted } from 'vue'
import { RoomEvent, MatrixEventEvent, EventStatus } from 'matrix-js-sdk'

// What the timeline shows: regular messages and encrypted ones (either still
// decrypting or failed to decrypt). Edits (m.replace) are not shown as separate
// messages: the SDK puts the new text into the original message itself
function isShown(ev) {
  const type = ev.getType()
  return (type === 'm.room.message' || type === 'm.room.encrypted') && !ev.isRelation('m.replace')
}

// The kind of message and its text.
// kind: text | notice | emote | file | redacted | decrypting | undecryptable
function messageBody(ev) {
  if (ev.isRedacted()) return { kind: 'redacted', body: 'Сообщение удалено' }
  if (ev.isDecryptionFailure()) return { kind: 'undecryptable', body: '🔒 Не удалось расшифровать' }
  if (ev.getType() === 'm.room.encrypted') return { kind: 'decrypting', body: '🔒 Расшифровывается…' }

  // Take only body, plain text. formatted_body holds HTML from the other person:
  // inserting it with v-html without sanitizing is a direct path to XSS
  const { msgtype, body } = ev.getContent()
  const text = typeof body === 'string' ? body : ''
  switch (msgtype) {
    case 'm.notice': // bot messages
      return { kind: 'notice', body: text }
    case 'm.emote': // the /me command: "* Bob waves"
      return { kind: 'emote', body: text }
    case 'm.image':
    case 'm.video':
    case 'm.audio':
    case 'm.file': // for files, body holds the file name
      return { kind: 'file', body: text }
    default:
      return { kind: 'text', body: text }
  }
}

// Status of your message: sending | sent | failed.
// ev.status === null means the event is already on the server
function sendStatus(ev) {
  switch (ev.status) {
    case null:
    case EventStatus.SENT:
      return 'sent'
    case EventStatus.NOT_SENT:
    case EventStatus.CANCELLED:
      return 'failed'
    default: // ENCRYPTING, QUEUED, SENDING
      return 'sending'
  }
}

// Turns one SDK event into a plain object for the template
function toMessage(ev, myId) {
  const sender = ev.getSender()
  const mine = sender === myId
  return {
    // Key for v-for. Your not-yet-sent message has a temporary ID;
    // after sending, the server assigns the real one. The txnId stays the same,
    // so Vue doesn't recreate the bubble. Other people's and older messages have no txnId, so use the ID
    key: ev.getTxnId() ?? ev.getId(),
    id: ev.getId(),
    sender,
    senderName: ev.sender?.name ?? sender,
    mine,
    ts: ev.getTs(),
    ...messageBody(ev), // kind and body
    edited: !!ev.replacingEvent(), // to show "edited"
    status: mine ? sendStatus(ev) : null,
  }
}

// Timeline snapshot: messages from oldest to newest. As in useRooms, SDK objects
// don't go into Vue's reactive state, only plain copies
function snapshot(client, room) {
  const myId = client.getUserId()
  return room
    .getLiveTimeline()
    .getEvents()
    .filter(isShown)
    .map((ev) => toMessage(ev, myId))
}

// These events are emitted by the room itself, so there's no need to filter by room
const ROOM_EVENTS = [
  RoomEvent.Timeline, // a new event in the timeline, including your own not-yet-sent one
  RoomEvent.TimelineReset, // the timeline restarted: after a long time offline the server sent a gap
  RoomEvent.LocalEchoUpdated, // your message changed status: sending → sent or failed
  RoomEvent.Redaction, // a message was deleted
]

// These come from the client for all rooms at once, so we pick ours by roomId
const CLIENT_EVENTS = [
  MatrixEventEvent.Decrypted, // a message was decrypted, including old ones from the backup
  MatrixEventEvent.Replaced, // a message was edited
]

// roomId never changes inside the component: picking another chat
// recreates ChatView entirely (because of :key in App.vue)
export function useTimeline(client, roomId) {
  const room = client.getRoom(roomId)
  const messages = ref(room ? snapshot(client, room) : [])
  if (!room) return { messages, markRead: () => {} } // no such room, e.g. you left it

  const update = () => {
    messages.value = snapshot(client, room)
  }
  const updateIfThisRoom = (ev) => {
    if (ev.getRoomId() === roomId) update()
  }

  // Marks the chat as read up to the last event. Call it when the user
  // actually sees the end of the timeline. The server uses this marker to reset the unread
  // counter, and the other person sees a double check mark on their message
  function markRead() {
    // Search from the end for an event that is already on the server. Your not-yet-sent
    // message is skipped: a receipt can't be put on it, the SDK would throw
    const last = room
      .getLiveTimeline()
      .getEvents()
      .findLast((ev) => ev.status === null)
    // Already read (including in another client), so don't send an extra request.
    // The SDK records the receipt as soon as it's sent, so a repeat call won't get this far
    if (!last || room.hasUserReadEvent(client.getUserId(), last.getId())) return
    client.sendReadReceipt(last).catch((e) => console.error('Не удалось отметить прочитанным:', e))
  }

  onMounted(() => {
    ROOM_EVENTS.forEach((e) => room.on(e, update))
    CLIENT_EVENTS.forEach((e) => client.on(e, updateIfThisRoom))
  })
  onUnmounted(() => {
    ROOM_EVENTS.forEach((e) => room.off(e, update))
    CLIENT_EVENTS.forEach((e) => client.off(e, updateIfThisRoom))
  })

  return { messages, markRead }
}
