import type {
  AiProvider,
  FrigateConfigEntry,
  FrigateEvent,
  FrigateEventSummaryDay,
  FrigateRecordingSegment,
  HomeAssistant,
} from './types';

/**
 * Discover configured Frigate integration instance IDs from Home Assistant.
 */
export async function discoverFrigateInstanceId(hass: HomeAssistant): Promise<string | null> {
  try {
    const entries = await hass.callWS<FrigateConfigEntry[]>({
      type: 'config_entries/get',
      domain: 'frigate',
    });
    const loaded = entries.find((e) => e.state === 'loaded') ?? entries[0];
    return loaded?.entry_id ?? null;
  } catch {
    return null;
  }
}

/**
 * Derive the Frigate camera name from a Home Assistant camera entity_id
 * (e.g. `camera.back_door_doorbell` -> `back_door_doorbell`).
 * Users can override this explicitly in the card config if renamed.
 */
export function inferFrigateCameraName(cameraEntity: string): string {
  const objectId = cameraEntity.includes('.') ? cameraEntity.split('.')[1] : cameraEntity;
  return objectId.replace(/_(fluent|sub|main|hd|sd)$/i, '');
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

  const result = await hass.callWS<FrigateEvent[]>(payload);
  return Array.isArray(result) ? result : [];
}

/**
 * Fetch per-day event counts for the calendar view.
 */
export async function fetchFrigateEventsSummary(
  hass: HomeAssistant,
  instanceId: string,
  timezone?: string,
): Promise<FrigateEventSummaryDay[]> {
  const payload: Record<string, unknown> = {
    type: 'frigate/events/summary',
    instance_id: instanceId,
    has_clip: true,
  };
  if (timezone) payload.timezone = timezone;

  const result = await hass.callWS<FrigateEventSummaryDay[]>(payload);
  return Array.isArray(result) ? result : [];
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
    const result = await hass.callWS<FrigateRecordingSegment[]>({
      type: 'frigate/recordings/get',
      instance_id: instanceId,
      camera,
      after: Math.floor(after),
      before: Math.floor(before),
    });
    return Array.isArray(result) ? result : [];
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
 * Toggle retain/star flag on a Frigate event.
 */
export async function retainFrigateEvent(
  hass: HomeAssistant,
  instanceId: string,
  eventId: string,
  retain: boolean,
): Promise<void> {
  await hass.callWS({
    type: 'frigate/event/retain',
    instance_id: instanceId,
    event_id: eventId,
    retain,
  });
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
    `/api/frigate/${encodeURIComponent(instanceId)}/notifications/${encodeURIComponent(eventId)}/clip.mp4`,
  );
}

/**
 * Build an authenticated URL for a continuous recording segment.
 */
export function getRecordingClipUrl(
  hass: HomeAssistant,
  instanceId: string,
  camera: string,
  startTime: number,
  endTime: number,
): string {
  return hass.hassUrl(
    `/api/frigate/${encodeURIComponent(instanceId)}/recording/${encodeURIComponent(camera)}/start/${Math.floor(startTime)}/end/${Math.floor(endTime)}`,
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
): Promise<string | null> {
  // Always prefer Frigate's own GenAI description if already present
  if (event.data?.description) {
    return event.data.description;
  }

  if (provider === 'none' || provider === 'frigate_genai') {
    return null;
  }

  const zonesText = event.zones?.length ? ` in zone(s): ${event.zones.join(', ')}` : '';
  const prompt =
    customPrompt?.trim() ||
    `Summarize this security camera detection concisely in one sentence. Object: ${event.label}${event.sub_label ? ` (${event.sub_label})` : ''}${zonesText}.`;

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
