import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFrigateServiceDateTime,
  inferFrigateCameraName,
  orderGo2RtcEndpoints,
  parseWsArray,
  producerHasTwoWayAudio,
} from '../src/frigate-api.ts';
import type { FrigateEvent, FrigateRecordingSegment } from '../src/types.ts';
import {
  buildEventDownloadApiPath,
  buildTimelineItems,
  clampPan,
  computeNextNewerWindowEnd,
  computePaddedClipRange,
  computeRecordingWindowForEvents,
  computeRetryDelayMs,
  computeZoomAt,
  findFirstVisibleIndex,
  formatClipClock,
  formatDayHeader,
  formatEventDescription,
  formatEventSpeed,
  formatEventTitle,
  getEventLicensePlate,
  getMinYearMonth,
  mergeLatestEvents,
  parseDeepLinkParams,
  parseEventSubscriptionPayload,
  prependNewerEvents,
  resolveClipDisplayDuration,
  toLocalIsoDate,
} from '../src/utils.ts';
import { sdpAnswerAcceptsAudio } from '../src/webrtc-player.ts';

function makeEvent(id: string, startTime: number, label = 'person'): FrigateEvent {
  return {
    id,
    camera: 'front_door',
    label,
    start_time: startTime,
    end_time: startTime + 15,
    has_clip: true,
    has_snapshot: true,
    zones: [],
  };
}

test('sdpAnswerAcceptsAudio accepts sendrecv/recvonly and rejects inactive/sendonly/port 0', () => {
  assert.equal(
    sdpAnswerAcceptsAudio('v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv'),
    true,
  );
  assert.equal(
    sdpAnswerAcceptsAudio('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly'),
    true,
  );
  assert.equal(
    sdpAnswerAcceptsAudio('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendonly'),
    false,
  );
  assert.equal(
    sdpAnswerAcceptsAudio('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=inactive'),
    false,
  );
  assert.equal(
    sdpAnswerAcceptsAudio('v=0\r\nm=audio 0 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv'),
    false,
  );
  assert.equal(sdpAnswerAcceptsAudio('v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96'), false);
});

test('producerHasTwoWayAudio detects onvif and backchannel audio medias accurately', () => {
  assert.equal(producerHasTwoWayAudio({ url: 'onvif://example.invalid:8000' }), true);
  assert.equal(
    producerHasTwoWayAudio({ url: 'rtsp://cam/stream', medias: ['video, recvonly, H264', 'audio, sendonly, PCMA'] }),
    true,
  );
  assert.equal(
    producerHasTwoWayAudio({ url: 'rtsp://cam/stream', medias: ['audio, sendrecv, OPUS'] }),
    true,
  );
  assert.equal(
    producerHasTwoWayAudio({ url: 'rtsp://cam/stream', medias: ['video, recvonly, H264', 'audio, recvonly, AAC'] }),
    false,
  );
  assert.equal(producerHasTwoWayAudio({}), false);
});

test('parseWsArray normalizes arrays, JSON strings, and invalid inputs', () => {
  assert.deepEqual(parseWsArray([1, 2]), [1, 2]);
  assert.deepEqual(parseWsArray('[{"id":"a"}]'), [{ id: 'a' }]);
  assert.deepEqual(parseWsArray('{"not":"array"}'), []);
  assert.deepEqual(parseWsArray('invalid-json'), []);
  assert.deepEqual(parseWsArray(null), []);
});

test('inferFrigateCameraName prefers HA attribute and strips stream suffixes', () => {
  assert.equal(
    inferFrigateCameraName('camera.front_door_3', {
      states: {
        'camera.front_door_3': {
          entity_id: 'camera.front_door_3',
          state: 'idle',
          attributes: { camera_name: 'front_door' },
          last_changed: '',
          last_updated: '',
        },
      },
      services: {},
      config: { time_zone: 'UTC', language: 'en' },
      callWS: async () => undefined as never,
      callService: async () => undefined,
      connection: { subscribeMessage: async () => async () => {} },
      hassUrl: (p = '') => p,
    }),
    'front_door',
  );
  assert.equal(inferFrigateCameraName('camera.driveway_fluent'), 'driveway');
  assert.equal(inferFrigateCameraName('camera.porch_sub'), 'porch');
  assert.equal(inferFrigateCameraName('camera.backyard_ext'), 'backyard');
  assert.equal(inferFrigateCameraName('camera.doorbell_live'), 'doorbell');
  assert.equal(inferFrigateCameraName('camera.gate_low'), 'gate');
  assert.equal(inferFrigateCameraName('camera.garage_high'), 'garage');
});

