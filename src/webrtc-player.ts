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
  // Remote must explicitly accept incoming audio (`sendrecv` or `recvonly`)
  if (/\r?\na=(sendonly|inactive)\b/.test(audioSection)) return false;
  return /\r?\na=(sendrecv|recvonly)\b/.test(audioSection);
}

/**
 * Start a WebRTC live stream session either directly against Frigate's `go2rtc`
 * WebSocket API (required for ONVIF two-way audio) or via Home Assistant's
 * native `camera/webrtc/offer` WebSocket API.
 *
 * Note: Microphone capture (`getUserMedia`) requires a secure context (HTTPS or localhost).
 */
export async function startWebRtcStream(
  hass: HomeAssistant,
  entityId: string,
  videoEl: HTMLVideoElement,
  enableTwoWayAudio: boolean,
  onTwoWayAudioSupport?: (supported: boolean) => void,
  go2rtcUrl?: string,
  streamName?: string,
  instanceId?: string | null,
  go2rtcVerifiedTwoWay?: boolean,
): Promise<WebRtcSession> {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  });

  let localAudioTrack: MediaStreamTrack | null = null;
  let supportsTwoWayAudio = false;

  // Receive video from camera
  pc.addTransceiver('video', { direction: 'recvonly' });

  // Keep a direct reference to the audio transceiver so we never confuse it with the video sender
  const audioTransceiver = pc.addTransceiver('audio', {
    direction: enableTwoWayAudio ? 'sendrecv' : 'recvonly',
  });

  const tracks: MediaStreamTrack[] = [];
  pc.ontrack = (event) => {
    const receiver = event.receiver as RTCRtpReceiver & {
      playoutDelayHint?: number;
      jitterBufferTarget?: number;
    };
    if (receiver) {
      if ('playoutDelayHint' in receiver) {
        receiver.playoutDelayHint = 0;
      }
      if ('jitterBufferTarget' in receiver) {
        receiver.jitterBufferTarget = 0;
      }
    }
    if (!tracks.includes(event.track)) {
      tracks.push(event.track);
    }
    videoEl.srcObject = new MediaStream(tracks);
    if (videoEl.paused) {
      void videoEl.play().catch(() => {
        // Autoplay may be blocked until user interaction if unmuted
      });
    }
  };

  let sessionId = '';
  const pendingCandidates: RTCIceCandidateInit[] = [];
  let ws: WebSocket | null = null;
  let unsubCandidates: (() => Promise<void>) | null = null;
  let answered = false;
  let closed = false;
  let fallbackStarted = false;

  const startHaNativeWebRtc = async () => {
    if (fallbackStarted || closed) return;
    fallbackStarted = true;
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
          answered = true;
          // HA's built-in RTSP restream is one-way; do not advertise two-way audio on fallback
          supportsTwoWayAudio = false;
          console.info('[ha-friendly-frigate-viewer] WebRTC connected via HA native fallback (one-way)');
          onTwoWayAudioSupport?.(false);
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
  };

  const wsEntries: Array<{ url: string; route?: string }> = [];
  const cleanGo2rtc = go2rtcUrl?.trim().replace(/\/+$/, '');
  if (cleanGo2rtc && /^https?:/i.test(cleanGo2rtc) && streamName) {
    const resolved = new URL(`${cleanGo2rtc}/api/ws?src=${encodeURIComponent(streamName)}`);
    resolved.protocol = resolved.protocol === 'https:' ? 'wss:' : 'ws:';
    wsEntries.push({ url: resolved.toString() });
  } else if (instanceId && streamName) {
    const baseRoutes = ['webrtc/api/ws', 'go2rtc/ws/api/ws', 'go2rtc/ws/ws'];
    let cachedRoute: string | null = null;
    try {
      cachedRoute = localStorage.getItem(`hffv_webrtc_route_${instanceId}`);
    } catch {
      // Ignore storage errors
    }
    const orderedRoutes =
      cachedRoute && baseRoutes.includes(cachedRoute)
        ? [cachedRoute, ...baseRoutes.filter((r) => r !== cachedRoute)]
        : baseRoutes;

    const signedEntries = await Promise.all(
      orderedRoutes.map(async (proxyRoute) => {
        try {
          const basePath = `/api/frigate/${encodeURIComponent(instanceId)}/${proxyRoute}?src=${encodeURIComponent(streamName)}`;
          const signed = await hass.callWS<{ path: string }>({
            type: 'auth/sign_path',
            path: basePath,
          });
          const resolved = new URL(
            hass.hassUrl(signed.path),
            window.location.origin,
          );
          resolved.protocol = resolved.protocol === 'https:' ? 'wss:' : 'ws:';
          return { url: resolved.toString(), route: proxyRoute };
        } catch {
          return null;
        }
      }),
    );
    for (const entry of signedEntries) {
      if (entry) wsEntries.push(entry);
    }
  }

  const connectWsAt = (index: number) => {
    if (closed) return;
    if (index >= wsEntries.length) {
      void startHaNativeWebRtc();
      return;
    }

    const { url: wsUrl, route } = wsEntries[index];
    ws = new WebSocket(wsUrl);

    pc.onicecandidate = (event) => {
      if (!event.candidate || ws?.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: 'webrtc/candidate',
          value: event.candidate.toJSON().candidate,
        }),
      );
    };

    ws.onopen = async () => {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      ws?.send(JSON.stringify({ type: 'webrtc/offer', value: offer.sdp }));
    };

    let remoteDescSet = false;
    const queuedRemoteCandidates: string[] = [];

    ws.onmessage = async (event) => {
      const msg = JSON.parse(String(event.data)) as { type: string; value?: string };
      if (msg.type === 'webrtc/answer' && msg.value) {
        answered = true;
        if (instanceId && route) {
          try {
            localStorage.setItem(`hffv_webrtc_route_${instanceId}`, route);
          } catch {
            // Ignore storage errors
          }
        }
        const sdpOk = sdpAnswerAcceptsAudio(msg.value);
        supportsTwoWayAudio =
          enableTwoWayAudio &&
          sdpOk &&
          (go2rtcVerifiedTwoWay !== undefined ? go2rtcVerifiedTwoWay : true);
        console.info(
          '[ha-friendly-frigate-viewer] WebRTC connected via go2rtc proxy; stream=',
          streamName,
          'twoWayAudio=',
          supportsTwoWayAudio,
        );
        onTwoWayAudioSupport?.(supportsTwoWayAudio);
        await pc.setRemoteDescription({ type: 'answer', sdp: msg.value });
        remoteDescSet = true;
        for (const cand of queuedRemoteCandidates.splice(0)) {
          try {
            await pc.addIceCandidate({ candidate: cand, sdpMid: '0' });
          } catch {
            // Ignore malformed ICE candidate
          }
        }
      } else if (msg.type === 'webrtc/candidate' && msg.value) {
        if (!remoteDescSet) {
          queuedRemoteCandidates.push(msg.value);
          return;
        }
        try {
          await pc.addIceCandidate({ candidate: msg.value, sdpMid: '0' });
        } catch {
          // Ignore malformed/end-of-candidates ICE messages
        }
      }
    };

    let advanced = false;
    const tryNext = () => {
      if (answered || closed || advanced) return;
      advanced = true;
      if (ws) {
        ws.close();
        ws = null;
      }
      connectWsAt(index + 1);
    };
    ws.onerror = tryNext;
    ws.onclose = tryNext;
  };

  if (wsEntries.length > 0) {
    connectWsAt(0);
  } else {
    await startHaNativeWebRtc();
  }

  const setTalkEnabled = async (enabled: boolean): Promise<boolean> => {
    if (!enableTwoWayAudio) return false;
    const audioSender = audioTransceiver.sender;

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
        if (localAudioTrack) {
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
        localAudioTrack.stop();
        localAudioTrack = null;
        await audioSender.replaceTrack(null);
      }
      return false;
    }
  };

  const close = async () => {
    closed = true;
    if (localAudioTrack) {
      localAudioTrack.stop();
      localAudioTrack = null;
    }
    if (ws) {
      ws.close();
      ws = null;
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
