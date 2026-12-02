import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameState } from '../engine/types';
import { viewForSeat, type DrawChoiceRequest, type GuestAction, type Seat } from './multiplayerView';
import { joinRoomVoice, packVoiceSignal, prepareRoomVoice, voiceSignalFromMessage, type RoomVoice } from './roomVoice';

export type MultiplayerStatus = 'off' | 'lobby' | 'waiting' | 'ready' | 'closed';

export interface IncomingAction {
  id: string;
  action: GuestAction;
}

export function useMultiplayer(enabled: boolean) {
  const socketRef = useRef<WebSocket | null>(null);
  const revisionRef = useRef(0);
  const seenRevisionRef = useRef(0);
  const [status, setStatus] = useState<MultiplayerStatus>(enabled ? 'lobby' : 'off');
  const [seat, setSeat] = useState<Seat | null>(null);
  const [code, setCode] = useState('');
  const [names, setNames] = useState({ host: '', guest: '' });
  const [error, setError] = useState('');
  const [addresses, setAddresses] = useState<string[]>([]);
  const [incomingState, setIncomingState] = useState<GameState | null>(null);
  const [incomingAction, setIncomingAction] = useState<IncomingAction | null>(null);
  const [choiceRequest, setChoiceRequest] = useState<DrawChoiceRequest | null>(null);
  const [voiceOn, setVoiceOn] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const voiceRef = useRef<RoomVoice | null>(null);

  const stopVoice = useCallback(() => {
    voiceRef.current?.close();
    voiceRef.current = null;
    setVoiceOn(false);
    setVoiceMuted(false);
  }, []);

  const startVoice = useCallback((nextSeat: Seat) => {
    if (voiceRef.current) return;
    const session = joinRoomVoice({
      offerer: nextSeat === 'host',
      send: signal => {
        const socket = socketRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) return;
        socket.send(JSON.stringify(packVoiceSignal(signal)));
      }
    });
    voiceRef.current = session;
    setVoiceOn(true);
    setVoiceMuted(false);
    if (nextSeat === 'host') session.negotiate();
  }, []);

  useEffect(() => stopVoice, [stopVoice]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch('/multiplayer/host', { signal: controller.signal })
      .then(response => response.json())
      .then((body: { ips?: string[] }) => setAddresses(body.ips ?? []))
      .catch(() => undefined);
    return () => controller.abort();
  }, [enabled]);

  const connect = useCallback(() => {
    if (socketRef.current && socketRef.current.readyState <= WebSocket.OPEN) return socketRef.current;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${protocol}//${window.location.host}/multiplayer`);
    socketRef.current = socket;
    socket.onmessage = event => {
      const message = JSON.parse(String(event.data)) as {
        type: string;
        code?: string;
        seat?: Seat;
        hostName?: string;
        guestName?: string;
        message?: string;
        state?: GameState;
        revision?: number;
        action?: GuestAction;
        id?: string;
        choice?: DrawChoiceRequest;
        kind?: string;
        sdp?: string;
        candidate?: RTCIceCandidateInit | null;
      };
      if (message.type === 'created') {
        setSeat('host');
        setCode(message.code ?? '');
        setNames({ host: message.hostName ?? '나', guest: '' });
        setStatus('waiting');
        setError('');
      } else if (message.type === 'joined') {
        const nextSeat = message.seat ?? null;
        setSeat(nextSeat);
        setCode(message.code ?? '');
        setNames({ host: message.hostName ?? '나', guest: message.guestName ?? '상대' });
        setStatus('ready');
        setError('');
        if (nextSeat) startVoice(nextSeat);
      } else if (message.type === 'signal') {
        const signal = voiceSignalFromMessage(message);
        if (signal) voiceRef.current?.handleSignal(signal);
      } else if (message.type === 'state' && message.state) {
        const revision = message.revision ?? 0;
        if (revision < seenRevisionRef.current) return;
        seenRevisionRef.current = revision;
        setIncomingState(message.state);
        setChoiceRequest(null);
      } else if (message.type === 'action' && message.action && message.id) {
        setIncomingAction({ id: message.id, action: message.action });
      } else if (message.type === 'choice' && message.choice) {
        setChoiceRequest(message.choice);
      } else if (message.type === 'error') {
        setError(message.message ?? '방에 들어가지 못했습니다.');
      } else if (message.type === 'closed') {
        stopVoice();
        setStatus('closed');
        setError(message.message ?? '상대가 나갔습니다.');
      }
    };
    socket.onerror = () => setError('같이 하기 연결이 되지 않았습니다. 개발 서버를 다시 실행해 주세요.');
    socket.onclose = () => {
      if (socketRef.current !== socket) return;
      stopVoice();
    };
    return socket;
  }, [startVoice, stopVoice]);

  const createRoom = useCallback((name: string) => {
    prepareRoomVoice();
    const socket = connect();
    const payload = JSON.stringify({ type: 'create', name });
    if (socket.readyState === WebSocket.OPEN) socket.send(payload);
    else socket.addEventListener('open', () => socket.send(payload), { once: true });
  }, [connect]);

  const joinRoom = useCallback((roomCode: string, name: string) => {
    prepareRoomVoice();
    const socket = connect();
    const payload = JSON.stringify({ type: 'join', code: roomCode.trim().toUpperCase(), name });
    if (socket.readyState === WebSocket.OPEN) socket.send(payload);
    else socket.addEventListener('open', () => socket.send(payload), { once: true });
  }, [connect]);

  const sendState = useCallback((state: GameState) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    revisionRef.current += 1;
    socket.send(JSON.stringify({
      type: 'state',
      revision: revisionRef.current,
      guestView: viewForSeat(state, 'guest')
    }));
  }, []);

  const sendAction = useCallback((action: GuestAction) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'action', action }));
  }, []);

  const sendChoiceRequest = useCallback((choice: DrawChoiceRequest) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'choice', choice }));
  }, []);

  const clearAction = useCallback(() => setIncomingAction(null), []);

  const toggleVoiceMute = useCallback(() => {
    setVoiceMuted(current => {
      const next = !current;
      voiceRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const leave = useCallback(() => {
    stopVoice();
    socketRef.current?.close();
    socketRef.current = null;
  }, [stopVoice]);

  return {
    enabled, status, seat, code, names, error, addresses,
    incomingState, incomingAction, choiceRequest,
    voiceOn, voiceMuted, toggleVoiceMute,
    createRoom, joinRoom, sendState, sendAction, sendChoiceRequest, clearAction, leave
  };
}