test('orderGo2RtcEndpoints prioritizes valid cached suffix and falls back safely', () => {
  assert.deepEqual(orderGo2RtcEndpoints(null), ['go2rtc/api/streams', 'go2rtc/streams']);
  assert.deepEqual(orderGo2RtcEndpoints('go2rtc/streams'), [
    'go2rtc/streams',
    'go2rtc/api/streams',
  ]);
  assert.deepEqual(orderGo2RtcEndpoints('invalid/path'), [
    'go2rtc/api/streams',
    'go2rtc/streams',
  ]);
});

test('buildTimelineItems generates slots even with zero events and handles large recording arrays without stack overflow', () => {
  const recOnly: FrigateRecordingSegment[] = [
    { id: 'r1', start_time: 1000, end_time: 2800, duration: 1800, events: 0, motion: 0 },
  ];
  const slotsOnly = buildTimelineItems([], recOnly, 900);
  assert.equal(slotsOnly.length, 3);
  assert.equal(slotsOnly[0].kind, 'slot');

  // 20,000 segments would overflow Math.min(...arr) spread on V8; verify O(R log R) path works cleanly
  const manyRecs: FrigateRecordingSegment[] = Array.from({ length: 20000 }, (_, i) => ({
    id: `r-${i}`,
    start_time: 1_700_000_000 + i * 10,
    end_time: 1_700_000_009 + i * 10,
    duration: 9,
    events: 0,
    motion: 0,
  }));
  const largeItems = buildTimelineItems([makeEvent('e1', 1_700_000_050)], manyRecs, 900);
  assert.ok(largeItems.length > 200);
  assert.equal(largeItems[0].time >= largeItems[largeItems.length - 1].time, true);

  // Recording slots must still be emitted for 15-minute windows that also contain events
  const continuousRec: FrigateRecordingSegment[] = [
    { id: 'c1', start_time: 0, end_time: 2700, duration: 2700, events: 2, motion: 10 },
  ];
  const withEvents = buildTimelineItems(
    [makeEvent('e-712', 720), makeEvent('e-718', 1080)],
    continuousRec,
    900,
  );
  const slotStarts = withEvents.filter((it) => it.kind === 'slot').map((it) => it.time);
  assert.deepEqual(slotStarts, [2700, 1800, 900, 0]);
  assert.equal(withEvents.filter((it) => it.kind === 'event').length, 2);
});

test('mergeLatestEvents preserves paginated older events and updates recent page', () => {
  const existing = [
    makeEvent('e4', 400),
    makeEvent('e3', 300),
    makeEvent('e2', 200),
    makeEvent('e1', 100),
  ];
  const fresh = [makeEvent('e5', 500), makeEvent('e4', 400)];
  const merged = mergeLatestEvents(existing, fresh);
  assert.deepEqual(
    merged.map((e) => e.id),
    ['e5', 'e4', 'e3', 'e2', 'e1'],
  );
  assert.deepEqual(mergeLatestEvents(existing, []), []);
});

test('parseEventSubscriptionPayload handles JSON string and object payloads', () => {
  const parsed = parseEventSubscriptionPayload(
    JSON.stringify({
      type: 'update',
      after: {
        id: '123-abc',
        camera: 'front_door',
        has_clip: true,
        end_time: null,
        data: { description: 'Person at door' },
      },
    }),
  );
  assert.equal(parsed?.type, 'update');
  assert.equal(parsed?.camera, 'front_door');
  assert.equal(parsed?.id, '123-abc');
  assert.equal(parsed?.endTime, null);
  assert.equal(parsed?.description, 'Person at door');
  assert.equal(parseEventSubscriptionPayload('{bad'), null);
});

test('getMinYearMonth finds earliest valid date or falls back to current month', () => {
  const now = new Date(2026, 11, 12); // Dec 12, 2026
  assert.deepEqual(getMinYearMonth(['2026-10-03', '2026-06-30', 'invalid'], now), {
    year: 2026,
    month: 5,
  });
  assert.deepEqual(getMinYearMonth([], now), { year: 2026, month: 11 });
});

