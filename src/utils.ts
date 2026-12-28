import type { FrigateEvent, FrigateRecordingSegment } from './types';

export interface RecordingSlot {
  startTime: number;
  endTime: number;
}

export type TimelineItem =
  | { kind: 'event'; time: number; event: FrigateEvent }
  | { kind: 'slot'; time: number; slot: RecordingSlot };

const dayHeaderFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
});

const shortTimeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
});

const hourLabelFormatter = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
});

const monthYearFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'long',
  year: 'numeric',
});

/** Format an epoch timestamp (seconds) as local `YYYY-MM-DD`. */
export function toLocalIsoDate(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Format an epoch timestamp (seconds) as `Today`, `Yesterday`, or `Mon D`. */
export function formatDayHeader(epochSec: number, now = new Date()): string {
  const d = new Date(epochSec * 1000);
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return 'Today';
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return 'Yesterday';
  }
  return dayHeaderFormatter.format(d);
}

/** Format an epoch timestamp (seconds) as localized short time (e.g. `12:01 PM`). */
export function formatShortTime(epochSec: number): string {
  return shortTimeFormatter.format(new Date(epochSec * 1000));
}

/** Format an epoch timestamp (seconds) as localized hour label (e.g. `12 PM`). */
export function formatHourLabel(epochSec: number): string {
  return hourLabelFormatter.format(new Date(epochSec * 1000));
}

/** Format year + 0-indexed month as `Month YYYY`. */
export function formatMonthYear(year: number, month: number): string {
  return monthYearFormatter.format(new Date(year, month, 1));
}

/** Format playback seconds as `m:ss`. */
export function formatClipClock(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return '0:00';
  const total = Math.floor(secs);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

/** Compute the earliest year/month present in `activeDays` (falling back to current month). */
export function getMinYearMonth(
  activeDays: readonly string[],
  now = new Date(),
): { year: number; month: number } {
  let earliest: string | null = null;
  for (const d of activeDays) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && (!earliest || d < earliest)) {
      earliest = d;
    }
  }
  if (!earliest) {
    return { year: now.getFullYear(), month: now.getMonth() };
  }
  return {
    year: Number(earliest.slice(0, 4)),
    month: Number(earliest.slice(5, 7)) - 1,
  };
}

/** Clamp pan offsets to keep scaled video within its stage bounds. */
export function clampPan(
  x: number,
  y: number,
  scale: number,
  stageWidth: number,
  stageHeight: number,
): { x: number; y: number } {
  if (stageWidth <= 0 || stageHeight <= 0 || scale <= 1) {
    return { x: 0, y: 0 };
  }
  const maxX = ((scale - 1) * stageWidth) / 2;
  const maxY = ((scale - 1) * stageHeight) / 2;
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  };
}

/** Compute updated scale and pan coordinates anchored at a pointer coordinate. */
export function computeZoomAt(
  currentScale: number,
  currentPanX: number,
  currentPanY: number,
  nextScale: number,
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  prevClientX = clientX,
  prevClientY = clientY,
): { scale: number; panX: number; panY: number } {
  const clampedScale = Math.max(1, Math.min(5, nextScale));
  if (clampedScale <= 1.02) {
    return { scale: 1, panX: 0, panY: 0 };
  }
  if (rect.width <= 0 || rect.height <= 0) {
    return { scale: clampedScale, panX: currentPanX, panY: currentPanY };
  }

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const ratio = clampedScale / currentScale;

  const rawX = clientX - cx - ratio * (prevClientX - cx - currentPanX);
  const rawY = clientY - cy - ratio * (prevClientY - cy - currentPanY);
  const clamped = clampPan(rawX, rawY, clampedScale, rect.width, rect.height);

  return {
    scale: clampedScale,
    panX: clamped.x,
    panY: clamped.y,
  };
}

/**
 * Merge events with optional continuous recording 15-minute scrubbing slots in O((R + S) log R).
 * Generates recording slots even when `events` is empty so continuous-only days remain scrubbable.
 */
