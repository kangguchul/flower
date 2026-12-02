const rooms = new Map();
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function roomCode() {
  let value = '';
  for (let index = 0; index < 4; index += 1) value += alphabet[Math.floor(Math.random() * alphabet.length)];
  return rooms.has(value) ? roomCode() : value;
}

function send(socket, message) {
  if (socket.readyState === 1) socket.send(JSON.stringify(message));
}

function closeRoom(room, message) {
  for (const socket of [room.host, room.guest]) {
    if (!socket) continue;
    send(socket, { type: 'closed', message });
    socket.room = null;
  }
  rooms.delete(room.code);
}

function iceCandidate(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || typeof value.candidate !== 'string' || value.candidate.length === 0) return undefined;
  const candidate = { candidate: value.candidate };
  if (typeof value.sdpMid === 'string') candidate.sdpMid = value.sdpMid;
  if (Number.isInteger(value.sdpMLineIndex)) candidate.sdpMLineIndex = value.sdpMLineIndex;
  if (typeof value.usernameFragment === 'string') candidate.usernameFragment = value.usernameFragment;
  return candidate;
}

export function voiceSignalMessage(message) {
  if (!message || message.type !== 'signal') return null;
  if (message.kind === 'offer' || message.kind === 'answer') {
    if (typeof message.sdp !== 'string' || message.sdp.length === 0 || message.sdp.length > 20000) return null;
    return { type: 'signal', kind: message.kind, sdp: message.sdp };
  }
  if (message.kind !== 'ice') return null;
  if (message.candidate == null) return { type: 'signal', kind: 'ice', candidate: null };
  const candidate = iceCandidate(message.candidate);
  if (!candidate) return null;
  return { type: 'signal', kind: 'ice', candidate };
}

export function forwardVoiceSignal(socket, message) {
  const room = socket?.room;
  if (!room) return false;
  const signal = voiceSignalMessage(message);
  if (!signal) return false;
  const peer = socket.seat === 'host' ? room.guest : socket.seat === 'guest' ? room.host : null;
  if (!peer || peer.readyState !== 1) return false;
  send(peer, signal);
  return true;
}

export function attachMultiplayer(webSocketServer) {
  webSocketServer.on('connection', socket => {
    socket.on('message', raw => {
      let message;
      try { message = JSON.parse(raw.toString()); }
      catch { return; }
      if (!message || typeof message !== 'object') return;

      if (message.type === 'create') {
        const code = roomCode();
        const room = {
          code,
          host: socket,
          guest: null,
          hostName: String(message.name || '나').slice(0, 12),
          guestName: ''
        };
        rooms.set(code, room);
        socket.room = room;
        socket.seat = 'host';
        send(socket, { type: 'created', code, seat: 'host', hostName: room.hostName });
        return;
      }

      if (message.type === 'join') {
        const room = rooms.get(String(message.code || '').trim().toUpperCase());
        if (!room || room.guest || socket === room.host) {
          send(socket, { type: 'error', message: '방을 찾을 수 없거나 이미 두 사람이 들어왔습니다.' });
          return;
        }
        room.guest = socket;
        room.guestName = String(message.name || '상대').slice(0, 12);
        socket.room = room;
        socket.seat = 'guest';
        const joined = { type: 'joined', code: room.code, hostName: room.hostName, guestName: room.guestName };
        send(room.host, { ...joined, seat: 'host' });
        send(room.guest, { ...joined, seat: 'guest' });
        return;
      }

      const room = socket.room;
      if (!room) return;
      if (message.type === 'signal') {
        forwardVoiceSignal(socket, message);
        return;
      }
      if (message.type === 'state' && socket.seat === 'host') {
        room.revision = Number(message.revision) || 0;
        if (room.guest) send(room.guest, { type: 'state', revision: room.revision, state: message.guestView });
        return;
      }
      if (message.type === 'action' && socket.seat === 'guest' && room.host) {
        send(room.host, { type: 'action', id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, action: message.action });
        return;
      }
      if (message.type === 'choice' && socket.seat === 'host' && room.guest) {
        send(room.guest, { type: 'choice', choice: message.choice });
      }
    });

    socket.on('close', () => {
      const room = socket.room;
      if (!room || !rooms.has(room.code)) return;
      closeRoom(room, '상대가 나갔습니다. 같이 하기를 다시 시작해 주세요.');
    });
  });
}