test('clampPan and computeZoomAt bound coordinates within stage dimensions', () => {
  assert.deepEqual(clampPan(50, -50, 1, 400, 300), { x: 0, y: 0 });
  assert.deepEqual(clampPan(300, -300, 2, 400, 300), { x: 200, y: -150 });

  const zoomed = computeZoomAt(1, 0, 0, 2, 100, 75, { left: 0, top: 0, width: 400, height: 300 });
  assert.equal(zoomed.scale, 2);
  assert.equal(zoomed.panX, 100);
  assert.equal(zoomed.panY, 75);

  const reset = computeZoomAt(2, 100, 75, 1.01, 100, 75, {
    left: 0,
    top: 0,
    width: 400,
    height: 300,
  });
  assert.deepEqual(reset, { scale: 1, panX: 0, panY: 0 });
});

test('date and clip clock formatting helpers produce consistent local outputs', () => {
  const now = new Date(2026, 11, 12, 15, 0, 0);
  const todayEpoch = Math.floor(new Date(2026, 11, 12, 9, 0, 0).getTime() / 1000);
  const yesterdayEpoch = Math.floor(new Date(2026, 11, 11, 9, 0, 0).getTime() / 1000);

  assert.equal(toLocalIsoDate(todayEpoch), '2026-12-12');
  assert.equal(formatDayHeader(todayEpoch, now), 'Today');
  assert.equal(formatDayHeader(yesterdayEpoch, now), 'Yesterday');

  assert.equal(formatClipClock(0), '0:00');
  assert.equal(formatClipClock(65), '1:05');
  assert.equal(formatClipClock(Number.NaN), '0:00');

  const dtEpoch = Math.floor(new Date(2026, 11, 13, 20, 5, 9).getTime() / 1000);
  assert.equal(formatFrigateServiceDateTime(dtEpoch), '2026-12-13 20:05:09');
});

test('computeNextNewerWindowEnd advances through activeDays and clamps to nowSec', () => {
  const dec05End = Math.floor(new Date('2026-12-05T23:59:59').getTime() / 1000);
  const dec08End = Math.floor(new Date('2026-12-08T23:59:59').getTime() / 1000);
  const dec12Noon = Math.floor(new Date('2026-12-12T12:00:00').getTime() / 1000);
  const activeDays = ['2026-12-12', '2026-12-08', '2026-12-05'];

  // Jumps over empty Dec 06-07 directly to earliest active day after Dec 05 (Dec 08) regardless of order
  assert.equal(computeNextNewerWindowEnd(dec05End, activeDays, dec12Noon), dec08End);
  assert.equal(
    computeNextNewerWindowEnd(dec05End, ['2026-12-05', '2026-12-12', '2026-12-08'], dec12Noon),
    dec08End,
  );

  // Intraday cursor after binary bisect stays on Dec 08 up to Dec 08 end-of-day
  const dec08Morning = Math.floor(new Date('2026-12-08T09:00:00').getTime() / 1000);
  assert.equal(computeNextNewerWindowEnd(dec08Morning, activeDays, dec12Noon), dec08End);

  // When next active day is Today, clamps to nowSec
  assert.equal(computeNextNewerWindowEnd(dec08End + 1, activeDays, dec12Noon), dec12Noon);

  // When no remaining active days exist after cursor, reaches nowSec
  const dec10End = Math.floor(new Date('2026-12-10T23:59:59').getTime() / 1000);
  assert.equal(computeNextNewerWindowEnd(dec10End, ['2026-12-05'], dec12Noon), dec12Noon);

  // When activeDays is empty, steps by 1 day capped at nowSec
  assert.equal(computeNextNewerWindowEnd(dec05End, [], dec12Noon), dec05End + 86400);
});

test('prependNewerEvents deduplicates and prepends newest-first above existing events', () => {
  const existing = [makeEvent('e2', 200), makeEvent('e1', 100)];
  const newerBatch = [
    makeEvent('e3', 300),
    makeEvent('e2', 200), // duplicate of existing
    makeEvent('e4', 400), // unsorted order
    makeEvent('e4', 400), // duplicate within newerBatch
  ];
  const combined = prependNewerEvents(existing, newerBatch);
  assert.deepEqual(
    combined.map((e) => e.id),
    ['e4', 'e3', 'e2', 'e1'],
  );
  assert.deepEqual(prependNewerEvents(existing, []).map((e) => e.id), ['e2', 'e1']);
});