export function buildTimelineItems(
  events: readonly FrigateEvent[],
  recordings: readonly FrigateRecordingSegment[],
  stepSeconds = 15 * 60,
): TimelineItem[] {
  const items: TimelineItem[] = events.map((ev) => ({
    kind: 'event',
    time: ev.start_time,
    event: ev,
  }));

  if (recordings.length > 0 && stepSeconds > 0) {
    let minT = Infinity;
    let maxT = -Infinity;
    for (const r of recordings) {
      if (r.start_time < minT) minT = r.start_time;
      if (r.end_time > maxT) maxT = r.end_time;
    }

    if (Number.isFinite(minT) && Number.isFinite(maxT) && maxT >= minT) {
      const sortedRecs = [...recordings].sort((a, b) => a.start_time - b.start_time);

      const firstBucketStart = Math.floor(minT / stepSeconds) * stepSeconds;
      const lastBucketStart = Math.floor(maxT / stepSeconds) * stepSeconds;
      let recIdx = 0;

      for (let t = firstBucketStart; t <= lastBucketStart; t += stepSeconds) {
        while (recIdx < sortedRecs.length && sortedRecs[recIdx].end_time < t) {
          recIdx += 1;
        }
        if (recIdx < sortedRecs.length && sortedRecs[recIdx].start_time <= t + stepSeconds) {
          items.push({
            kind: 'slot',
            time: t,
            slot: { startTime: t, endTime: Math.min(t + stepSeconds, maxT) },
          });
        }
      }
    }
  }

  items.sort((a, b) => {
    if (b.time !== a.time) return b.time - a.time;
    if (a.kind === b.kind) return 0;
    return a.kind === 'event' ? -1 : 1;
  });
  return items;
}

/**
 * Merge a freshly fetched top page of events with older paginated events already loaded
 * via infinite scroll, preserving older history while keeping edits/deletions in the latest window accurate.
 */
export function mergeLatestEvents(
  existing: readonly FrigateEvent[],
  freshPage: readonly FrigateEvent[],
): FrigateEvent[] {
  if (freshPage.length === 0) return [];

  let minFreshTime = Infinity;
  const freshIds = new Set<string>();
  for (const ev of freshPage) {
    freshIds.add(ev.id);
    if (ev.start_time < minFreshTime) {
      minFreshTime = ev.start_time;
    }
  }

  const older = existing.filter((ev) => ev.start_time < minFreshTime && !freshIds.has(ev.id));
  return [...freshPage, ...older];
}

export interface ParsedEventSubPayload {
  type?: string;
  camera?: string;
  id?: string;
  hasClip?: boolean;
  endTime?: number | null;
  falsePositive?: boolean;
  subLabel?: string | null;
  description?: string;
  recognizedLicensePlate?: string | null;
}

/**
 * Safely parse a `frigate/events/subscribe` WebSocket message (JSON string or object).
 */
