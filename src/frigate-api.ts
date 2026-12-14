import type {
  AiProvider,
  FrigateConfigEntry,
  FrigateEvent,
  FrigateEventSummaryDay,
  FrigateRecordingSegment,
  HomeAssistant,
} from './types';

/**
 * Discover the Frigate instance_id (`client_id`) for a camera entity.
 * Frigate camera entities expose `attributes.client_id` (typically `"frigate"`).
 */
export async function discoverFrigateInstanceId(
  hass: HomeAssistant,
  cameraEntity?: string,
): Promise<string | null> {
  if (cameraEntity) {
    const clientId = hass.states[cameraEntity]?.attributes?.client_id;
    if (typeof clientId === 'string' && clientId.length > 0) {
      return clientId;
    }
  }

  // Fallback: scan any Frigate camera entity for client_id
  for (const entity of Object.values(hass.states)) {
    if (entity.entity_id.startsWith('camera.') && typeof entity.attributes?.client_id === 'string') {
      return entity.attributes.client_id;
    }
  }

  try {
    const entries = await hass.callWS<FrigateConfigEntry[]>({
      type: 'config_entries/get',
      domain: 'frigate',
    });
    if (entries.length > 0) {
      return 'frigate';
    }
  } catch {
    // Non-admin users may not have access to config_entries/get
  }

  return null;
}

/**
 * Resolve the exact Frigate camera name from HA state attributes (`camera_name`),
 * falling back to inferring from the entity_id if not present.
 */
export function inferFrigateCameraName(cameraEntity: string, hass?: HomeAssistant): string {
  const attrName = hass?.states[cameraEntity]?.attributes?.camera_name;
  if (typeof attrName === 'string' && attrName.length > 0) {
    return attrName;
  }
  const objectId = cameraEntity.includes('.') ? cameraEntity.split('.')[1] : cameraEntity;
  return objectId.replace(/_(fluent|sub|main|hd|sd|ext|low|high|live)$/i, '');
}

export const GO2RTC_STREAMS_ENDPOINTS = ['go2rtc/api/streams', 'go2rtc/streams'] as const;

export function orderGo2RtcEndpoints(cached?: string | null): string[] {
  if (cached && (GO2RTC_STREAMS_ENDPOINTS as readonly string[]).includes(cached)) {
    return [cached, ...GO2RTC_STREAMS_ENDPOINTS.filter((ep) => ep !== cached)];
  }
  return [...GO2RTC_STREAMS_ENDPOINTS];
}

export interface Go2RtcStreamInfo {
  streamName: string;
  supportsTwoWayAudio: boolean;
}

interface Go2RtcProducer {
  url?: string;
  medias?: string[];
}

export function producerHasTwoWayAudio(p: Go2RtcProducer): boolean {
  if (typeof p.url === 'string' && p.url.toLowerCase().startsWith('onvif://')) {
    return true;
  }
  if (Array.isArray(p.medias) && p.medias.length > 0) {
    // In go2rtc /api/streams, producer medias use:
    // - `recvonly` for one-way audio FROM camera TO go2rtc (microphone only)
    // - `sendonly` / `sendrecv` for backchannel audio FROM go2rtc TO camera (speaker)
    return p.medias.some((m) => /\baudio\b.*\b(sendonly|sendrecv)\b/i.test(m));
  }
  return false;
}

/**
 * Query Frigate's go2rtc `/streams` proxy to check whether the camera's stream
 * (or a `*_live` / sub-stream variant) actually has a two-way audio backchannel producer.
 */
