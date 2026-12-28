export interface HomeAssistant {
  states: Record<string, HassEntity>;
  services: Record<string, Record<string, unknown>>;
  config: {
    time_zone: string;
    language: string;
    unit_system?: {
      length?: string;
    };
  };
  user?: {
    id: string;
    name: string;
    is_admin: boolean;
  };
  auth?: {
    data?: {
      access_token?: string;
    };
  };
  callWS<T = unknown>(msg: Record<string, unknown>): Promise<T>;
  callService(
    domain: string,
    service: string,
    serviceData?: Record<string, unknown>,
    target?: Record<string, unknown>,
  ): Promise<unknown>;
  connection: {
    subscribeMessage<T = unknown>(
      callback: (msg: T) => void,
      subscribeMessage: Record<string, unknown>,
    ): Promise<() => Promise<void>>;
  };
  hassUrl(path?: string): string;
}

export interface HassEntity {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
}

export type AiProvider = 'none' | 'frigate_genai' | 'ha_ai_task' | 'ha_conversation';

export type TalkMode = 'toggle' | 'hold';

export type LivePlayerMode = 'webrtc' | 'ha_stream';

export type TimelineViewMode = 'list' | 'timeline';

export interface FrigateDoorbellCardConfig {
  type: string;
  camera_entity: string;
  frigate_camera_name?: string;
  frigate_instance_id?: string;
  doorbell_entity?: string;
  title?: string;
  aspect_ratio?: string;
  fill_height?: boolean;
  live_player?: LivePlayerMode;
  go2rtc_url?: string;
  two_way_audio?: boolean;
  talk_mode?: TalkMode;
  default_muted?: boolean;
  default_view?: TimelineViewMode;
  hide_label_with_sub_label?: boolean;
  ai_provider?: AiProvider;
  ai_entity?: string;
  ai_prompt?: string;
  ai_prepopulate_limit?: number;
  labels_filter?: string[];
  max_events?: number;
  clip_idle_return_seconds?: number;
  clip_pre_seconds?: number;
  clip_post_seconds?: number;
  ice_servers?: RTCIceServer[];
}

export interface FrigateEvent {
  id: string;
  camera: string;
  label: string;
  sub_label?: string | null;
  top_score?: number | null;
  start_time: number;
  end_time: number | null;
  has_clip: boolean;
  has_snapshot: boolean;
  zones: string[];
  retain_indefinitely?: boolean;
  recognized_license_plate?: string | null;
  data?: {
    description?: string;
    score?: number;
    top_score?: number;
    type?: string;
    attributes?: string[];
    average_estimated_speed?: number;
    recognized_license_plate?: string | null;
  };
  /** Client-side cached AI description when generated via HA AI Task / Conversation */
  _aiDescription?: string;
}

export interface FrigateEventSummaryDay {
  day: string; // YYYY-MM-DD
  count?: number;
  events?: number;
  camera?: string;
  label?: string;
  zones?: string[];
  labels?: string[];
}

export interface FrigateRecordingSegment {
  id: string;
  start_time: number;
  end_time: number;
  duration: number;
  events: number;
  motion: number;
}

export interface FrigateConfigEntry {
  entry_id: string;
  domain: string;
  title: string;
  state: string;
}