export function parseEventSubscriptionPayload(msg: unknown): ParsedEventSubPayload | null {
  let obj: unknown = msg;
  if (typeof msg === 'string') {
    try {
      obj = JSON.parse(msg);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;

  const rec = obj as Record<string, unknown>;
  const after = (rec.after && typeof rec.after === 'object' ? rec.after : undefined) as
    | Record<string, unknown>
    | undefined;
  const before = (rec.before && typeof rec.before === 'object' ? rec.before : undefined) as
    | Record<string, unknown>
    | undefined;

  const camera =
    typeof after?.camera === 'string'
      ? after.camera
      : typeof before?.camera === 'string'
        ? before.camera
        : typeof rec.camera === 'string'
          ? rec.camera
          : undefined;
  const id =
    typeof after?.id === 'string'
      ? after.id
      : typeof before?.id === 'string'
        ? before.id
        : typeof rec.id === 'string'
          ? rec.id
          : undefined;
  const data =
    after?.data && typeof after.data === 'object'
      ? (after.data as Record<string, unknown>)
      : undefined;

  return {
    type: typeof rec.type === 'string' ? rec.type : undefined,
    camera,
    id,
    hasClip: typeof after?.has_clip === 'boolean' ? after.has_clip : undefined,
    endTime:
      after && 'end_time' in after
        ? (typeof after.end_time === 'number' ? after.end_time : null)
        : undefined,
    falsePositive: typeof after?.false_positive === 'boolean' ? after.false_positive : undefined,
    subLabel:
      after && 'sub_label' in after
        ? (typeof after.sub_label === 'string' ? after.sub_label : null)
        : undefined,
    description: typeof data?.description === 'string' ? data.description : undefined,
    recognizedLicensePlate:
      data && 'recognized_license_plate' in data
        ? (typeof data.recognized_license_plate === 'string' ? data.recognized_license_plate : null)
        : after && 'recognized_license_plate' in after
          ? (typeof after.recognized_license_plate === 'string'
              ? after.recognized_license_plate
              : null)
          : undefined,
  };
}

/**
 * Pick the next upper `before` timestamp (seconds) for contiguous upward pagination
 * from `windowAfterSec`, using `activeDays` so empty days don't cause `frigate/events/get`
 * (which always sorts DESC) to skip intermediate days and return only Today's latest page.
 */
export function computeNextNewerWindowEnd(
  windowAfterSec: number,
  activeDays: readonly string[],
  nowSec: number,
): number {
  const afterDateIso = toLocalIsoDate(windowAfterSec);
  let hasValidActiveDays = false;
  let sameDayEligible = false;
  let nextDayIso: string | null = null;

  for (const d of activeDays) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    hasValidActiveDays = true;
    if (d < afterDateIso) continue;
    if (d === afterDateIso) {
      if (!sameDayEligible) {
        const endOfDay = Math.floor(new Date(`${d}T23:59:59`).getTime() / 1000);
        if (endOfDay > windowAfterSec) {
          sameDayEligible = true;
          nextDayIso = d;
        }
      }
      continue;
    }
    if (!nextDayIso || d < nextDayIso) {
      nextDayIso = d;
    }
  }

  if (nextDayIso !== null) {
    const endOfDay = Math.floor(new Date(`${nextDayIso}T23:59:59`).getTime() / 1000);
    return Math.min(nowSec, endOfDay);
  }
  if (hasValidActiveDays) {
    return nowSec;
  }
  return Math.min(nowSec, windowAfterSec + 86400);
}

/**
 * Binary search the smallest index `0 <= i < length` for which `isAfterTop(i)` holds,
 * or `-1` when no element satisfies the predicate.
 */
export function findFirstVisibleIndex(
  length: number,
  isAfterTop: (index: number) => boolean,
): number {
  if (length <= 0) return -1;
  let lo = 0;
  let hi = length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (isAfterTop(mid)) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

/**
 * Compute `[after, before]` (epoch seconds) covering either an explicit `YYYY-MM-DD` day
 * or the min..max day span of `events` (capped at `maxSpanSeconds`), falling back to 24h.
 */
export function computeRecordingWindowForEvents(
  events: readonly FrigateEvent[],
  selectedDate: string,
  nowSec: number,
  maxSpanSeconds = 7 * 86400,
): { after: number; before: number } {
  if (/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
    const start = Math.floor(new Date(`${selectedDate}T00:00:00`).getTime() / 1000);
    return { after: start, before: start + 86400 };
  }

  if (events.length === 0) {
    return { after: nowSec - 86400, before: nowSec };
  }

  let minStart = Infinity;
  let maxStart = -Infinity;
  for (const ev of events) {
    if (ev.start_time < minStart) minStart = ev.start_time;
    if (ev.start_time > maxStart) maxStart = ev.start_time;
  }

  const minDayIso = toLocalIsoDate(minStart);
  const maxDayIso = toLocalIsoDate(maxStart);
  const minDayStart = Math.floor(new Date(`${minDayIso}T00:00:00`).getTime() / 1000);
  const maxDayEnd = Math.floor(new Date(`${maxDayIso}T23:59:59`).getTime() / 1000);

  const before = Math.min(nowSec, maxDayEnd);
  const rawAfter = Math.max(minDayStart, before - maxSpanSeconds);
  return { after: Math.min(rawAfter, before), before };
}

/**
 * Deduplicate `newerBatch` against `existing`, sort new items newest-first,
 * and prepend them above `existing`.
 */
export function prependNewerEvents(
  existing: readonly FrigateEvent[],
  newerBatch: readonly FrigateEvent[],
): FrigateEvent[] {
  if (newerBatch.length === 0) return [...existing];

  const seen = new Set<string>();
  for (const ev of existing) {
    seen.add(ev.id);
  }

  const uniqueNewer: FrigateEvent[] = [];
  for (const ev of newerBatch) {
    if (!seen.has(ev.id)) {
      seen.add(ev.id);
      uniqueNewer.push(ev);
    }
  }

  if (uniqueNewer.length === 0) return [...existing];
  uniqueNewer.sort((a, b) => b.start_time - a.start_time);
  return [...uniqueNewer, ...existing];
}

/**
 * Compute padded `[startTime, endTime]` (epoch seconds) for an event clip.
 * Clamps `preSeconds` / `postSeconds` to `>= 0` and caps `endTime` at `nowSec`
 * when `nowSec` is past `startTime`.
 */
export function computePaddedClipRange(
  eventStartTime: number,
  eventEndTime: number | null | undefined,
  preSeconds: number,
  postSeconds: number,
  nowSec: number,
): { startTime: number; endTime: number } {
  const pre = Number.isFinite(preSeconds) ? Math.max(0, preSeconds) : 0;
  const post = Number.isFinite(postSeconds) ? Math.max(0, postSeconds) : 0;
  const startTime = Math.max(0, eventStartTime - pre);
  const rawEnd =
    eventEndTime != null && Number.isFinite(eventEndTime)
      ? Math.max(eventStartTime, eventEndTime) + post
      : Math.max(eventStartTime, nowSec);
  const endTime = nowSec > startTime ? Math.min(rawEnd, nowSec) : rawEnd;
  return { startTime, endTime: Math.max(startTime, endTime) };
}

/**
 * Parse `?live=1` and `?event=<id>` deep-link parameters from a URL query string.
 */
export function parseDeepLinkParams(search: string): {
  live: boolean;
  eventId: string | null;
} {
  const params = new URLSearchParams(search);
  const rawEvent = params.get('event')?.trim() ?? '';
  return {
    live: params.get('live') === '1',
    eventId: rawEvent.length > 0 ? rawEvent : null,
  };
}

/**
 * Format Frigate's `average_estimated_speed` as a compact pill label (`24 mph` / `38 km/h`),
 * returning `null` when speed is absent or `<= 0`.
 */
export function formatEventSpeed(
  speed: number | null | undefined,
  lengthUnit?: string,
): string | null {
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed <= 0) {
    return null;
  }
  const unit = lengthUnit === 'mi' ? 'mph' : 'km/h';
  return `${Math.round(speed)} ${unit}`;
}

/**
 * Extract a recognized license plate string from either `event.data.recognized_license_plate`
 * or top-level `event.recognized_license_plate`, returning `null` when absent or blank.
 */
export function getEventLicensePlate(
  event: Pick<FrigateEvent, 'recognized_license_plate' | 'data'>,
): string | null {
  const raw = event.data?.recognized_license_plate ?? event.recognized_license_plate;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Format an event card title from `label` and optional `sub_label`.
 * When `hideLabelWithSubLabel` is true (default) and a non-empty `sub_label` is present,
 * only the `sub_label` is displayed (the category remains searchable separately).
 */
export function formatEventTitle(
  label: string,
  subLabel: string | null | undefined,
  hideLabelWithSubLabel = true,
): string {
  const cleanSub = (subLabel ?? '').trim();
  if (!cleanSub) return label;
  if (hideLabelWithSubLabel) return cleanSub;
  return `${label} · ${cleanSub}`;
}

/**
 * Defensively clean malformed GenAI descriptions (e.g. markdown-fenced bounding-box JSON
 * or repeated identical lines) while leaving normal plain-text descriptions unchanged.
 */
export function sanitizeEventDescription(raw: string | null | undefined): string {
  let text = (raw ?? '').trim();
  if (!text) return '';

  // Unwrap markdown code fences (e.g. ```json ... ``` or ``` ... ```)
  const fenceMatch = text.match(/^```[a-zA-Z0-9_-]*\s*([\s\S]*?)(?:```)?$/);
  const candidate = fenceMatch ? fenceMatch[1].trim() : text;
  const looksLikeDetectionJson =
    fenceMatch !== null ||
    ((candidate.startsWith('[') || candidate.startsWith('{')) &&
      /"(?:box_2d|label|description|caption)"\s*:/.test(candidate));

  if (looksLikeDetectionJson) {
    const extracted: string[] = [];
    try {
      const parsed = JSON.parse(candidate) as unknown;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          const val = rec.label ?? rec.description ?? rec.caption;
          if (typeof val === 'string' && val.trim()) {
            extracted.push(val.trim());
          }
        }
      }
    } catch {
      // Fallback for truncated JSON payloads containing `"label": "..."`
      const regex = /"(?:label|description|caption)"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(candidate)) !== null) {
        const val = match[1].replace(/\\"/g, '"').trim();
        if (val) extracted.push(val);
      }
    }
    if (extracted.length > 0) {
      text = extracted.join(' ');
    } else if (fenceMatch) {
      text = candidate;
    }
  }

  // Deduplicate repeated lines (handles LLM repetition loops)
  if (text.includes('\n')) {
    const seen = new Set<string>();
    const uniqueLines: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        uniqueLines.push(trimmed);
      }
    }
    text = uniqueLines.join(' ');
  }

  return text;
}