export async function inspectGo2RtcTwoWayAudio(
  hass: HomeAssistant,
  instanceId: string,
  cameraName: string,
): Promise<Go2RtcStreamInfo> {
  try {
    const accessToken = hass?.auth?.data?.access_token;
    const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined;
    const epCacheKey = `hffv_go2rtc_ep_${instanceId}`;
    let cachedEndpoint: string | null = null;
    try {
      if (typeof localStorage !== 'undefined') {
        cachedEndpoint = localStorage.getItem(epCacheKey);
      }
    } catch {
      // Ignore storage errors
    }

    let streams: Record<string, { producers?: Go2RtcProducer[] }> | null = null;
    for (const suffix of orderGo2RtcEndpoints(cachedEndpoint)) {
      try {
        const url = hass.hassUrl(
          `/api/frigate/${encodeURIComponent(instanceId)}/${suffix}`,
        );
        const resp = await fetch(url, { headers });
        if (!resp.ok) continue;
        streams = (await resp.json()) as Record<
          string,
          { producers?: Go2RtcProducer[] }
        >;
        try {
          if (typeof localStorage !== 'undefined' && cachedEndpoint !== suffix) {
            localStorage.setItem(epCacheKey, suffix);
          }
        } catch {
          // Ignore storage errors
        }
        break;
      } catch {
        // Try next candidate endpoint
      }
    }

    if (!streams) {
      console.warn('[ha-friendly-frigate-viewer] Unable to fetch go2rtc streams list');
      return { streamName: cameraName, supportsTwoWayAudio: false };
    }

    const primary = streams[cameraName];
    if (primary?.producers?.some(producerHasTwoWayAudio)) {
      console.info('[ha-friendly-frigate-viewer] Two-way audio detected on primary stream:', cameraName);
      return { streamName: cameraName, supportsTwoWayAudio: true };
    }

    // Check `<camera>_live` or other `<camera>_*` variants if primary lacks backchannel
    const liveCandidate = Object.keys(streams).find(
      (name) =>
        name.toLowerCase().startsWith(`${cameraName.toLowerCase()}_`) &&
        streams![name]?.producers?.some(producerHasTwoWayAudio),
    );
    if (liveCandidate) {
      console.info('[ha-friendly-frigate-viewer] Switching to two-way audio stream:', liveCandidate);
      return { streamName: liveCandidate, supportsTwoWayAudio: true };
    }

    console.info('[ha-friendly-frigate-viewer] No two-way audio producer found for:', cameraName);
    return { streamName: cameraName, supportsTwoWayAudio: false };
  } catch {
    return { streamName: cameraName, supportsTwoWayAudio: false };
  }
}

export interface FetchEventsOptions {
  instanceId: string;
  camera: string;
  after?: number;
  before?: number;
  labels?: string[];
  limit?: number;
}

/**
 * Frigate WebSocket commands (`frigate/events/get`, `frigate/events/summary`,
 * `frigate/recordings/get`) return JSON-encoded strings on some versions of
 * `frigate-hass-integration`. Normalize both arrays and JSON strings.
 */
