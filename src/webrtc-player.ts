import type { HomeAssistant } from './types';

export interface WebRtcSession {
  pc: RTCPeerConnection;
  sessionId: string;
  localAudioTrack: MediaStreamTrack | null;
  supportsTwoWayAudio: boolean;
  setTalkEnabled: (enabled: boolean) => Promise<boolean>;
  close: () => Promise<void>;
}

/**
 * Inspect the remote SDP answer to see if the camera/go2rtc accepted
 * incoming audio (`sendrecv` or `recvonly` in the audio media section).
 */
function sdpAnswerAcceptsAudio(sdp: string): boolean {
  const sections = sdp.split(/\r?\nm=/);
  const audioSection = sections.find((s) => s.startsWith('audio '));
  if (!audioSection) return false;
  // Rejected port 0 means no audio
  if (/^audio\s+0\b/.test(audioSection)) return false;
  // If remote explicitly marked sendonly or inactive, it will NOT receive our mic
  if (/\r?\na=(sendonly|inactive)\b/.test(audioSection)) return false;
  return /\r?\na=(sendrecv|recvonly)\b/.test(audioSection) || !/\r?\na=sendonly\b/.test(audioSection);
}

/**
 * Start a WebRTC live stream session via Home Assistant's native `camera/webrtc/offer`
 * WebSocket API (HA 2024.11+), with optional bidirectional audio for two-way talk.
 *
 * Note: Microphone capture (`getUserMedia`) requires a secure context (HTTPS or localhost).
 */
export async function startWebRtcStream(
  hass: HomeAssistant,
  entityId: string,
  videoEl: HTMLVideoElement,
  enableTwoWayAudio: boolean,
  onTwoWayAudioSupport?: (supported: boolean) => void,
): Promise<WebRtcSession> {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  });

  let localAudioTrack: MediaStreamTrack | null = null;
  let supportsTwoWayAudio = false;

  // Receive video + audio from camera
  pc.addTransceiver('video', { direction: 'recvonly' });

  if (enableTwoWayAudio) {
    // Request sendrecv audio transceiver so we can unmute mic on demand without renegotiation
    const audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    // Start with mic muted until user taps "Talk"
    if (audioTransceiver.sender.track) {
      audioTransceiver.sender.track.enabled = false;
    }
  } else {
    pc.addTransceiver('audio', { direction: 'recvonly' });
  }

  const remoteStream = new MediaStream();
  pc.ontrack = (event) => {
    remoteStream.addTrack(event.track);
    if (videoEl.srcObject !== remoteStream) {
      videoEl.srcObject = remoteStream;
    }
    void videoEl.play().catch(() => {
      // Autoplay may be blocked until user interaction if unmuted
    });
  };

  let sessionId = '';
  const pendingCandidates: RTCIceCandidateInit[] = [];

  pc.onicecandidate = (event) => {
    if (!event.candidate) return;
    if (sessionId) {
      void hass.callWS({
        type: 'camera/webrtc/candidate',
        entity_id: entityId,
        session_id: sessionId,
        candidate: event.candidate.toJSON(),
      });
    } else {
      pendingCandidates.push(event.candidate.toJSON());
    }
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  let unsubCandidates: (() => Promise<void>) | null = null;

  unsubCandidates = await hass.connection.subscribeMessage<{
    type: string;
    session_id?: string;
    answer?: string;
    candidate?: RTCIceCandidateInit;
  }>(
    async (msg) => {
      if (msg.type === 'session' && msg.session_id) {
        sessionId = msg.session_id;
        for (const c of pendingCandidates.splice(0)) {
          await hass.callWS({
            type: 'camera/webrtc/candidate',
            entity_id: entityId,
            session_id: sessionId,
            candidate: c,
          });
        }
      } else if (msg.type === 'answer' && msg.answer) {
        supportsTwoWayAudio = enableTwoWayAudio && sdpAnswerAcceptsAudio(msg.answer);
        onTwoWayAudioSupport?.(supportsTwoWayAudio);
        await pc.setRemoteDescription({ type: 'answer', sdp: msg.answer });
      } else if (msg.type === 'candidate' && msg.candidate) {
        await pc.addIceCandidate(msg.candidate);
      }
    },
    {
      type: 'camera/webrtc/offer',
      entity_id: entityId,
      offer: offer.sdp,
    },
  );

  const setTalkEnabled = async (enabled: boolean): Promise<boolean> => {
    if (!enableTwoWayAudio) return false;
    const audioSender = pc.getSenders().find((s) => s.track?.kind === 'audio' || !s.track);

    if (enabled) {
      if (!navigator.mediaDevices?.getUserMedia) {
        console.warn('[ha-friendly-frigate-viewer] Microphone requires HTTPS / secure context.');
        return false;
      }
      if (!localAudioTrack) {
        const micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        localAudioTrack = micStream.getAudioTracks()[0] ?? null;
        if (localAudioTrack && audioSender) {
          await audioSender.replaceTrack(localAudioTrack);
        }
      }
      if (localAudioTrack) {
        localAudioTrack.enabled = true;
        return true;
      }
      return false;
    } else {
      if (localAudioTrack) {
        localAudioTrack.enabled = false;
      }
      return false;
    }
  };

  const close = async () => {
    if (localAudioTrack) {
      localAudioTrack.stop();
      localAudioTrack = null;
    }
    if (unsubCandidates) {
      try {
        await unsubCandidates();
      } catch {
        // ignore unsubscribe errors on teardown
      }
      unsubCandidates = null;
    }
    pc.close();
  };

  return {
    pc,
    get sessionId() {
      return sessionId;
    },
    get localAudioTrack() {
      return localAudioTrack;
    },
    get supportsTwoWayAudio() {
      return supportsTwoWayAudio;
    },
    setTalkEnabled,
    close,
  };
}
