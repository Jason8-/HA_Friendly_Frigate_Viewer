import type { HomeAssistant } from './types';

export interface WebRtcSession {
  readonly pc: RTCPeerConnection;
  readonly sessionId: string;
  readonly localAudioTrack: MediaStreamTrack | null;
  readonly supportsTwoWayAudio: boolean;
  setTalkEnabled: (enabled: boolean) => Promise<boolean>;
  close: () => Promise<void>;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.home-assistant.io:3478' }];
const BASE_PROXY_ROUTES = ['webrtc/api/ws', 'go2rtc/ws/api/ws', 'go2rtc/ws/ws'] as const;
const WS_ROUTE_TIMEOUT_MS = 2500;

/**
 * Inspect the remote SDP answer to see if the camera/go2rtc accepted
 * incoming audio (`sendrecv` or `recvonly` in the audio media section).
 */
export function sdpAnswerAcceptsAudio(sdp: string): boolean {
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
 * Fetch WebRTC client ICE servers (including HA Cloud TURN or user-configured servers)
 * via Home Assistant's `camera/webrtc/get_client_config`, falling back safely.
 */
async function fetchHaIceServers(
  hass: HomeAssistant,
  entityId: string,
  customIceServers?: RTCIceServer[],
): Promise<RTCIceServer[]> {
  if (customIceServers && customIceServers.length > 0) {
    return customIceServers;
  }
  try {
    const res = await hass.callWS<{
      configuration?: { iceServers?: RTCIceServer[] };
      iceServers?: RTCIceServer[];
    }>({
      type: 'camera/webrtc/get_client_config',
      entity_id: entityId,
    });
    if (Array.isArray(res?.configuration?.iceServers)) {
      return res.configuration.iceServers;
    }
    if (Array.isArray(res?.iceServers)) {
      return res.iceServers;
    }
  } catch {
    // Older Home Assistant cores may not support camera/webrtc/get_client_config
  }
  return DEFAULT_ICE_SERVERS;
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
  customIceServers?: RTCIceServer[],
): Promise<WebRtcSession> {
  const iceServers = await fetchHaIceServers(hass, entityId, customIceServers);

  // Reuse a single MediaStream so adding audio + video tracks doesn't reset video playback
  const remoteStream = new MediaStream();
  videoEl.srcObject = remoteStream;

  let localAudioTrack: MediaStreamTrack | null = null;
  let supportsTwoWayAudio = false;
  let activePc!: RTCPeerConnection;
  let audioTransceiver!: RTCRtpTransceiver;
  let localDescSetOnCurrentPc = false;

  const createPeerConnection = (): RTCPeerConnection => {
    if (activePc) {
      activePc.ontrack = null;
      activePc.onicecandidate = null;
      activePc.close();
    }
    const nextPc = new RTCPeerConnection({ iceServers });
    localDescSetOnCurrentPc = false;

    nextPc.addTransceiver('video', { direction: 'recvonly' });
    audioTransceiver = nextPc.addTransceiver('audio', {
      direction: enableTwoWayAudio ? 'sendrecv' : 'recvonly',
    });

    nextPc.ontrack = (event) => {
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
      if (!remoteStream.getTrackById(event.track.id)) {
        remoteStream.addTrack(event.track);
      }
      if (videoEl.paused) {
        void videoEl.play().catch(() => {
          // Autoplay may be blocked until user interaction if unmuted
        });
      }
    };

    activePc = nextPc;
    return nextPc;
  };

  createPeerConnection();

  let sessionId = '';
  const pendingCandidates: RTCIceCandidateInit[] = [];
  let ws: WebSocket | null = null;
  let unsubCandidates: (() => Promise<void>) | null = null;
  let answered = false;
  let closed = false;
  let fallbackStarted = false;
  let activeRouteTimer: number | null = null;

  const clearActiveRouteTimer = () => {
    if (activeRouteTimer !== null) {
      window.clearTimeout(activeRouteTimer);
      activeRouteTimer = null;
    }
  };

  const startHaNativeWebRtc = async () => {
    if (fallbackStarted || closed) return;
    fallbackStarted = true;

    const pc = localDescSetOnCurrentPc ? createPeerConnection() : activePc;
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
    localDescSetOnCurrentPc = true;

    unsubCandidates = await hass.connection.subscribeMessage<{
      type: string;
      session_id?: string;
      answer?: string;
      candidate?: RTCIceCandidateInit;
    }>(
      async (msg) => {
        if (closed || activePc !== pc) return;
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
          console.info(
            '[ha-friendly-frigate-viewer] WebRTC connected via HA native fallback (one-way)',
          );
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

  type RouteTarget = { directUrl?: string; proxyRoute?: string };
  const routeTargets: RouteTarget[] = [];
  const cleanGo2rtc = go2rtcUrl?.trim().replace(/\/+$/, '');
  if (cleanGo2rtc && /^https?:/i.test(cleanGo2rtc) && streamName) {
    const resolved = new URL(`${cleanGo2rtc}/api/ws?src=${encodeURIComponent(streamName)}`);
    resolved.protocol = resolved.protocol === 'https:' ? 'wss:' : 'ws:';
    routeTargets.push({ directUrl: resolved.toString() });
  } else if (instanceId && streamName) {
    let cachedRoute: string | null = null;
    try {
      cachedRoute = localStorage.getItem(`hffv_webrtc_route_${instanceId}`);
    } catch {
      // Ignore storage errors
    }
    const orderedRoutes =
      cachedRoute && (BASE_PROXY_ROUTES as readonly string[]).includes(cachedRoute)
        ? [cachedRoute, ...BASE_PROXY_ROUTES.filter((r) => r !== cachedRoute)]
        : [...BASE_PROXY_ROUTES];
    for (const proxyRoute of orderedRoutes) {
      routeTargets.push({ proxyRoute });
    }
  }

  const addRemoteIceCandidate = async (pc: RTCPeerConnection, candidate: string) => {
    try {
      await pc.addIceCandidate({ candidate, sdpMLineIndex: 0 });
    } catch {
      try {
        await pc.addIceCandidate({ candidate, sdpMid: '0' });
      } catch {
        // Ignore malformed/end-of-candidates ICE messages
      }
    }
  };

  const resolveRouteUrl = async (target: RouteTarget): Promise<string | null> => {
    if (target.directUrl) return target.directUrl;
    if (!target.proxyRoute || !instanceId || !streamName) return null;
    try {
      const basePath = `/api/frigate/${encodeURIComponent(instanceId)}/${target.proxyRoute}?src=${encodeURIComponent(streamName)}`;
      const signed = await hass.callWS<{ path: string }>({
        type: 'auth/sign_path',
        path: basePath,
      });
      const resolved = new URL(hass.hassUrl(signed.path), window.location.origin);
      resolved.protocol = resolved.protocol === 'https:' ? 'wss:' : 'ws:';
      return resolved.toString();
    } catch {
      return null;
    }
  };

  const connectWsAt = async (index: number): Promise<void> => {
    if (closed) return;
    if (index >= routeTargets.length) {
      await startHaNativeWebRtc();
      return;
    }

    const target = routeTargets[index];
    const wsUrl = await resolveRouteUrl(target);
    if (closed) return;
    if (!wsUrl) {
      await connectWsAt(index + 1);
      return;
    }

    const pc = localDescSetOnCurrentPc ? createPeerConnection() : activePc;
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
      if (closed || activePc !== pc) return;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      localDescSetOnCurrentPc = true;
      ws?.send(JSON.stringify({ type: 'webrtc/offer', value: offer.sdp }));
    };

    let remoteDescSet = false;
    const queuedRemoteCandidates: string[] = [];

    let advanced = false;
    const tryNext = () => {
      if (answered || closed || advanced) return;
      advanced = true;
      clearActiveRouteTimer();
      if (ws) {
        ws.close();
        ws = null;
      }
      void connectWsAt(index + 1);
    };

    clearActiveRouteTimer();
    activeRouteTimer = window.setTimeout(() => tryNext(), WS_ROUTE_TIMEOUT_MS);

    ws.onmessage = async (event) => {
      if (closed || activePc !== pc) return;
      let msg: { type: string; value?: string };
      try {
        msg = JSON.parse(String(event.data)) as { type: string; value?: string };
      } catch {
        return;
      }
      if (msg.type === 'webrtc/answer' && msg.value) {
        answered = true;
        clearActiveRouteTimer();
        if (instanceId && target.proxyRoute) {
          try {
            localStorage.setItem(`hffv_webrtc_route_${instanceId}`, target.proxyRoute);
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
          await addRemoteIceCandidate(pc, cand);
        }
      } else if (msg.type === 'webrtc/candidate' && msg.value) {
        if (!remoteDescSet) {
          queuedRemoteCandidates.push(msg.value);
          return;
        }
        await addRemoteIceCandidate(pc, msg.value);
      }
    };

    ws.onerror = tryNext;
    ws.onclose = tryNext;
  };

  if (routeTargets.length > 0) {
    void connectWsAt(0);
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
    clearActiveRouteTimer();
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
    activePc.ontrack = null;
    activePc.onicecandidate = null;
    activePc.close();
  };

  return {
    get pc() {
      return activePc;
    },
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