export function parseWsArray<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (typeof result === 'string') {
    try {
      const parsed = JSON.parse(result);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Fetch Frigate detection events via Home Assistant's authenticated WebSocket proxy.
 */
export async function fetchFrigateEvents(
  hass: HomeAssistant,
  options: FetchEventsOptions,
): Promise<FrigateEvent[]> {
  const payload: Record<string, unknown> = {
    type: 'frigate/events/get',
    instance_id: options.instanceId,
    cameras: [options.camera],
    has_clip: true,
    limit: options.limit ?? 50,
  };

  if (options.after !== undefined) payload.after = Math.floor(options.after);
  if (options.before !== undefined) payload.before = Math.floor(options.before);
  if (options.labels && options.labels.length > 0) payload.labels = options.labels;

  const result = await hass.callWS<unknown>(payload);
  return parseWsArray<FrigateEvent>(result);
}

/**
 * Fetch a single Frigate event by ID via Home Assistant's authenticated Frigate proxy.
 */
export async function fetchFrigateEventById(
  hass: HomeAssistant,
  instanceId: string,
  eventId: string,
): Promise<FrigateEvent | null> {
  try {
    const accessToken = hass?.auth?.data?.access_token;
    const url = hass.hassUrl(
      `/api/frigate/${encodeURIComponent(instanceId)}/events/${encodeURIComponent(eventId)}`,
    );
    const resp = await fetch(url, {
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as FrigateEvent | null;
    return data && typeof data.id === 'string' ? data : null;
  } catch {
    return null;
  }
}

const SUMMARY_CACHE_TTL_MS = 60_000;
const summaryCache = new Map<
  string,
  { expiresAt: number; promise: Promise<FrigateEventSummaryDay[]> }
>();

/**
 * Fetch per-day event counts for the calendar view (coalesced and cached for 60s).
 */
export async function fetchFrigateEventsSummary(
  hass: HomeAssistant,
  instanceId: string,
  timezone?: string,
  forceRefresh = false,
): Promise<FrigateEventSummaryDay[]> {
  const key = `${instanceId}|${timezone ?? ''}`;
  const now = Date.now();
  if (!forceRefresh) {
    const cached = summaryCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.promise;
    }
  }

  const payload: Record<string, unknown> = {
    type: 'frigate/events/summary',
    instance_id: instanceId,
    has_clip: true,
  };
  if (timezone) payload.timezone = timezone;

  const promise = hass
    .callWS<unknown>(payload)
    .then((result) => parseWsArray<FrigateEventSummaryDay>(result))
    .catch((err) => {
      const current = summaryCache.get(key);
      if (current?.promise === promise) {
        summaryCache.delete(key);
      }
      throw err;
    });

  summaryCache.set(key, { expiresAt: now + SUMMARY_CACHE_TTL_MS, promise });
  return promise;
}

/**
 * Fetch 24/7 recording segments (if enabled on the Frigate camera).
 */
export async function fetchFrigateRecordings(
  hass: HomeAssistant,
  instanceId: string,
  camera: string,
  after: number,
  before: number,
): Promise<FrigateRecordingSegment[]> {
  try {
    const result = await hass.callWS<unknown>({
      type: 'frigate/recordings/get',
      instance_id: instanceId,
      camera,
      after: Math.floor(after),
      before: Math.floor(before),
    });
    return parseWsArray<FrigateRecordingSegment>(result);
  } catch {
    return [];
  }
}

/**
 * Subscribe to real-time Frigate events over Home Assistant WebSocket.
 */
export async function subscribeFrigateEvents(
  hass: HomeAssistant,
  instanceId: string,
  onEvent: (msg: unknown) => void,
): Promise<() => Promise<void>> {
  return hass.connection.subscribeMessage(onEvent, {
    type: 'frigate/events/subscribe',
    instance_id: instanceId,
  });
}

/**
 * Toggle retain/favorite flag on a Frigate event so it is excluded from regular cleanup.
 * Prefers the `frigate.favorite_event` HA service and falls back to the `frigate/event/retain` WS command.
 */
export async function retainFrigateEvent(
  hass: HomeAssistant,
  instanceId: string,
  eventId: string,
  retain: boolean,
  cameraEntity?: string,
): Promise<void> {
  if (cameraEntity) {
    try {
      await hass.callService(
        'frigate',
        'favorite_event',
        { event_id: eventId, favorite: retain },
        { entity_id: cameraEntity },
      );
      return;
    } catch {
      // Fall back to WS command if favorite_event service is unavailable
    }
  }
  await hass.callWS({
    type: 'frigate/event/retain',
    instance_id: instanceId,
    event_id: eventId,
    retain,
  });
}

/**
 * Format an epoch timestamp (seconds) as local `YYYY-MM-DD HH:MM:SS` for Frigate HA services.
 */
export function formatFrigateServiceDateTime(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

/**
 * Export a recorded clip range to Frigate's Exports via `frigate.export_recording`.
 */
export async function exportFrigateRecording(
  hass: HomeAssistant,
  cameraEntity: string,
  startTimeSec: number,
  endTimeSec: number,
  name?: string,
): Promise<void> {
  await hass.callService(
    'frigate',
    'export_recording',
    {
      playback_factor: 'realtime',
      start_time: formatFrigateServiceDateTime(startTimeSec),
      end_time: formatFrigateServiceDateTime(endTimeSec),
      ...(name ? { name } : {}),
    },
    { entity_id: cameraEntity },
  );
}

/**
 * Build authenticated Home Assistant proxy URLs for Frigate snapshots and clips.
 */
export function getEventThumbnailUrl(
  hass: HomeAssistant,
  instanceId: string,
  eventId: string,
): string {
  return hass.hassUrl(
    `/api/frigate/${encodeURIComponent(instanceId)}/notifications/${encodeURIComponent(eventId)}/thumbnail.jpg`,
  );
}

export function getEventClipUrl(
  hass: HomeAssistant,
  instanceId: string,
  eventId: string,
): string {
  return hass.hassUrl(
    `/api/frigate/${encodeURIComponent(instanceId)}/vod/event/${encodeURIComponent(eventId)}/master.m3u8`,
  );
}

/**
 * Request a short-lived signed URL from Home Assistant (`auth/sign_path`)
 * so native `<video>` / `<a>` downloads stream without buffering blobs in JS memory.
 */
export async function signPath(hass: HomeAssistant, path: string): Promise<string | null> {
  try {
    const signed = await hass.callWS<{ path: string }>({
      type: 'auth/sign_path',
      path,
    });
    return signed?.path ? hass.hassUrl(signed.path) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the official playable clip URL via Home Assistant's `media_source/resolve_media`
 * (which returns a signed URL for the exact stream format supported by frigate-hass-integration),
 * falling back to Frigate's VOD HLS master playlist.
 */
export async function resolveEventClipUrl(
  hass: HomeAssistant,
  instanceId: string,
  cameraName: string,
  eventId: string,
): Promise<{ url: string; mimeType: string }> {
  try {
    const res = await hass.callWS<{ url?: string; mime_type?: string }>({
      type: 'media_source/resolve_media',
      media_content_id: `media-source://frigate/${instanceId}/event/${cameraName}/${eventId}`,
    });
    if (res?.url) {
      return {
        url: hass.hassUrl(res.url),
        mimeType: res.mime_type ?? '',
      };
    }
  } catch {
    // Fall back to direct Frigate VOD HLS URL
  }
  return {
    url: getEventClipUrl(hass, instanceId, eventId),
    mimeType: 'application/x-mpegURL',
  };
}

/**
 * Build an authenticated HLS VOD URL for a continuous recording segment.
 */
export function getRecordingClipUrl(
  hass: HomeAssistant,
  instanceId: string,
  camera: string,
  startTime: number,
  endTime: number,
): string {
  return hass.hassUrl(
    `/api/frigate/${encodeURIComponent(instanceId)}/vod/${encodeURIComponent(camera)}/start/${Math.floor(startTime)}/end/${Math.floor(endTime)}/master.m3u8`,
  );
}

/**
 * Generate or retrieve an AI description for a Frigate event using built-in
 * Frigate GenAI or native Home Assistant AI integrations (AI Task / Conversation).
 */
export async function describeEventWithAi(
  hass: HomeAssistant,
  event: FrigateEvent,
  provider: AiProvider,
  aiEntity?: string,
  customPrompt?: string,
  force = false,
): Promise<string | null> {
  // Prefer Frigate's own GenAI description if already present (unless force-regenerating via HA AI)
  if (!force && event.data?.description) {
    return event.data.description;
  }

  if (provider === 'none') {
    return null;
  }

  if (provider === 'frigate_genai') {
    // Frigate GenAI runs server-side in Frigate; return any description already attached to the event
    return event.data?.description ?? null;
  }

  const zonesText = event.zones?.length ? ` in zone(s): ${event.zones.join(', ')}` : '';
  const plate =
    (event.data?.recognized_license_plate ?? event.recognized_license_plate)?.trim() || '';
  const plateText = plate ? `, license plate: ${plate}` : '';
  const prompt =
    customPrompt?.trim() ||
    `Summarize this security camera detection concisely in one sentence. Object: ${event.label}${event.sub_label ? ` (${event.sub_label})` : ''}${plateText}${zonesText}.`;

  try {
    if (provider === 'ha_ai_task') {
      const response = (await hass.callService('ai_task', 'generate_data', {
        task_name: 'Frigate Event Description',
        instructions: prompt,
        ...(aiEntity ? { entity_id: aiEntity } : {}),
      })) as { response?: { data?: string } } | undefined;
      return response?.response?.data ?? null;
    }

    if (provider === 'ha_conversation') {
      const response = (await hass.callService('conversation', 'process', {
        text: prompt,
        ...(aiEntity ? { agent_id: aiEntity } : {}),
      })) as { response?: { speech?: { plain?: { speech?: string } } } } | undefined;
      return response?.response?.speech?.plain?.speech ?? null;
    }
  } catch (err) {
    console.warn('[ha-friendly-frigate-viewer] AI description failed:', err);
  }

  return null;
}