test('findFirstVisibleIndex binary-searches visibility boundaries accurately', () => {
  assert.equal(findFirstVisibleIndex(0, () => true), -1);
  assert.equal(findFirstVisibleIndex(5, () => false), -1);
  assert.equal(findFirstVisibleIndex(5, () => true), 0);
  assert.equal(findFirstVisibleIndex(1, (i) => i >= 0), 0);
  const tops = [10, 40, 80, 120, 180, 250];
  assert.equal(
    findFirstVisibleIndex(tops.length, (i) => tops[i] > 100),
    3,
  );
});

test('computeRecordingWindowForEvents derives day, span-clamped, and fallback windows', () => {
  const nowSec = Math.floor(new Date('2026-12-12T18:00:00').getTime() / 1000);
  const explicitDay = computeRecordingWindowForEvents([], '2026-12-08', nowSec);
  const dec08Start = Math.floor(new Date('2026-12-08T00:00:00').getTime() / 1000);
  assert.deepEqual(explicitDay, { after: dec08Start, before: dec08Start + 86400 });

  assert.deepEqual(computeRecordingWindowForEvents([], '', nowSec), {
    after: nowSec - 86400,
    before: nowSec,
  });

  const oldTs = Math.floor(new Date('2026-11-01T10:00:00').getTime() / 1000);
  const newTs = Math.floor(new Date('2026-12-12T14:00:00').getTime() / 1000);
  const spanned = computeRecordingWindowForEvents(
    [makeEvent('new', newTs), makeEvent('old', oldTs)],
    '',
    nowSec,
    7 * 86400,
  );
  assert.equal(spanned.before, nowSec);
  assert.equal(spanned.after, nowSec - 7 * 86400);
});

test('computePaddedClipRange applies pre/post padding and clamps bounds', () => {
  assert.deepEqual(computePaddedClipRange(1000, 1020, 5, 5, 2000), {
    startTime: 995,
    endTime: 1025,
  });

  // Caps endTime at nowSec for recent events and handles in-progress (null end_time)
  assert.deepEqual(computePaddedClipRange(1990, 1998, 5, 5, 2000), {
    startTime: 1985,
    endTime: 2000,
  });
  assert.deepEqual(computePaddedClipRange(1990, null, 5, 5, 2000), {
    startTime: 1985,
    endTime: 2000,
  });

  // Negative/NaN padding clamps to 0
  assert.deepEqual(computePaddedClipRange(1000, 1010, -3, Number.NaN, 2000), {
    startTime: 1000,
    endTime: 1010,
  });
});

test('parseDeepLinkParams extracts live and event deep-link params cleanly', () => {
  assert.deepEqual(parseDeepLinkParams(''), { live: false, eventId: null });
  assert.deepEqual(parseDeepLinkParams('?live=1'), { live: true, eventId: null });
  assert.deepEqual(parseDeepLinkParams('?event=1797211116.55058-y4e3px'), {
    live: false,
    eventId: '1797211116.55058-y4e3px',
  });
  assert.deepEqual(parseDeepLinkParams('?live=1&event=abc-123'), {
    live: true,
    eventId: 'abc-123',
  });
  assert.deepEqual(parseDeepLinkParams('?event=%20%20'), { live: false, eventId: null });
});

test('formatEventSpeed formats positive speeds with HA unit system and omits unavailable speeds', () => {
  assert.equal(formatEventSpeed(undefined, 'mi'), null);
  assert.equal(formatEventSpeed(null, 'km'), null);
  assert.equal(formatEventSpeed(0, 'mi'), null);
  assert.equal(formatEventSpeed(-4, 'km'), null);
  assert.equal(formatEventSpeed(Number.NaN, 'mi'), null);
  assert.equal(formatEventSpeed(24.4, 'mi'), '24 mph');
  assert.equal(formatEventSpeed(38.6, 'km'), '39 km/h');
  assert.equal(formatEventSpeed(15), '15 km/h');
});