/**
 * Combine an event description/title with a recognized license plate without duplicating it.
 */
export function formatEventDescription(
  baseDescription: string | null | undefined,
  licensePlate: string | null,
): string {
  const base = sanitizeEventDescription(baseDescription);
  if (!licensePlate) return base;
  if (!base) return `Plate: ${licensePlate}`;
  if (base.toLowerCase().includes(licensePlate.toLowerCase())) return base;
  return `${base} · Plate: ${licensePlate}`;
}

/**
 * Resolve the clip duration (seconds) for the player scrubber, preferring a known
 * `expectedDuration` (e.g. padded pre/post-roll range) while HLS segments buffer.
 */
export function resolveClipDisplayDuration(
  videoDuration: number,
  expectedDuration: number,
): number {
  const safeVideo = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : 0;
  const safeExpected = Number.isFinite(expectedDuration) && expectedDuration > 0 ? expectedDuration : 0;
  return safeExpected > 0 ? Math.max(safeExpected, safeVideo) : safeVideo;
}

/**
 * Build the Home Assistant Frigate proxy path for downloading an event clip,
 * using the padded `/recording/.../start/.../end/...?download=true` endpoint when
 * `preSeconds > 0 || postSeconds > 0` so pre/post-roll is included.
 */
export function buildEventDownloadApiPath(
  instanceId: string,
  cameraName: string,
  event: Pick<FrigateEvent, 'id' | 'camera' | 'start_time' | 'end_time'>,
  preSeconds: number,
  postSeconds: number,
  nowSec: number,
): string {
  const pre = Number.isFinite(preSeconds) ? Math.max(0, preSeconds) : 0;
  const post = Number.isFinite(postSeconds) ? Math.max(0, postSeconds) : 0;
  if (pre > 0 || post > 0) {
    const { startTime, endTime } = computePaddedClipRange(
      event.start_time,
      event.end_time,
      pre,
      post,
      nowSec,
    );
    const cam = event.camera || cameraName;
    return `/api/frigate/${encodeURIComponent(instanceId)}/recording/${encodeURIComponent(cam)}/start/${Math.floor(startTime)}/end/${Math.floor(endTime)}?download=true`;
  }
  return `/api/frigate/${encodeURIComponent(instanceId)}/notifications/${encodeURIComponent(event.id)}/clip.mp4`;
}

const RETRY_BACKOFF_STEPS_MS = [2000, 5000, 10000, 20000, 30000] as const;

/**
 * Compute capped exponential backoff delay (ms) for retrying failed Frigate requests.
 * Steps: `2s → 5s → 10s → 20s → 30s` (cap).
 */
export function computeRetryDelayMs(attempt: number): number {
  const safeIdx = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  return RETRY_BACKOFF_STEPS_MS[Math.min(safeIdx, RETRY_BACKOFF_STEPS_MS.length - 1)];
}
