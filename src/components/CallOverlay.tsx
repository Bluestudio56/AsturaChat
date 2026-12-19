import React, { useEffect, useRef, useState } from 'react';
import AgoraRTC, { type IAgoraRTCClient, type ICameraVideoTrack, type IMicrophoneAudioTrack } from 'agora-rtc-sdk-ng';
import {
  BellOff,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneOff,
  PictureInPicture2,
  RefreshCw,
  Send,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { Avatar } from './AsturaLogo.tsx';
import type { CallRecord, ChatMessage, UserProfile } from '../types.ts';

interface CallOverlayProps {
  call: CallRecord;
  currentUser: UserProfile;
  isIncoming: boolean;
  wsSend: (type: string, payload: Record<string, unknown>) => void;
  wsSignalRef: React.MutableRefObject<((type: string, payload: Record<string, unknown>) => void) | null>;
  latestMessageEvent?: { type: string; payload: unknown } | null;
  onClosed: () => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

export function CallOverlay({
  call,
  currentUser,
  isIncoming,
  wsSend,
  wsSignalRef,
  latestMessageEvent,
  onClosed,
}: CallOverlayProps) {
  const [callState, setCallState] = useState<'ringing' | 'connecting' | 'connected'>(
    isIncoming ? 'ringing' : 'connecting'
  );
  const [muted, setMuted] = useState(false);
  const [ringMuted, setRingMuted] = useState(false);
  const [videoOff, setVideoOff] = useState(call.call_type !== 'video');
  const [speakerOn, setSpeakerOn] = useState(true);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [fullscreen, setFullscreen] = useState(false);
  const [duration, setDuration] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [remotePeers, setRemotePeers] = useState<string[]>([]);
  const [audioLevel, setAudioLevel] = useState(0);

  // In-call chat drawer state
  const [showCallChat, setShowCallChat] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [chatSending, setChatSending] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatUnread, setChatUnread] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const remoteVideosRef = useRef<Map<string, MediaStream>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const offerSentRef = useRef<Set<string>>(new Set());
  const pendingSignalsRef = useRef<Array<{ type: string; payload: Record<string, unknown> }>>([]);
  const processSignalRef = useRef<((type: string, payload: Record<string, unknown>) => Promise<void>) | null>(null);
  const agoraClientRef = useRef<IAgoraRTCClient | null>(null);
  const agoraTracksRef = useRef<{ audio?: IMicrophoneAudioTrack; video?: ICameraVideoTrack }>({});
  const ringtoneRef = useRef<{ stop: () => void } | null>(null);

  const otherParticipants = call.participants.filter((p) => p.user_id !== currentUser.id);
  const primaryPeer = otherParticipants[0];
  const peerDisplayName =
    primaryPeer?.full_name || call.caller?.full_name || 'AsturaChat User';

  // Always queue incoming WebSocket signaling events until media & handler are ready
  useEffect(() => {
    wsSignalRef.current = (type, payload) => {
      if (String(payload.callId || '') !== call.id) return;
      if (processSignalRef.current) {
        void processSignalRef.current(type, payload);
      } else {
        pendingSignalsRef.current.push({ type, payload });
      }
    };
    return () => {
      wsSignalRef.current = null;
    };
  }, [call.id, wsSignalRef]);

  // Real luxury incoming ringtone + spoken caller voice announcement + outgoing ringback tone
  useEffect(() => {
    if (callState !== 'ringing' || ringMuted) {
      ringtoneRef.current?.stop();
      ringtoneRef.current = null;
      return;
    }

    let active = true;
    let ringInterval: ReturnType<typeof setInterval> | null = null;
    let voiceInterval: ReturnType<typeof setInterval> | null = null;
    let audioCtx: AudioContext | null = null;

    const speakIncoming = () => {
      if (!active || !isIncoming || !('speechSynthesis' in window)) return;
      try {
        window.speechSynthesis.cancel();
        const phrase = `Incoming AsturaChat ${call.call_type} call from ${peerDisplayName}`;
        const utter = new SpeechSynthesisUtterance(phrase);
        utter.rate = 0.96;
        utter.pitch = 1.02;
        utter.volume = 0.9;
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore speech synthesis restrictions
      }
    };

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new AudioCtx();
      void audioCtx.resume().catch(() => {});

      const playIncomingChime = () => {
        if (!active || !audioCtx) return;
        const now = audioCtx.currentTime;

        const playNote = (
          freq: number,
          offset: number,
          dur: number,
          peak: number,
          wave: OscillatorType = 'sine'
        ) => {
          if (!audioCtx) return;
          const osc = audioCtx.createOscillator();
          const overtone = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          const filter = audioCtx.createBiquadFilter();

          osc.type = wave;
          overtone.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + offset);
          overtone.frequency.setValueAtTime(freq * 2, now + offset);

          filter.type = 'lowpass';
          filter.frequency.setValueAtTime(2600, now + offset);

          const overGain = audioCtx.createGain();
          overGain.gain.setValueAtTime(0.18, now + offset);

          gain.gain.setValueAtTime(0.0005, now + offset);
          gain.gain.linearRampToValueAtTime(peak, now + offset + 0.025);
          gain.gain.exponentialRampToValueAtTime(0.0006, now + offset + dur);

          osc.connect(filter);
          overtone.connect(overGain);
          overGain.connect(filter);
          filter.connect(gain);
          gain.connect(audioCtx.destination);

          osc.start(now + offset);
          overtone.start(now + offset);
          osc.stop(now + offset + dur + 0.05);
          overtone.stop(now + offset + dur + 0.05);
        };

        // Warm sustained harmonic pad (D major 9 -> G major 9 feel)
        [146.83, 220.0, 293.66, 369.99].forEach((freq) => {
          playNote(freq, 0.0, 1.85, 0.028, 'sine');
        });
        [196.0, 246.94, 293.66, 440.0].forEach((freq) => {
          playNote(freq, 1.75, 1.7, 0.024, 'sine');
        });

        // Melodic luxury AsturaChat bell phrase
        const melody: Array<[number, number, number]> = [
          [587.33, 0.0, 0.65],  // D5
          [739.99, 0.22, 0.65], // F#5
          [880.0, 0.44, 0.72],  // A5
          [1174.66, 0.68, 0.95], // D6
          [987.77, 1.08, 0.55], // B5
          [880.0, 1.32, 0.65],  // A5
          [783.99, 1.75, 0.68], // G5
          [987.77, 1.98, 0.68], // B5
          [1174.66, 2.22, 0.85], // D6
          [1318.51, 2.48, 0.92], // E6
          [1174.66, 2.86, 0.95], // D6
        ];
        melody.forEach(([freq, offset, dur], idx) => {
          playNote(freq, offset, dur, 0.085, idx % 2 === 0 ? 'triangle' : 'sine');
        });

        if ('vibrate' in navigator) {
          try {
            navigator.vibrate([260, 120, 260, 160, 180]);
          } catch {
            // Ignore vibration error
          }
        }
      };

      const playOutgoingRingback = () => {
        if (!active || !audioCtx) return;
        const now = audioCtx.currentTime;
        const osc1 = audioCtx.createOscillator();
        const osc2 = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc1.type = 'sine';
        osc2.type = 'sine';
        osc1.frequency.setValueAtTime(440, now);
        osc2.frequency.setValueAtTime(480, now);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.045, now + 0.04);
        gain.gain.setValueAtTime(0.045, now + 1.15);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + 1.25);
        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(audioCtx.destination);
        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 1.3);
        osc2.stop(now + 1.3);
      };

      if (isIncoming) {
        playIncomingChime();
        speakIncoming();
        ringInterval = setInterval(playIncomingChime, 4200);
        voiceInterval = setInterval(speakIncoming, 8600);
      } else {
        playOutgoingRingback();
        ringInterval = setInterval(playOutgoingRingback, 3200);
      }
    } catch {
      // Ignore autoplay restrictions
    }

    ringtoneRef.current = {
      stop: () => {
        active = false;
        if (ringInterval) clearInterval(ringInterval);
        if (voiceInterval) clearInterval(voiceInterval);
        if ('speechSynthesis' in window) {
          try {
            window.speechSynthesis.cancel();
          } catch {
            // Ignore
          }
        }
        if ('vibrate' in navigator) {
          try {
            navigator.vibrate(0);
          } catch {
            // Ignore
          }
        }
        if (audioCtx) {
          void audioCtx.close().catch(() => {});
        }
      },
    };

    return () => {
      ringtoneRef.current?.stop();
    };
  }, [callState, isIncoming, ringMuted, call.call_type, peerDisplayName]);

  // Call duration timer
  useEffect(() => {
    if (callState !== 'connected') return;
    const iv = setInterval(() => setDuration((d) => d + 1), 1000);
    return () => clearInterval(iv);
  }, [callState]);

  // Live audio-level speaking ring visualizer using Web Audio AnalyserNode
  useEffect(() => {
    if (callState !== 'connected') {
      setAudioLevel(0);
      return;
    }

    let rafId = 0;
    let analyserCtx: AudioContext | null = null;
    const sources: MediaStreamAudioSourceNode[] = [];
    const analysers: AnalyserNode[] = [];

    const attachStream = (stream: MediaStream | null) => {
      if (!analyserCtx || !stream) return;
      if (stream.getAudioTracks().length === 0) return;
      try {
        const source = analyserCtx.createMediaStreamSource(stream);
        const analyser = analyserCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.75;
        source.connect(analyser);
        sources.push(source);
        analysers.push(analyser);
      } catch {
        // Ignore restricted tracks
      }
    };

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      analyserCtx = new AudioCtx();
      void analyserCtx.resume().catch(() => {});

      attachStream(localStreamRef.current);
      for (const rs of remoteVideosRef.current.values()) {
        attachStream(rs);
      }

      if (analysers.length > 0) {
        const dataArray = new Uint8Array(analysers[0].frequencyBinCount);
        const tick = () => {
          let peak = 0;
          for (const analyser of analysers) {
            analyser.getByteFrequencyData(dataArray);
            let sum = 0;
            for (let i = 0; i < dataArray.length; i += 1) {
              sum += dataArray[i];
            }
            const avg = sum / dataArray.length / 255;
            if (avg > peak) peak = avg;
          }
          setAudioLevel(Math.min(1, peak * 2.8));
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      }
    } catch {
      // Ignore AudioContext restriction
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      sources.forEach((s) => {
        try {
          s.disconnect();
        } catch {
          // Ignore
        }
      });
      if (analyserCtx) {
        void analyserCtx.close().catch(() => {});
      }
    };
  }, [callState, remotePeers.length]);

  // Load recent conversation messages when the in-call chat panel opens
  useEffect(() => {
    if (!showCallChat || !call.conversation_id) return;
    setChatUnread(0);
    let cancelled = false;
    setChatLoading(true);
    apiFetch<{ messages: ChatMessage[] }>(`/api/conversations/${call.conversation_id}/messages`)
      .then((res) => {
        if (!cancelled) {
          setChatMessages(res.messages.slice(-60));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setChatLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showCallChat, call.conversation_id]);

  // Append real-time incoming messages for this call's conversation
  useEffect(() => {
    if (!latestMessageEvent || latestMessageEvent.type !== 'message:new' || !call.conversation_id) return;
    const incoming = latestMessageEvent.payload as ChatMessage;
    if (!incoming || incoming.conversation_id !== call.conversation_id) return;
    setChatMessages((prev) => (prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]));
    if (!showCallChat && incoming.sender_id !== currentUser.id) {
      setChatUnread((c) => c + 1);
    }
  }, [latestMessageEvent, call.conversation_id, showCallChat, currentUser.id]);

  // Auto-scroll in-call chat to latest message
  useEffect(() => {
    if (showCallChat) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatMessages.length, showCallChat]);

  const handleSendInCallMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatDraft.trim();
    if (!text || !call.conversation_id || chatSending) return;
    setChatSending(true);
    try {
      const res = await apiFetch<{ message: ChatMessage }>(
        `/api/conversations/${call.conversation_id}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            messageType: 'text',
            body: text,
            encryptedPayload: '',
            replyToId: null,
          }),
        }
      );
      setChatMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      setChatDraft('');
    } catch {
      // Keep draft so user can retry without losing text
    } finally {
      setChatSending(false);
    }
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      cleanupMedia();
    };
  }, []);

  const cleanupMedia = () => {
    ringtoneRef.current?.stop();
    processSignalRef.current = null;
    pendingSignalsRef.current = [];
    offerSentRef.current.clear();

    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;

    for (const pc of peerConnectionsRef.current.values()) {
      pc.close();
    }
    peerConnectionsRef.current.clear();

    if (agoraTracksRef.current.audio) {
      agoraTracksRef.current.audio.close();
    }
    if (agoraTracksRef.current.video) {
      agoraTracksRef.current.video.close();
    }
    agoraTracksRef.current = {};
    if (agoraClientRef.current) {
      void agoraClientRef.current.leave().catch(() => {});
      agoraClientRef.current = null;
    }
  };

  // Start WebRTC or Agora session once accepted / initiated
  const startMediaEngine = async (notifyCallerReady = false) => {
    setCallState('connecting');
    setErrorMsg('');

    try {
      const tokenInfo = await apiFetch<{
        configured: boolean;
        appId?: string;
        channelName: string;
        token?: string;
        uid: number;
      }>(`/api/calls/${call.id}/token`, { method: 'POST' });

      if (tokenInfo.configured && tokenInfo.appId && tokenInfo.token) {
        await startAgoraSession(tokenInfo.appId, tokenInfo.channelName, tokenInfo.token, tokenInfo.uid);
        return;
      }
    } catch {
      // Fall back to peer-to-peer WebRTC
    }

    await startWebRtcSession(notifyCallerReady);
  };

  const startAgoraSession = async (appId: string, channel: string, token: string, uid: number) => {
    try {
      const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
      agoraClientRef.current = client;

      client.on('user-published', async (user, mediaType) => {
        await client.subscribe(user, mediaType);
        const peerId = String(user.uid);
        if (mediaType === 'audio') {
          user.audioTrack?.play();
        }
        if (mediaType === 'video' && user.videoTrack) {
          const mediaStream = new MediaStream([user.videoTrack.getMediaStreamTrack()]);
          remoteVideosRef.current.set(peerId, mediaStream);
          setRemotePeers(Array.from(remoteVideosRef.current.keys()));
        }
        setCallState('connected');
      });

      client.on('user-unpublished', (user) => {
        const peerId = String(user.uid);
        remoteVideosRef.current.delete(peerId);
        setRemotePeers(Array.from(remoteVideosRef.current.keys()));
      });

      await client.join(appId, channel, token, uid);
      const audioTrack = await AgoraRTC.createMicrophoneAudioTrack();
      agoraTracksRef.current.audio = audioTrack;

      const tracksToPublish: Array<IMicrophoneAudioTrack | ICameraVideoTrack> = [audioTrack];
      if (call.call_type === 'video') {
        const videoTrack = await AgoraRTC.createCameraVideoTrack({ facingMode });
        agoraTracksRef.current.video = videoTrack;
        tracksToPublish.push(videoTrack);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = new MediaStream([videoTrack.getMediaStreamTrack()]);
        }
      }
      await client.publish(tracksToPublish);
      setCallState('connected');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Camera or microphone permission is required.');
    }
  };

  const createPeerConnection = (targetUserId: string, stream: MediaStream) => {
    const existing = peerConnectionsRef.current.get(targetUserId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        wsSend('webrtc:ice', {
          callId: call.id,
          targetUserId,
          candidate: e.candidate,
        });
      }
    };

    pc.ontrack = (e) => {
      const remoteStream = e.streams[0] || new MediaStream([e.track]);
      remoteVideosRef.current.set(targetUserId, remoteStream);
      setRemotePeers(Array.from(remoteVideosRef.current.keys()));
      setCallState('connected');
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        setCallState('connected');
      } else if (pc.connectionState === 'failed') {
        setErrorMsg('Call connection dropped. Please check your network and try again.');
      }
    };

    peerConnectionsRef.current.set(targetUserId, pc);
    return pc;
  };

  const sendOfferToPeer = async (targetUserId: string, stream: MediaStream) => {
    if (!targetUserId || targetUserId === currentUser.id || offerSentRef.current.has(targetUserId)) return;
    offerSentRef.current.add(targetUserId);
    const pc = createPeerConnection(targetUserId, stream);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    wsSend('webrtc:offer', { callId: call.id, targetUserId, sdp: offer });
  };

  const startWebRtcSession = async (notifyCallerReady = false) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: call.call_type === 'video' ? { facingMode } : false,
      });
      localStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      const handleSignal = async (type: string, payload: Record<string, unknown>) => {
        if (type === 'webrtc:ready') {
          const fromUserId = String(payload.fromUserId || '');
          setCallState('connected');
          await sendOfferToPeer(fromUserId, stream);
        } else if (type === 'call:accepted') {
          const acceptedBy = String(payload.acceptedBy || '');
          if (acceptedBy && acceptedBy !== currentUser.id) {
            setCallState('connecting');
            // Offer is triggered cleanly on webrtc:ready; if caller didn't get it within 1.5s, initiate offer
            window.setTimeout(() => {
              if (peerConnectionsRef.current.size === 0 && localStreamRef.current) {
                void sendOfferToPeer(acceptedBy, stream);
              }
            }, 1500);
          }
        } else if (type === 'webrtc:offer') {
          const fromUserId = String(payload.fromUserId || '');
          const pc = createPeerConnection(fromUserId, stream);
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp as RTCSessionDescriptionInit));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          wsSend('webrtc:answer', { callId: call.id, targetUserId: fromUserId, sdp: answer });
          setCallState('connected');
        } else if (type === 'webrtc:answer') {
          const fromUserId = String(payload.fromUserId || '');
          const pc = peerConnectionsRef.current.get(fromUserId);
          if (pc && pc.signalingState !== 'stable') {
            await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp as RTCSessionDescriptionInit));
            setCallState('connected');
          }
        } else if (type === 'webrtc:ice') {
          const fromUserId = String(payload.fromUserId || '');
          const pc = peerConnectionsRef.current.get(fromUserId);
          if (pc && payload.candidate) {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate as RTCIceCandidateInit)).catch(() => {});
          }
        }
      };

      processSignalRef.current = handleSignal;

      // Flush any queued signals that arrived before mic/camera permissions finished
      const queued = [...pendingSignalsRef.current];
      pendingSignalsRef.current = [];
      for (const sig of queued) {
        await handleSignal(sig.type, sig.payload);
      }

      if (notifyCallerReady) {
        const callerId = call.caller_id;
        if (callerId && callerId !== currentUser.id) {
          wsSend('webrtc:ready', { callId: call.id, targetUserId: callerId });
        }
        setCallState('connected');
      } else if (!isIncoming) {
        setCallState('ringing');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Permission error: ${err.message}. Allow camera and microphone access in your browser.`
          : 'Unable to access microphone or camera.'
      );
    }
  };

  useEffect(() => {
    if (!isIncoming) {
      void startMediaEngine(false);
    }
  }, []);

  const handleAccept = async () => {
    ringtoneRef.current?.stop();
    try {
      await apiFetch(`/api/calls/${call.id}/accept`, { method: 'POST' });
      await startMediaEngine(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to accept call.');
    }
  };

  const handleDecline = async () => {
    ringtoneRef.current?.stop();
    await apiFetch(`/api/calls/${call.id}/decline`, { method: 'POST' }).catch(() => {});
    cleanupMedia();
    onClosed();
  };

  const handleEnd = async () => {
    ringtoneRef.current?.stop();
    await apiFetch(`/api/calls/${call.id}/end`, { method: 'POST' }).catch(() => {});
    cleanupMedia();
    onClosed();
  };

  const toggleMute = async () => {
    const next = !muted;
    setMuted(next);
    if (agoraTracksRef.current.audio) {
      await agoraTracksRef.current.audio.setMuted(next);
    }
    localStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
  };

  const toggleVideo = async () => {
    const nextOff = !videoOff;
    setVideoOff(nextOff);
    if (agoraTracksRef.current.video) {
      await agoraTracksRef.current.video.setMuted(nextOff);
    }
    localStreamRef.current?.getVideoTracks().forEach((t) => {
      t.enabled = !nextOff;
    });
  };

  const switchCamera = async () => {
    const nextMode = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextMode);
    if (localStreamRef.current && call.call_type === 'video') {
      try {
        const newStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: nextMode } });
        const newTrack = newStream.getVideoTracks()[0];
        const oldTrack = localStreamRef.current.getVideoTracks()[0];
        if (oldTrack) {
          localStreamRef.current.removeTrack(oldTrack);
          oldTrack.stop();
        }
        localStreamRef.current.addTrack(newTrack);
        if (localVideoRef.current) localVideoRef.current.srcObject = localStreamRef.current;
        for (const pc of peerConnectionsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) await sender.replaceTrack(newTrack);
        }
      } catch {
        // Device may only have one camera
      }
    }
  };

  const togglePip = async () => {
    if (localVideoRef.current && document.pictureInPictureEnabled) {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture().catch(() => {});
      } else {
        await localVideoRef.current.requestPictureInPicture().catch(() => {});
      }
    }
  };

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      await containerRef.current.requestFullscreen().catch(() => {});
      setFullscreen(true);
    } else {
      await document.exitFullscreen().catch(() => {});
      setFullscreen(false);
    }
  };

  const formatDuration = (sec: number) => {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  };

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 bg-[#070706]/96 backdrop-blur-xl flex flex-col justify-between p-6 text-[#F5F1E6]"
    >
      {/* Top Info */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs text-[#D6AF45] tracking-wider uppercase font-semibold">
            {call.is_group ? 'Group ' : ''}
            {call.call_type === 'video' ? 'Video Call' : 'Voice Call'}
          </p>
          <h2 className="font-display text-2xl font-bold mt-0.5">
            {call.is_group
              ? `${otherParticipants.length + 1} Participants`
              : peerDisplayName}
          </h2>
          <p className="text-xs text-[#A89D82] font-mono-tabular mt-0.5">
            {callState === 'connected' ? formatDuration(duration) : callState === 'ringing' ? 'Ringing...' : 'Connecting...'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {callState === 'ringing' && isIncoming && (
            <button
              type="button"
              onClick={() => setRingMuted((m) => !m)}
              className={`w-10 h-10 rounded-full border flex items-center justify-center cursor-pointer ${
                ringMuted
                  ? 'bg-[#D6AF45]/20 border-[#D6AF45] text-[#F5CF65]'
                  : 'bg-[#1A1711] border-[#292317] hover:border-[#D6AF45]'
              }`}
              title={ringMuted ? 'Unmute ringtone' : 'Silence ringtone'}
            >
              <BellOff className="w-4 h-4" />
            </button>
          )}
          {call.call_type === 'video' && (
            <button
              type="button"
              onClick={togglePip}
              className="w-10 h-10 rounded-full bg-[#1A1711] border border-[#292317] flex items-center justify-center hover:border-[#D6AF45] cursor-pointer"
              title="Picture-in-Picture"
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={toggleFullscreen}
            className="w-10 h-10 rounded-full bg-[#1A1711] border border-[#292317] flex items-center justify-center hover:border-[#D6AF45] cursor-pointer"
            title="Fullscreen"
          >
            {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="mx-auto max-w-md p-3 rounded-xl bg-red-950/70 border border-red-700/60 text-xs text-red-200 text-center">
          {errorMsg}
        </div>
      )}

      {/* Center Stage + Optional Slide-Over In-Call Chat */}
      <div className="flex-1 flex gap-4 my-4 min-h-0 relative">
        <div className="flex-1 flex items-center justify-center relative overflow-hidden rounded-2xl border border-[#292317] bg-[#0D0C09]">
          {call.call_type === 'video' && remotePeers.length > 0 ? (
            <div className={`grid w-full h-full gap-2 p-2 ${remotePeers.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {remotePeers.map((peerId) => (
                <RemoteMediaTile
                  key={peerId}
                  stream={remoteVideosRef.current.get(peerId) || null}
                  speakerOn={speakerOn}
                />
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-4 text-center p-6">
              {remotePeers.map((peerId) => (
                <RemoteAudioElement
                  key={peerId}
                  stream={remoteVideosRef.current.get(peerId) || null}
                  speakerOn={speakerOn}
                />
              ))}
              <div className="relative flex items-center justify-center">
                <div
                  className={`absolute inset-0 rounded-full border-2 border-[#F5CF65]/70 transition-transform duration-100 pointer-events-none ${
                    callState === 'ringing' ? 'animate-ping opacity-35' : ''
                  }`}
                  style={
                    callState === 'connected'
                      ? {
                          transform: `scale(${1 + audioLevel * 0.42})`,
                          opacity: Math.max(0.2, audioLevel * 0.9),
                        }
                      : undefined
                  }
                />
                <div
                  className={`p-2 rounded-full border border-[#D6AF45]/70 gold-glow-subtle transition-transform duration-100 ${
                    callState === 'ringing' ? 'animate-pulse' : ''
                  }`}
                  style={
                    callState === 'connected'
                      ? { transform: `scale(${1 + audioLevel * 0.08})` }
                      : undefined
                  }
                >
                  <Avatar
                    src={primaryPeer?.avatar_url || call.caller?.avatar_url}
                    name={peerDisplayName}
                    size={112}
                  />
                </div>
              </div>
              <div>
                <p className="font-display text-3xl font-bold">{peerDisplayName}</p>
                <p className="text-sm text-[#A89D82] mt-1">
                  {isIncoming && callState === 'ringing'
                    ? `Incoming ${call.call_type} call...`
                    : callState === 'connected'
                    ? audioLevel > 0.12
                      ? 'Speaking • Encrypted HD audio'
                      : 'Encrypted real-time voice connected'
                    : 'Calling... waiting for answer'}
                </p>
              </div>
              {call.is_group === 1 && (
                <div className="flex items-center gap-2 text-xs text-[#D6AF45]">
                  <Users className="w-4 h-4" />
                  <span>{call.participants.length} members in session</span>
                </div>
              )}
            </div>
          )}

          {/* Self Preview */}
          {call.call_type === 'video' && (
            <video
              ref={localVideoRef}
              autoPlay
              muted
              playsInline
              className={`absolute bottom-4 right-4 w-32 sm:w-44 aspect-video rounded-xl object-cover border border-[#D6AF45]/60 bg-black ${
                videoOff ? 'opacity-20' : 'opacity-100'
              }`}
            />
          )}
        </div>

        {/* In-Call Chat Drawer */}
        {showCallChat && call.conversation_id && (
          <div className="absolute inset-0 sm:static sm:w-80 lg:w-96 z-20 flex flex-col rounded-2xl border border-[#D6AF45]/40 bg-[#12100B]/95 backdrop-blur-xl overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-[#292317] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-[#D6AF45]" />
                <span className="text-sm font-semibold text-[#F5F1E6]">In-Call Chat</span>
              </div>
              <button
                type="button"
                onClick={() => setShowCallChat(false)}
                className="w-8 h-8 rounded-full bg-[#1A1711] border border-[#292317] flex items-center justify-center hover:border-[#D6AF45] cursor-pointer"
                title="Close chat"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {chatLoading ? (
                <p className="text-xs text-[#A89D82] text-center py-8">Loading messages...</p>
              ) : chatMessages.length === 0 ? (
                <p className="text-xs text-[#A89D82] text-center py-8">
                  Send a message without leaving this call.
                </p>
              ) : (
                chatMessages.map((msg) => {
                  const isMine = msg.sender_id === currentUser.id;
                  const text =
                    msg.deleted_for_everyone === 1
                      ? 'Message deleted'
                      : msg.body || (msg.media_name ? `Shared ${msg.media_name}` : msg.message_type);
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                    >
                      {!isMine && (
                        <span className="text-[10px] text-[#A89D82] mb-0.5 px-1">
                          {msg.sender_name}
                        </span>
                      )}
                      <div
                        className={`max-w-[85%] px-3 py-2 rounded-2xl text-xs leading-relaxed break-words ${
                          isMine
                            ? 'bg-gradient-to-br from-[#F5CF65] to-[#C99B2E] text-[#141008] font-medium rounded-br-sm'
                            : 'bg-[#1F1B13] border border-[#2E271A] text-[#F5F1E6] rounded-bl-sm'
                        }`}
                      >
                        {text}
                      </div>
                      <span className="text-[10px] text-[#7D745F] mt-0.5 px-1 font-mono-tabular">
                        {new Date(msg.created_at).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  );
                })
              )}
              <div ref={chatEndRef} />
            </div>

            <form
              onSubmit={handleSendInCallMessage}
              className="p-2.5 border-t border-[#292317] flex items-center gap-2 bg-[#0D0B08]"
            >
              <input
                type="text"
                value={chatDraft}
                onChange={(e) => setChatDraft(e.target.value)}
                placeholder="Type a message..."
                className="flex-1 h-10 px-3.5 rounded-full bg-[#1A1711] border border-[#292317] text-xs text-[#F5F1E6] placeholder-[#7D745F] focus:outline-none focus:border-[#D6AF45]"
              />
              <button
                type="submit"
                disabled={!chatDraft.trim() || chatSending}
                className="w-10 h-10 rounded-full bg-gradient-to-br from-[#F5CF65] to-[#D6AF45] text-[#141008] flex items-center justify-center disabled:opacity-40 cursor-pointer shrink-0"
                title="Send message"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      <div className="flex items-center justify-center gap-4 pb-2">
        {isIncoming && callState === 'ringing' ? (
          <>
            <button
              type="button"
              onClick={handleDecline}
              className="h-14 px-7 rounded-full bg-red-600 hover:bg-red-500 text-white font-semibold flex items-center gap-2.5 cursor-pointer"
            >
              <PhoneOff className="w-5 h-5" />
              <span>Decline</span>
            </button>
            <button
              type="button"
              onClick={handleAccept}
              className="h-14 px-7 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-2.5 cursor-pointer shadow-[0_0_24px_rgba(16,185,129,0.5)]"
            >
              <Phone className="w-5 h-5" />
              <span>Accept</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={toggleMute}
              className={`w-13 h-13 rounded-full flex items-center justify-center border transition-colors cursor-pointer ${
                muted ? 'bg-red-950/70 border-red-600 text-red-200' : 'bg-[#1A1711] border-[#292317] hover:border-[#D6AF45]'
              }`}
              title={muted ? 'Unmute' : 'Mute'}
            >
              {muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>

            {call.call_type === 'video' && (
              <>
                <button
                  type="button"
                  onClick={toggleVideo}
                  className={`w-13 h-13 rounded-full flex items-center justify-center border transition-colors cursor-pointer ${
                    videoOff ? 'bg-red-950/70 border-red-600 text-red-200' : 'bg-[#1A1711] border-[#292317] hover:border-[#D6AF45]'
                  }`}
                  title={videoOff ? 'Turn camera on' : 'Turn camera off'}
                >
                  {videoOff ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
                </button>
                <button
                  type="button"
                  onClick={switchCamera}
                  className="w-13 h-13 rounded-full bg-[#1A1711] border border-[#292317] hover:border-[#D6AF45] flex items-center justify-center cursor-pointer"
                  title="Switch Front/Rear Camera"
                >
                  <RefreshCw className="w-5 h-5" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setSpeakerOn(!speakerOn)}
              className={`w-13 h-13 rounded-full flex items-center justify-center border transition-colors cursor-pointer ${
                speakerOn ? 'bg-[#D6AF45]/20 border-[#D6AF45] text-[#F5CF65]' : 'bg-[#1A1711] border-[#292317]'
              }`}
              title="Speaker Mode"
            >
              {speakerOn ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
            </button>

            {call.conversation_id && (
              <button
                type="button"
                onClick={() => setShowCallChat((open) => !open)}
                className={`relative w-13 h-13 rounded-full flex items-center justify-center border transition-colors cursor-pointer ${
                  showCallChat
                    ? 'bg-[#D6AF45]/25 border-[#D6AF45] text-[#F5CF65]'
                    : 'bg-[#1A1711] border-[#292317] hover:border-[#D6AF45]'
                }`}
                title="In-call chat"
              >
                <MessageSquare className="w-5 h-5" />
                {chatUnread > 0 && !showCallChat && (
                  <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-[#F5CF65] text-[#141008] text-[10px] font-bold flex items-center justify-center">
                    {chatUnread > 9 ? '9+' : chatUnread}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={handleEnd}
              className="w-14 h-14 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center cursor-pointer"
              title="End Call"
            >
              <PhoneOff className="w-6 h-6" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function RemoteMediaTile({ stream, speakerOn }: { stream: MediaStream | null; speakerOn: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && stream) {
      ref.current.srcObject = stream;
      ref.current.muted = !speakerOn;
      void ref.current.play().catch(() => {});
    }
  }, [stream, speakerOn]);
  return <video ref={ref} autoPlay playsInline className="w-full h-full object-cover rounded-xl bg-black" />;
}

function RemoteAudioElement({ stream, speakerOn }: { stream: MediaStream | null; speakerOn: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current && stream) {
      ref.current.srcObject = stream;
      ref.current.muted = !speakerOn;
      void ref.current.play().catch(() => {});
    }
  }, [stream, speakerOn]);
  return <audio ref={ref} autoPlay playsInline />;
}