test('getEventLicensePlate and formatEventDescription handle LPR plates cleanly', () => {
  assert.equal(getEventLicensePlate({}), null);
  assert.equal(getEventLicensePlate({ recognized_license_plate: '  ' }), null);
  assert.equal(getEventLicensePlate({ recognized_license_plate: 'ABC123' }), 'ABC123');
  assert.equal(
    getEventLicensePlate({
      recognized_license_plate: 'OLD111',
      data: { recognized_license_plate: 'XYZ789' },
    }),
    'XYZ789',
  );

  assert.equal(formatEventDescription('', null), '');
  assert.equal(formatEventDescription('', 'XYZ789'), 'Plate: XYZ789');
  assert.equal(
    formatEventDescription('White truck driving by.', 'XYZ789'),
    'White truck driving by. · Plate: XYZ789',
  );
  assert.equal(
    formatEventDescription('White truck with plate xyz789 driving by.', 'XYZ789'),
    'White truck with plate xyz789 driving by.',
  );

  const parsedLpr = parseEventSubscriptionPayload({
    type: 'update',
    after: {
      id: 'ev-lpr',
      camera: 'driveway',
      data: { recognized_license_plate: 'LPR999' },
    },
  });
  assert.equal(parsedLpr?.recognizedLicensePlate, 'LPR999');
});

test('resolveClipDisplayDuration preserves expected padded duration while HLS buffers', () => {
  assert.equal(resolveClipDisplayDuration(0, 12), 12);
  assert.equal(resolveClipDisplayDuration(2.4, 12), 12);
  assert.equal(resolveClipDisplayDuration(14.2, 12), 14.2);
  assert.equal(resolveClipDisplayDuration(8.5, 0), 8.5);
  assert.equal(resolveClipDisplayDuration(Number.NaN, Number.NaN), 0);
});

test('buildEventDownloadApiPath uses padded recording range when pre/post-roll is configured', () => {
  const ev = makeEvent('ev-1', 1000);
  assert.equal(
    buildEventDownloadApiPath('frigate', 'doorbell', ev, 5, 5, 2000),
    '/api/frigate/frigate/recording/front_door/start/995/end/1020?download=true',
  );
  assert.equal(
    buildEventDownloadApiPath('frigate', 'doorbell', ev, 0, 10, 2000),
    '/api/frigate/frigate/recording/front_door/start/1000/end/1025?download=true',
  );
  assert.equal(
    buildEventDownloadApiPath('frigate', 'doorbell', ev, 0, 0, 2000),
    '/api/frigate/frigate/notifications/ev-1/clip.mp4',
  );
});

test('formatEventDescription sanitizes fenced bounding-box JSON and repeated lines', () => {
  const fencedJson =
    '```json\n[\n  {"box_2d": [161, 98, 999, 703], "label": "Person in dark winter jacket walking away down stairs."}\n]\n```';
  assert.equal(
    formatEventDescription(fencedJson, null),
    'Person in dark winter jacket walking away down stairs.',
  );

  const truncatedJson =
    '```json\n[\n  {"box_2d": [10, 20, 30, 40], "label": "White sedan pulling into driveway."}';
  assert.equal(
    formatEventDescription(truncatedJson, 'ABC123'),
    'White sedan pulling into driveway. · Plate: ABC123',
  );

  const repeated =
    'Jason walking across the yard towards the porch.\nJason walking across the yard towards the porch.\nJason walking across the yard towards the porch.';
  assert.equal(
    formatEventDescription(repeated, null),
    'Jason walking across the yard towards the porch.',
  );

  assert.equal(
    formatEventDescription('Alivia walking away from the house.', null),
    'Alivia walking away from the house.',
  );
});

test('formatEventTitle hides parent category when sub-label is present by default', () => {
  assert.equal(formatEventTitle('cat', 'Frankie'), 'Frankie');
  assert.equal(formatEventTitle('cat', 'Frankie', true), 'Frankie');
  assert.equal(formatEventTitle('cat', 'Frankie', false), 'cat · Frankie');
  assert.equal(formatEventTitle('cat', null, true), 'cat');
  assert.equal(formatEventTitle('cat', '   ', true), 'cat');
  assert.equal(formatEventTitle('cat', undefined, false), 'cat');
});

test('computeRetryDelayMs applies capped exponential backoff', () => {
  assert.equal(computeRetryDelayMs(0), 2000);
  assert.equal(computeRetryDelayMs(1), 5000);
  assert.equal(computeRetryDelayMs(2), 10000);
  assert.equal(computeRetryDelayMs(3), 20000);
  assert.equal(computeRetryDelayMs(4), 30000);
  assert.equal(computeRetryDelayMs(99), 30000);
  assert.equal(computeRetryDelayMs(-1), 2000);
  assert.equal(computeRetryDelayMs(Number.NaN), 2000);
});
