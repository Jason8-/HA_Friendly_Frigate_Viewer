import Hls from 'hls.js/light';
import { LitElement, html } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import './components/calendar-sheet';
import './components/timeline-view';
import './editor';
import {
  describeEventWithAi,
  discoverFrigateInstanceId,
  exportFrigateRecording,
  fetchFrigateEventById,
  fetchFrigateEvents,
  fetchFrigateEventsSummary,
  fetchFrigateRecordings,
  getEventThumbnailUrl,
  getRecordingClipUrl,
  inferFrigateCameraName,
  inspectGo2RtcTwoWayAudio,
  resolveEventClipUrl,
  retainFrigateEvent,
  signPath,
  subscribeFrigateEvents,
} from './frigate-api';
import { cardStyles } from './styles';
import type {
  FrigateDoorbellCardConfig,
  FrigateEvent,
  FrigateRecordingSegment,
  HassEntity,
  HomeAssistant,
  TimelineViewMode,
} from './types';
import {
  buildEventDownloadApiPath,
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
  formatShortTime,
  getEventLicensePlate,
  mergeLatestEvents,
  parseDeepLinkParams,
  parseEventSubscriptionPayload,
  prependNewerEvents,
  resolveClipDisplayDuration,
  toLocalIsoDate,
  type RecordingSlot,
} from './utils';
import { startWebRtcStream, type WebRtcSession } from './webrtc-player';

const DEFAULT_LABELS = ['person', 'vehicle', 'car', 'package', 'dog', 'cat'];
const WIDE_LAYOUT_BREAKPOINT_PX = 720;
const DEFAULT_NON_FILL_HEIGHT = '680px';
const SUBSCRIPTION_DEBOUNCE_MS = 1500;
const ERROR_DISPLAY_DELAY_MS = 10000;
const LOCAL_EVENTS_CACHE_LIMIT = 30;
const INFINITE_SCROLL_THRESHOLD_PX = 140;
const WEBRTC_FALLBACK_TIMEOUT_MS = 4000;
const SEARCH_DEBOUNCE_MS = 120;
const GO2RTC_REFRESH_TTL_MS = 5 * 60 * 1000;
const DOWNLOAD_BLOB_REVOKE_MS = 10000;
const DOWNLOAD_STATUS_RESET_MS = 3000;
const AI_STATUS_RESET_MS = 5000;

interface PreparedEventDisplay {
  dateIso: string;
  dayHeader: string;
  shortTime: string;
  durationLabel: string;
  thumbUrl: string;
  searchText: string;
  startTime: number;
  endTime: number | null;
  aiText: string;
  subLabel: string;
  licensePlate: string | null;
  instanceId: string;
  speedLabel: string | null;
  speedKey: string;
}

const CARD_VERSION = typeof __CARD_VERSION__ !== 'undefined' ? __CARD_VERSION__ : 'dev';
console.info(
  `%c HA-FRIENDLY-FRIGATE-VIEWER %c v${CARD_VERSION} `,
  'color: #fff; background: #1e2025; font-weight: 700; padding: 2px 6px; border-radius: 4px 0 0 4px;',
  'color: #121316; background: #8ab4f8; font-weight: 700; padding: 2px 6px; border-radius: 0 4px 4px 0;',
);

@customElement('ha-friendly-frigate-viewer_doorbell-card')
export class FrigateDoorbellCard extends LitElement {
  static styles = cardStyles;

  @property({ attribute: false }) hass!: HomeAssistant;
  @state() private _config!: FrigateDoorbellCardConfig;
  @state() private _instanceId: string | null = null;
  @state() private _events: FrigateEvent[] = [];
  @state() private _recordings: FrigateRecordingSegment[] = [];
  @state() private _activeDays: string[] = [];
  @state() private _selectedDate = ''; // YYYY-MM-DD (empty = recent / all)
  @state() private _scrollDateLabel: string | null = null;
  private _scrollDateIso: string | null = null;
  @state() private _selectedEvent: FrigateEvent | null = null;
  @state() private _selectedRecording: RecordingSlot | null = null;
  @state() private _viewMode: TimelineViewMode = 'list';
  @state() private _showFilters = false;
  @state() private _showSearch = false;
  @state() private _searchFocused = false;
  @state() private _searchInputValue = '';
  @state() private _searchQuery = '';
  @state() private _selectedLabel: string | null = null;
  @state() private _calendarOpen = false;
  @state() private _muted = true;
  @state() private _talking = false;
  @state() private _clipTimeLabel = '';
  @state() private _error: string | null = null;
  @state() private _aiStatus: Record<string, 'loading' | 'success' | 'error'> = {};
  @state() private _downloadStatus: 'idle' | 'loading' | 'success' | 'error' = 'idle';
  @state() private _webrtcConnected = false;
  @state() private _useMjpegFallback = false;
  @state() private _twoWaySupported = false;
  @state() private _loadingMore = false;
  @state() private _hasMoreEvents = true;
  @state() private _loadingNewer = false;
  @state() private _hasNewerEvents = false;
  @state() private _initialLoading = true;
  @state() private _isWide = false;
  @state() private _isZoomed = false;
  @state() private _clipPaused = false;
  private _clipCurrentTime = 0;
  private _clipDuration = 0;
  private _expectedClipDuration = 0;
  private _clipSeeking = false;
  @state() private _isFullscreen = false;
  @state() private _pseudoFullscreen = false;

  @query('#live-video') private _liveVideoEl?: HTMLVideoElement;
  @query('#clip-video') private _clipVideoEl?: HTMLVideoElement;
  @query('.clip-time') private _clipTimeEl?: HTMLElement;
  @query('.clip-range') private _clipRangeEl?: HTMLInputElement;
  @query('.search-input') private _searchInputEl?: HTMLInputElement;
  @query('.video-stage') private _videoStageEl?: HTMLElement;
  @query('.video-zoom-layer') private _zoomLayerEl?: HTMLElement;

  private _webrtc: WebRtcSession | null = null;
  private _hls: Hls | null = null;
  private _clipBlobUrl: string | null = null;
  private _unsubEvents: (() => Promise<void>) | null = null;
  private _initialized = false;
  private _aiCache = new Map<string, string>();
  private _exportedEventIds = new Set<string>();
  private _aiQueueRunning = false;
  private _lastDoorbellState = '';
  private _lastCameraState: HassEntity | undefined;
  private _filteredEvents: FrigateEvent[] = [];
  private _availableLabels: string[] = [...DEFAULT_LABELS];
  private _loadedUpperBound: number | null = null;
  private _feedTouchStartY: number | null = null;
  private _eventDisplayCache = new Map<string, PreparedEventDisplay>();
  private _displayCacheDayKey = '';
  private _lastRecordingsKey = '';
  private _liveStreamSeq = 0;
  private _clipLoadSeq = 0;
  private _lastGo2RtcInspectAt = 0;
  private _lastHandledDeepLinkEventId: string | null = null;
  private _eventRetryAttempt = 0;
  private _needsRetryOnVisible = false;
  private _subscribingEvents = false;

  private _errorTimer: number | null = null;
  private _retryTimer: number | null = null;
  private _clipIdleTimer: number | null = null;
  private _subRefreshTimer: number | null = null;
  private _webrtcFallbackTimer: number | null = null;
  private _searchDebounceTimer: number | null = null;
  private _managedTimers = new Set<number>();
  private _scrollRaf: number | null = null;
  private _zoomRaf: number | null = null;

  private _resizeObserver: ResizeObserver | null = null;
  private _zoomScale = 1;
  private _panX = 0;
  private _panY = 0;
  private _activePointers = new Map<number, { x: number; y: number }>();
  private _pinchStartDist = 0;
  private _pinchStartScale = 1;
  private _pinchLastMidX = 0;
  private _pinchLastMidY = 0;
  private _panStartX = 0;
  private _panStartY = 0;
  private _panOriginX = 0;
  private _panOriginY = 0;
  private _lastTapTime = 0;
  private _backgrounded = false;

  private _onBackgrounded = () => {
    if (this._backgrounded) return;
    this._backgrounded = true;
    this._talking = false;
    this._muted = true;
    if (this._clipVideoEl && !this._clipVideoEl.paused) {
      this._clipVideoEl.pause();
    }
    void this._teardownLiveStream();
  };

  private _onForegrounded = () => {
    const wasBackgrounded = this._backgrounded;
    if (document.visibilityState !== 'visible' || !this.isConnected) return;
    if (this.clientWidth === 0 && this.clientHeight === 0) return;
    this._backgrounded = false;
    if (!wasBackgrounded) {
      if (this._needsRetryOnVisible || this._error !== null) {
        void this._retryRecoverEvents();
      }
      return;
    }
    if (this._initialized && this._instanceId) {
      if (this._needsRetryOnVisible || this._error !== null) {
        void this._retryRecoverEvents();
      } else if (!this._hasNewerEvents) {
        void this._mergeLatestEvents();
      } else {
        void this._loadSummary();
      }
      void this._ensureEventSubscription();
      if (this._selectedEvent === null && this._selectedRecording === null) {
        void this._ensureLiveStream();
      }
    } else if (this._initialized) {
      void this._bootstrap();
    }
  };

  private _onOnline = () => {
    if (!this.isConnected || document.visibilityState !== 'visible') return;
    if (this._needsRetryOnVisible || this._error !== null || !this._instanceId) {
      void this._retryRecoverEvents();
    }
  };

  private _onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      this._onBackgrounded();
    } else if (document.visibilityState === 'visible') {
      this._onForegrounded();
    }
  };

  private _onFullscreenChange = () => {
    const fsEl =
      document.fullscreenElement ??
      (this.shadowRoot as DocumentOrShadowRoot | null)?.fullscreenElement;
    this._isFullscreen = Boolean(fsEl && (fsEl === this._videoStageEl || fsEl === this));
    if (!this._isFullscreen) {
      this._pseudoFullscreen = false;
    }
    const clamped = clampPan(
      this._panX,
      this._panY,
      this._zoomScale,
      this._videoStageEl?.clientWidth ?? 0,
      this._videoStageEl?.clientHeight ?? 0,
    );
    this._panX = clamped.x;
    this._panY = clamped.y;
    this._applyZoomTransform();
  };

  public static getConfigElement(): HTMLElement {
    return document.createElement('ha-friendly-frigate-viewer_doorbell-card-editor');
  }

  public static getStubConfig(hass?: HomeAssistant): FrigateDoorbellCardConfig {
    const firstCamera = hass
      ? Object.keys(hass.states).find((id) => id.startsWith('camera.')) ?? 'camera.front_door'
      : 'camera.front_door';

    return {
      type: 'custom:ha-friendly-frigate-viewer_doorbell-card',
      camera_entity: firstCamera,
      fill_height: true,
      live_player: 'webrtc',
      two_way_audio: true,
      talk_mode: 'toggle',
      default_muted: true,
      default_view: 'list',
      hide_label_with_sub_label: true,
      ai_provider: 'none',
      ai_prepopulate_limit: 10,
      clip_idle_return_seconds: 30,
      clip_pre_seconds: 5,
      clip_post_seconds: 5,
    };
  }

  public setConfig(config: FrigateDoorbellCardConfig): void {
    if (!config.camera_entity) {
      throw new Error('Please configure a camera_entity in the card setup.');
    }

    const prevConfig = this._config;
    const nextConfig: FrigateDoorbellCardConfig = {
      fill_height: true,
      live_player: 'webrtc',
      two_way_audio: true,
      talk_mode: 'toggle',
      default_muted: true,
      default_view: 'list',
      hide_label_with_sub_label: true,
      ai_provider: 'none',
      ai_prepopulate_limit: 10,
      max_events: 50,
      clip_idle_return_seconds: 30,
      clip_pre_seconds: 5,
      clip_post_seconds: 5,
      ...config,
    };

    const cameraChanged =
      this._initialized &&
      prevConfig !== undefined &&
      (prevConfig.camera_entity !== nextConfig.camera_entity ||
        prevConfig.frigate_camera_name !== nextConfig.frigate_camera_name ||
        prevConfig.frigate_instance_id !== nextConfig.frigate_instance_id);

    if (cameraChanged) {
      this._clearAllTimers();
      this._cancelScrollRaf();
      this._cancelZoomRaf();
      this._resetZoom();
      this._selectedEvent = null;
      this._selectedRecording = null;
      this._selectedDate = '';
      this._selectedLabel = null;
      this._scrollDateLabel = null;
      this._scrollDateIso = null;
      this._events = [];
      this._recordings = [];
      this._activeDays = [];
      this._aiCache.clear();
      this._exportedEventIds.clear();
      this._aiStatus = {};
      this._twoWaySupported = false;
      this._loadingNewer = false;
      this._hasNewerEvents = false;
      this._loadedUpperBound = null;
      this._feedTouchStartY = null;
      this._eventDisplayCache.clear();
      this._displayCacheDayKey = '';
      this._lastRecordingsKey = '';
      this._lastGo2RtcInspectAt = 0;
      this._searchInputValue = '';
      this._searchQuery = '';
      this._instanceId = null;
      this._initialLoading = true;
      this._initialized = false;
      this._lastCameraState = undefined;
      this._lastDoorbellState = '';
      void this._teardownLiveStream();
      this._teardownClipPlayer();
      if (this._unsubEvents) {
        void this._unsubEvents();
        this._unsubEvents = null;
      }
    }

    this._config = nextConfig;
    this._muted = this._config.default_muted ?? true;
    this._viewMode = this._config.default_view ?? 'list';
    if (this._config.aspect_ratio) {
      this.style.setProperty('--hffv-aspect', this._config.aspect_ratio);
    }
    if (this._config.fill_height === false) {
      this.style.setProperty('--hffv-card-height', DEFAULT_NON_FILL_HEIGHT);
    } else {
      this.style.removeProperty('--hffv-card-height');
    }

    // Hydrate cached events immediately for instant render (especially on cellular)
    if (this._events.length === 0) {
      try {
        const cachedEvents = localStorage.getItem(`hffv_events_${config.camera_entity}`);
        if (cachedEvents) {
          const parsed = JSON.parse(cachedEvents) as FrigateEvent[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            for (const ev of parsed) {
              if (ev._aiDescription) {
                this._aiCache.set(ev.id, ev._aiDescription);
              }
            }
            this._events = parsed;
            this._initialLoading = false;
          }
        }
        const cachedDays = localStorage.getItem(`hffv_days_${config.camera_entity}`);
        if (cachedDays) {
          const parsedDays = JSON.parse(cachedDays) as string[];
          if (Array.isArray(parsedDays)) {
            this._activeDays = parsedDays;
          }
        }
        if (
          this._config.two_way_audio !== false &&
          localStorage.getItem(`hffv_twoway_${config.camera_entity}`) === 'true'
        ) {
          this._twoWaySupported = true;
        }
      } catch {
        // Ignore storage errors
      }
    }
  }

  public getCardSize(): number {
    return 8;
  }

  private _checkDoorbellTransition(): void {
    if (!this._config?.doorbell_entity || !this.hass) return;
    const entityState = this.hass.states[this._config.doorbell_entity]?.state ?? '';
    if (this._lastDoorbellState && this._lastDoorbellState !== 'on' && entityState === 'on') {
      this._switchToLive();
    }
    this._lastDoorbellState = entityState;
  }

  protected shouldUpdate(changedProps: Map<string, unknown>): boolean {
    if (changedProps.size === 1 && changedProps.has('hass')) {
      if (!this._initialized) {
        return true;
      }
      this._checkDoorbellTransition();
      const currentCameraState = this.hass?.states[this._config?.camera_entity];
      if (currentCameraState === this._lastCameraState) {
        return false;
      }
      this._lastCameraState = currentCameraState;
    }
    return true;
  }

  protected willUpdate(changedProps: Map<string, unknown>): void {
    if (changedProps.has('hass') && this.hass && this._config) {
      this._lastCameraState = this.hass.states[this._config.camera_entity];
      this._checkDoorbellTransition();
    }

    if (changedProps.has('_events') || changedProps.has('_searchQuery')) {
      this._recomputeFilteredEvents();
    }

    if (changedProps.has('_events') || changedProps.has('_config')) {
      this._recomputeAvailableLabels();
    }
  }

  protected updated(changedProps: Map<string, unknown>): void {
    super.updated(changedProps);
    if (this.hass && this._config && !this._initialized) {
      this._initialized = true;
      void this._bootstrap();
    }
    if (
      (changedProps.has('_selectedEvent') || changedProps.has('_selectedRecording')) &&
      this._selectedEvent === null &&
      this._selectedRecording === null
    ) {
      void this._ensureLiveStream();
    }

    if (
      changedProps.has('_events') ||
      changedProps.has('_viewMode') ||
      changedProps.has('_searchQuery') ||
      changedProps.has('_selectedDate')
    ) {
      window.requestAnimationFrame(() => this._updateScrollDateLabel());
    }
  }

  public connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('visibilitychange', this._onVisibilityChange);
    window.addEventListener('pagehide', this._onBackgrounded);
    window.addEventListener('online', this._onOnline);
    document.addEventListener('fullscreenchange', this._onFullscreenChange);
    this._isWide = this.clientWidth >= WIDE_LAYOUT_BREAKPOINT_PX;
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        const w = rect?.width ?? this.clientWidth;
        const h = rect?.height ?? this.clientHeight;
        if (w === 0 && h === 0) {
          this._onBackgrounded();
          return;
        }
        if (this._backgrounded && document.visibilityState === 'visible') {
          this._onForegrounded();
        }
        const nextWide = w >= WIDE_LAYOUT_BREAKPOINT_PX;
        if (nextWide !== this._isWide) {
          this._isWide = nextWide;
        }
      });
      this._resizeObserver.observe(this);
    }
    if (this._initialized && this.hass && this._config) {
      this._backgrounded = false;
      const { eventId } = parseDeepLinkParams(window.location.search);
      if (eventId && eventId !== this._lastHandledDeepLinkEventId) {
        this._lastHandledDeepLinkEventId = eventId;
        void this._openDeepLinkEvent(eventId);
      } else {
        this._switchToLive();
        void this._ensureLiveStream();
      }
      if (!this._hasNewerEvents) {
        void this._mergeLatestEvents();
      }
    }
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    window.removeEventListener('pagehide', this._onBackgrounded);
    window.removeEventListener('online', this._onOnline);
    document.removeEventListener('fullscreenchange', this._onFullscreenChange);
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    this._clearAllTimers();
    this._cancelScrollRaf();
    this._cancelZoomRaf();
    this._resetZoom();
    this._selectedEvent = null;
    this._selectedRecording = null;
    void this._teardownLiveStream();
    this._teardownClipPlayer();
    if (this._unsubEvents) {
      void this._unsubEvents();
      this._unsubEvents = null;
    }
  }

  private _setManagedTimeout(fn: () => void, delayMs: number): number {
    const id = window.setTimeout(() => {
      this._managedTimers.delete(id);
      fn();
    }, delayMs);
    this._managedTimers.add(id);
    return id;
  }

  private _clearAllTimers(): void {
    this._clearError();
    this._clearClipIdleTimer();
    this._clearWebrtcFallbackTimer();
    if (this._retryTimer !== null) {
      window.clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    if (this._subRefreshTimer !== null) {
      window.clearTimeout(this._subRefreshTimer);
      this._subRefreshTimer = null;
    }
    if (this._searchDebounceTimer !== null) {
      window.clearTimeout(this._searchDebounceTimer);
      this._searchDebounceTimer = null;
    }
    for (const id of this._managedTimers) {
      window.clearTimeout(id);
    }
    this._managedTimers.clear();
  }

  private _cancelScrollRaf(): void {
    if (this._scrollRaf !== null) {
      window.cancelAnimationFrame(this._scrollRaf);
      this._scrollRaf = null;
    }
  }

  private _cancelZoomRaf(): void {
    if (this._zoomRaf !== null) {
      window.cancelAnimationFrame(this._zoomRaf);
      this._zoomRaf = null;
    }
  }

  private _getCameraName(): string {
    return (
      this._config.frigate_camera_name ||
      inferFrigateCameraName(this._config.camera_entity, this.hass)
    );
  }

  private _getEventDisplay(ev: FrigateEvent, todayIso: string, now: Date): PreparedEventDisplay {
    if (this._displayCacheDayKey !== todayIso) {
      this._eventDisplayCache.clear();
      this._displayCacheDayKey = todayIso;
    }
    const rawAiText = ev.data?.description ?? ev._aiDescription ?? '';
    const subLabel = ev.sub_label ?? '';
    const licensePlate = getEventLicensePlate(ev);
    const aiText = formatEventDescription(rawAiText, licensePlate);
    const instanceId = this._instanceId ?? '';
    const speedVal = ev.data?.average_estimated_speed ?? null;
    const lengthUnit = this.hass?.config?.unit_system?.length ?? '';
    const speedKey = `${speedVal ?? ''}|${lengthUnit}`;
    const cached = this._eventDisplayCache.get(ev.id);
    if (
      cached &&
      cached.startTime === ev.start_time &&
      cached.endTime === (ev.end_time ?? null) &&
      cached.aiText === aiText &&
      cached.subLabel === subLabel &&
      cached.licensePlate === licensePlate &&
      cached.instanceId === instanceId &&
      cached.speedKey === speedKey
    ) {
      return cached;
    }
    const entry: PreparedEventDisplay = {
      dateIso: toLocalIsoDate(ev.start_time),
      dayHeader: formatDayHeader(ev.start_time, now),
      shortTime: formatShortTime(ev.start_time),
      durationLabel: this._formatDuration(ev),
      thumbUrl: instanceId ? getEventThumbnailUrl(this.hass, instanceId, ev.id) : '',
      searchText: [ev.label, subLabel, licensePlate ?? '', aiText, ev.zones.join(' ')]
        .join(' ')
        .toLowerCase(),
      startTime: ev.start_time,
      endTime: ev.end_time ?? null,
      aiText,
      subLabel,
      licensePlate,
      instanceId,
      speedLabel: formatEventSpeed(speedVal, lengthUnit),
      speedKey,
    };
    this._eventDisplayCache.set(ev.id, entry);
    return entry;
  }

  private _setSearchInput(value: string, immediate = false): void {
    this._searchInputValue = value;
    if (this._searchDebounceTimer !== null) {
      window.clearTimeout(this._searchDebounceTimer);
      this._searchDebounceTimer = null;
    }
    if (immediate || !value) {
      this._searchQuery = value;
      return;
    }
    this._searchDebounceTimer = window.setTimeout(() => {
      this._searchDebounceTimer = null;
      this._searchQuery = this._searchInputValue;
    }, SEARCH_DEBOUNCE_MS);
  }

  private _recomputeFilteredEvents(): void {
    const q = this._searchQuery.trim().toLowerCase();
    if (!q) {
      this._filteredEvents = this._events;
      return;
    }
    const now = new Date();
    const todayIso = toLocalIsoDate(now.getTime() / 1000);
    this._filteredEvents = this._events.filter((ev) =>
      this._getEventDisplay(ev, todayIso, now).searchText.includes(q),
    );
  }

  private _recomputeAvailableLabels(): void {
    const configured = this._config?.labels_filter;
    if (configured && configured.length > 0) {
      this._availableLabels = Array.from(new Set(configured));
      return;
    }
    const seen = new Set<string>(DEFAULT_LABELS);
    const dynamic: string[] = [];
    for (const ev of this._events) {
      if (ev.label && !seen.has(ev.label)) {
        seen.add(ev.label);
        dynamic.push(ev.label);
      }
    }
    this._availableLabels = [...DEFAULT_LABELS, ...dynamic];
  }

  private async _openDeepLinkEvent(eventId: string): Promise<void> {
    if (!this._instanceId) return;
    const cameraName = this._getCameraName();
    let target = this._events.find((ev) => ev.id === eventId) ?? null;

    if (!target) {
      const fetched = await fetchFrigateEventById(this.hass, this._instanceId, eventId);
      if (fetched && (!fetched.camera || fetched.camera === cameraName)) {
        target = fetched;
      }
    }

    if (!this.isConnected) return;

    if (!target || !target.has_clip) {
      this._switchToLive();
      void this._ensureLiveStream();
      if (target && !target.has_clip) {
        this._error = 'Event clip is not available.';
        this._setManagedTimeout(() => {
          if (this._error === 'Event clip is not available.') {
            this._error = null;
          }
        }, AI_STATUS_RESET_MS);
      }
      return;
    }

    await this._selectEvent(target);
  }

  private async _bootstrap(): Promise<void> {
    this._error = null;

    // Support deep-link query params from notifications (?live=1 or ?event=<event_id>)
    const { live, eventId } = parseDeepLinkParams(window.location.search);
    if (live && !eventId) {
      this._selectedEvent = null;
      this._selectedRecording = null;
      this._muted = false;
    }

    let cachedInstanceId: string | null = null;
    try {
      cachedInstanceId = localStorage.getItem(`hffv_instance_${this._config.camera_entity}`);
    } catch {
      // Ignore storage errors
    }

    const instanceId =
      this._config.frigate_instance_id ||
      cachedInstanceId ||
      (await discoverFrigateInstanceId(this.hass, this._config.camera_entity));

    if (!instanceId) {
      this._error = 'No Frigate integration instance found in Home Assistant.';
      return;
    }

    if (!this._config.frigate_instance_id && instanceId !== cachedInstanceId) {
      try {
        localStorage.setItem(`hffv_instance_${this._config.camera_entity}`, instanceId);
      } catch {
        // Ignore storage errors
      }
    }

    this._instanceId = instanceId;
    if (eventId) {
      this._lastHandledDeepLinkEventId = eventId;
      await Promise.all([this._loadEvents(), this._loadSummary()]);
      await this._openDeepLinkEvent(eventId);
    } else {
      await Promise.all([this._loadEvents(), this._loadSummary(), this._ensureLiveStream()]);
    }

    await this._ensureEventSubscription();
  }

  private async _ensureEventSubscription(): Promise<void> {
    if (!this._instanceId || this._unsubEvents || this._subscribingEvents || !this.isConnected) {
      return;
    }
    this._subscribingEvents = true;
    try {
      const unsub = await subscribeFrigateEvents(this.hass, this._instanceId, (msg) => {
        this._handleSubscriptionMessage(msg);
      });
      if (!this.isConnected) {
        void unsub();
      } else {
        this._unsubEvents = unsub;
      }
    } catch {
      // Real-time subscription is optional; retried automatically after recovery
    } finally {
      this._subscribingEvents = false;
    }
  }

  private _scheduleEventsRetry(preservePagination: boolean): void {
    if (this._retryTimer !== null || !this.isConnected) return;
    if (document.visibilityState !== 'visible') {
      this._needsRetryOnVisible = true;
      return;
    }
    const delayMs = computeRetryDelayMs(this._eventRetryAttempt);
    this._eventRetryAttempt += 1;
    this._retryTimer = window.setTimeout(() => {
      this._retryTimer = null;
      if (!this.isConnected) return;
      if (document.visibilityState !== 'visible') {
        this._needsRetryOnVisible = true;
        return;
      }
      void this._loadEvents(preservePagination);
    }, delayMs);
  }

  private async _retryRecoverEvents(): Promise<void> {
    if (this._retryTimer !== null) {
      window.clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    this._needsRetryOnVisible = false;
    this._eventRetryAttempt = 0;

    if (!this._config.frigate_instance_id) {
      const freshInstance = await discoverFrigateInstanceId(this.hass, this._config.camera_entity);
      if (freshInstance && freshInstance !== this._instanceId) {
        this._instanceId = freshInstance;
        try {
          localStorage.setItem(`hffv_instance_${this._config.camera_entity}`, freshInstance);
        } catch {
          // Ignore storage errors
        }
        if (this._unsubEvents) {
          void this._unsubEvents();
          this._unsubEvents = null;
        }
      }
    }

    if (!this._instanceId) {
      await this._bootstrap();
      return;
    }

    await Promise.all([this._loadEvents(false), this._loadSummary(true)]);
    void this._ensureEventSubscription();
  }

  private _handleSubscriptionMessage(msg: unknown): void {
    const parsed = parseEventSubscriptionPayload(msg);
    if (parsed) {
      const cameraName = this._getCameraName();
      if (parsed.camera && parsed.camera !== cameraName) {
        return;
      }
      if (parsed.type === 'update' && parsed.id) {
        const existing = this._events.find((ev) => ev.id === parsed.id);
        if (
          existing &&
          (parsed.hasClip === undefined || parsed.hasClip === existing.has_clip) &&
          (parsed.subLabel === undefined || parsed.subLabel === (existing.sub_label ?? null)) &&
          (parsed.description === undefined || parsed.description === existing.data?.description) &&
          (parsed.recognizedLicensePlate === undefined ||
            parsed.recognizedLicensePlate === getEventLicensePlate(existing)) &&
          parsed.endTime === null
        ) {
          return;
        }
      }
    }

    if (this._subRefreshTimer !== null) {
      window.clearTimeout(this._subRefreshTimer);
    }
    this._subRefreshTimer = window.setTimeout(() => {
      this._subRefreshTimer = null;
      if (this.isConnected && document.visibilityState === 'visible') {
        if (!this._hasNewerEvents) {
          void this._mergeLatestEvents();
          void this._loadSummary(true);
        } else {
          void this._loadSummary(true);
        }
      }
    }, SUBSCRIPTION_DEBOUNCE_MS);
  }

  private async _loadSummary(forceRefresh = false): Promise<void> {
    if (!this._instanceId) return;
    try {
      const summary = await fetchFrigateEventsSummary(
        this.hass,
        this._instanceId,
        this.hass.config?.time_zone,
        forceRefresh,
      );
      const cameraName = this._getCameraName();
      const hasCameraField = summary.some((d) => typeof d.camera === 'string');
      const filteredSummary = hasCameraField
        ? summary.filter((d) => d.camera === cameraName)
        : summary;

      this._activeDays = Array.from(
        new Set(
          filteredSummary
            .filter((d) => (d.count ?? d.events ?? 0) > 0)
            .map((d) => d.day),
        ),
      );
      try {
        localStorage.setItem(
          `hffv_days_${this._config.camera_entity}`,
          JSON.stringify(this._activeDays),
        );
      } catch {
        // Ignore storage errors
      }
    } catch {
      // Ignore summary errors
    }
  }

  private _clearError(): void {
    if (this._errorTimer !== null) {
      window.clearTimeout(this._errorTimer);
      this._errorTimer = null;
    }
    if (this._error !== null) {
      this._error = null;
    }
  }

  private _scheduleError(msg: string, delayMs = ERROR_DISPLAY_DELAY_MS): void {
    if (this._errorTimer !== null) return;
    this._errorTimer = window.setTimeout(() => {
      this._errorTimer = null;
      this._error = msg;
    }, delayMs);
  }

  private _persistEventsCache(): void {
    if (this._selectedDate || this._selectedLabel || this._hasNewerEvents) return;
    try {
      const key = `hffv_events_${this._config.camera_entity}`;
      const serialized = JSON.stringify(this._events.slice(0, LOCAL_EVENTS_CACHE_LIMIT));
      if (localStorage.getItem(key) !== serialized) {
        localStorage.setItem(key, serialized);
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  private async _loadRecordingsForLoadedRange(force = false): Promise<void> {
    if (!this._instanceId || this._viewMode !== 'timeline') return;
    const cameraName = this._getCameraName();
    const nowSec = Math.floor(Date.now() / 1000);
    const { after, before } = computeRecordingWindowForEvents(
      this._events,
      this._selectedDate,
      nowSec,
    );
    const key = `${this._instanceId}|${cameraName}|${Math.floor(after / 60)}|${Math.floor(before / 60)}`;
    if (!force && key === this._lastRecordingsKey) return;
    this._lastRecordingsKey = key;

    try {
      const recordings = await fetchFrigateRecordings(
        this.hass,
        this._instanceId,
        cameraName,
        after,
        before,
      );
      if (this._instanceId && this._getCameraName() === cameraName) {
        this._recordings = recordings;
      }
    } catch {
      if (this._lastRecordingsKey === key) {
        this._lastRecordingsKey = '';
      }
    }
  }

  private async _loadEvents(preservePagination = false): Promise<void> {
    if (!this._instanceId) return;
    const cameraName = this._getCameraName();

    let after: number | undefined;
    let before: number | undefined;
    if (this._selectedDate) {
      const start = new Date(`${this._selectedDate}T00:00:00`);
      after = Math.floor(start.getTime() / 1000);
      before = after + 86400;
    }

    const labels = this._selectedLabel
      ? [this._selectedLabel]
      : this._config.labels_filter;
    const limit = this._config.max_events ?? 50;

    try {
      const events = await fetchFrigateEvents(this.hass, {
        instanceId: this._instanceId,
        camera: cameraName,
        after,
        before,
        labels,
        limit,
      });

      for (const ev of events) {
        const cached = this._aiCache.get(ev.id);
        if (cached) ev._aiDescription = cached;
      }

      if (preservePagination && !this._selectedDate && this._events.length > limit) {
        this._events = mergeLatestEvents(this._events, events);
      } else {
        this._events = events;
        this._hasMoreEvents = events.length >= limit;
        if (!preservePagination) {
          this._loadingNewer = false;
          this._hasNewerEvents = false;
          this._loadedUpperBound = null;
          this._lastRecordingsKey = '';
          this._eventDisplayCache.clear();
        }
      }
      this._initialLoading = false;
      this._eventRetryAttempt = 0;
      this._needsRetryOnVisible = false;
      if (this._retryTimer !== null) {
        window.clearTimeout(this._retryTimer);
        this._retryTimer = null;
      }
      this._clearError();
      this._persistEventsCache();
      void this._ensureEventSubscription();
      void this._prepopulateAiDescriptions();
      void this._loadRecordingsForLoadedRange();
    } catch (err) {
      this._initialLoading = false;
      const msg =
        (err as { message?: string })?.message ??
        (typeof err === 'string' ? err : JSON.stringify(err));
      this._scheduleError(`Failed to load Frigate events: ${msg}`, ERROR_DISPLAY_DELAY_MS);
      if (this._eventRetryAttempt >= 2 && !this._config.frigate_instance_id) {
        void discoverFrigateInstanceId(this.hass, this._config.camera_entity).then((fresh) => {
          if (fresh && fresh !== this._instanceId) {
            this._instanceId = fresh;
            try {
              localStorage.setItem(`hffv_instance_${this._config.camera_entity}`, fresh);
            } catch {
              // Ignore storage errors
            }
          }
        });
      }
      this._scheduleEventsRetry(preservePagination);
    }
  }

  private _mergeLatestEvents(): Promise<void> {
    return this._loadEvents(true);
  }

  private async _loadMoreEvents(): Promise<void> {
    if (!this._instanceId || this._loadingMore || !this._hasMoreEvents || this._events.length === 0) {
      return;
    }

    this._loadingMore = true;
    const cameraName = this._getCameraName();
    const oldest = this._events[this._events.length - 1].start_time;
    const limit = this._config.max_events ?? 50;
    const labels = this._selectedLabel
      ? [this._selectedLabel]
      : this._config.labels_filter;

    try {
      const older = await fetchFrigateEvents(this.hass, {
        instanceId: this._instanceId,
        camera: cameraName,
        before: Math.floor(oldest) - 1,
        labels,
        limit,
      });

      const seen = new Set(this._events.map((e) => e.id));
      const uniqueOlder = older.filter((e) => !seen.has(e.id));
      for (const ev of uniqueOlder) {
        const cached = this._aiCache.get(ev.id);
        if (cached) ev._aiDescription = cached;
      }

      if (uniqueOlder.length > 0) {
        this._events = [...this._events, ...uniqueOlder];
        void this._prepopulateAiDescriptions();
        void this._loadRecordingsForLoadedRange();
      }
      this._hasMoreEvents = older.length >= limit;
    } catch {
      this._hasMoreEvents = false;
    } finally {
      this._loadingMore = false;
    }
  }

  private _findFeedEventElement(id: string | undefined): HTMLElement | null {
    if (!id) return null;
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id;
    if (this._viewMode === 'timeline') {
      const tl = this.shadowRoot?.querySelector('hffv-timeline-view');
      return (tl?.shadowRoot?.querySelector(`.timeline-row[data-event-id="${escaped}"]`) ??
        null) as HTMLElement | null;
    }
    return (this.shadowRoot?.querySelector(`.feed-scroll .event-card[data-event-id="${escaped}"]`) ??
      null) as HTMLElement | null;
  }

  private async _loadNewerEvents(): Promise<void> {
    if (
      !this._instanceId ||
      this._loadingNewer ||
      !this._hasNewerEvents ||
      this._events.length === 0
    ) {
      return;
    }

    this._loadingNewer = true;
    const cameraName = this._getCameraName();
    const limit = this._config.max_events ?? 50;
    const labels = this._selectedLabel
      ? [this._selectedLabel]
      : this._config.labels_filter;
    const nowSec = Math.floor(Date.now() / 1000);

    let windowAfter = Math.floor(
      Math.max(this._loadedUpperBound ?? 0, this._events[0].start_time),
    );
    if (windowAfter >= nowSec) {
      this._hasNewerEvents = false;
      this._loadedUpperBound = null;
      this._loadingNewer = false;
      return;
    }

    try {
      let bestBatch: FrigateEvent[] = [];
      let bestEnd = windowAfter;
      let reachedPresent = false;

      // Advance forward over empty windows (up to 4 jumps) using activeDays to stay contiguous
      for (let step = 0; step < 4; step++) {
        const windowEnd = computeNextNewerWindowEnd(windowAfter, this._activeDays, nowSec);
        const fetched = await fetchFrigateEvents(this.hass, {
          instanceId: this._instanceId,
          camera: cameraName,
          after: windowAfter,
          before: windowEnd,
          labels,
          limit,
        });

        if (fetched.length === 0) {
          this._loadedUpperBound = windowEnd;
          if (windowEnd >= nowSec) {
            reachedPresent = true;
            break;
          }
          windowAfter = windowEnd + 1;
          continue;
        }

        bestBatch = fetched;
        bestEnd = windowEnd;

        // If Frigate capped at `limit`, binary-shrink upper bound so older events in the burst aren't skipped
        if (fetched.length >= limit && windowEnd - windowAfter > 60) {
          let lo = windowAfter;
          let hi = windowEnd;
          for (let iter = 0; iter < 4 && hi - lo > 60; iter++) {
            const mid = Math.floor((lo + hi) / 2);
            const probe = await fetchFrigateEvents(this.hass, {
              instanceId: this._instanceId,
              camera: cameraName,
              after: lo,
              before: mid,
              labels,
              limit,
            });
            if (probe.length === 0) {
              lo = mid + 1;
            } else if (probe.length < limit) {
              bestBatch = probe;
              bestEnd = mid;
              break;
            } else {
              bestBatch = probe;
              bestEnd = mid;
              hi = mid;
            }
          }
        }
        break;
      }

      if (reachedPresent) {
        this._hasNewerEvents = false;
        this._loadedUpperBound = null;
        this._loadingNewer = false;
        this._persistEventsCache();
        return;
      }

      if (bestBatch.length === 0) {
        // Still bounded < nowSec after empty jumps; leave _hasNewerEvents true for next scroll
        this._loadingNewer = false;
        return;
      }

      for (const ev of bestBatch) {
        const cached = this._aiCache.get(ev.id);
        if (cached) ev._aiDescription = cached;
      }

      const prevCount = this._events.length;
      const merged = prependNewerEvents(this._events, bestBatch);
      const feedEl = this.shadowRoot?.querySelector('.feed-scroll') as HTMLElement | null;
      const anchorId = this._events[0]?.id;
      const prevAnchorEl = this._findFeedEventElement(anchorId);
      const prevAnchorTop = prevAnchorEl ? prevAnchorEl.getBoundingClientRect().top : null;
      const prevScrollHeight = feedEl?.scrollHeight ?? 0;
      const prevScrollTop = feedEl?.scrollTop ?? 0;

      this._loadedUpperBound = bestEnd;
      if (bestEnd >= nowSec) {
        this._hasNewerEvents = false;
        this._loadedUpperBound = null;
      }
      this._loadingNewer = false;
      if (merged.length > prevCount) {
        this._events = merged;
      }

      await this.updateComplete;
      if (this._viewMode === 'timeline') {
        const tl = this.shadowRoot?.querySelector('hffv-timeline-view') as
          | (HTMLElement & { updateComplete?: Promise<unknown> })
          | null;
        await tl?.updateComplete;
      }

      if (feedEl && merged.length > prevCount) {
        const nextAnchorEl = this._findFeedEventElement(anchorId);
        if (nextAnchorEl && prevAnchorTop !== null) {
          feedEl.scrollTop += nextAnchorEl.getBoundingClientRect().top - prevAnchorTop;
        } else {
          const delta = feedEl.scrollHeight - prevScrollHeight;
          if (delta > 0) {
            feedEl.scrollTop = prevScrollTop + delta;
          }
        }
        this._updateScrollDateLabel(feedEl);
      }

      void this._prepopulateAiDescriptions();
      void this._loadRecordingsForLoadedRange();
      if (!this._hasNewerEvents) {
        this._persistEventsCache();
      }
    } catch {
      // Allow retrying on subsequent upward scroll
    } finally {
      this._loadingNewer = false;
    }
  }

  private _onFeedScroll(e: Event): void {
    const el = e.currentTarget as HTMLElement;
    if (this._scrollRaf === null) {
      this._scrollRaf = window.requestAnimationFrame(() => {
        this._scrollRaf = null;
        this._updateScrollDateLabel(el);
      });
    }
    if (el.scrollTop <= INFINITE_SCROLL_THRESHOLD_PX && this._hasNewerEvents) {
      void this._loadNewerEvents();
    }
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - INFINITE_SCROLL_THRESHOLD_PX) {
      void this._loadMoreEvents();
    }
  }

  private _onFeedWheel(e: WheelEvent): void {
    if (e.deltaY < 0 && this._hasNewerEvents && !this._loadingNewer) {
      const el = e.currentTarget as HTMLElement;
      if (el.scrollTop <= 2) {
        void this._loadNewerEvents();
      }
    }
  }

  private _onFeedTouchStart(e: TouchEvent): void {
    const el = e.currentTarget as HTMLElement;
    if (e.touches.length === 1 && el.scrollTop <= 2 && this._hasNewerEvents) {
      this._feedTouchStartY = e.touches[0].clientY;
    } else {
      this._feedTouchStartY = null;
    }
  }

  private _onFeedTouchMove(e: TouchEvent): void {
    if (this._feedTouchStartY === null || e.touches.length !== 1 || !this._hasNewerEvents) {
      return;
    }
    const deltaY = e.touches[0].clientY - this._feedTouchStartY;
    if (deltaY > 24 && !this._loadingNewer) {
      this._feedTouchStartY = null;
      void this._loadNewerEvents();
    }
  }

  private _onFeedTouchEnd(): void {
    this._feedTouchStartY = null;
  }

  private _updateScrollDateLabel(feedEl?: HTMLElement): void {
    const container =
      feedEl ?? (this.shadowRoot?.querySelector('.feed-scroll') as HTMLElement | null);
    if (!container) return;

    const containerTop = container.getBoundingClientRect().top;
    const rows: NodeListOf<Element> | Element[] =
      this._viewMode === 'timeline'
        ? (this.shadowRoot
            ?.querySelector('hffv-timeline-view')
            ?.shadowRoot?.querySelectorAll('.timeline-row[data-day]') ?? [])
        : container.querySelectorAll('.event-card[data-day]');

    let topDay: string | null = null;
    let topIso: string | null = null;
    const startIdx = findFirstVisibleIndex(
      rows.length,
      (i) => rows[i].getBoundingClientRect().bottom > containerTop,
    );
    if (startIdx >= 0) {
      for (let i = startIdx; i < rows.length; i++) {
        const rect = rows[i].getBoundingClientRect();
        if (rect.height === 0) continue;
        if (rect.bottom > containerTop) {
          topDay = rows[i].getAttribute('data-day');
          topIso = rows[i].getAttribute('data-date-iso');
          break;
        }
      }
    }

    this._scrollDateIso = topIso;
    if (topDay !== this._scrollDateLabel) {
      this._scrollDateLabel = topDay;
    }
  }

  private async _jumpToDate(dateIso: string): Promise<void> {
    this._calendarOpen = false;
    this._selectedDate = '';

    const findTargetEl = (): HTMLElement | null => {
      if (this._viewMode === 'timeline') {
        const tl = this.shadowRoot?.querySelector('hffv-timeline-view');
        return (tl?.shadowRoot?.querySelector(
          `.timeline-row[data-date-iso="${dateIso}"]`,
        ) ?? null) as HTMLElement | null;
      }
      return (this.shadowRoot?.querySelector(
        `.feed-scroll .day-header[data-date-iso="${dateIso}"], .feed-scroll .event-card[data-date-iso="${dateIso}"]`,
      ) ?? null) as HTMLElement | null;
    };

    let targetEl = findTargetEl();
    if (!targetEl && this._instanceId) {
      const cameraName = this._getCameraName();
      const endOfDay = Math.floor(new Date(`${dateIso}T23:59:59`).getTime() / 1000);
      const labels = this._selectedLabel
        ? [this._selectedLabel]
        : this._config.labels_filter;
      const limit = this._config.max_events ?? 50;

      try {
        const fetched = await fetchFrigateEvents(this.hass, {
          instanceId: this._instanceId,
          camera: cameraName,
          before: endOfDay,
          labels,
          limit,
        });
        for (const ev of fetched) {
          const cached = this._aiCache.get(ev.id);
          if (cached) ev._aiDescription = cached;
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const isAtToday = dateIso >= toLocalIsoDate(nowSec);
        this._events = fetched;
        this._hasMoreEvents = fetched.length >= limit;
        this._loadingNewer = false;
        this._hasNewerEvents = !isAtToday && fetched.length > 0;
        this._loadedUpperBound = this._hasNewerEvents ? endOfDay : null;
        await this.updateComplete;
        if (this._viewMode === 'timeline') {
          const tl = this.shadowRoot?.querySelector('hffv-timeline-view') as
            | (HTMLElement & { updateComplete?: Promise<unknown> })
            | null;
          await tl?.updateComplete;
        }
        targetEl = findTargetEl();
      } catch {
        // Ignore fetch errors during jump
      }
    }

    const feedEl = this.shadowRoot?.querySelector('.feed-scroll') as HTMLElement | null;
    if (feedEl && targetEl) {
      const feedRect = feedEl.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      feedEl.scrollTop += targetRect.top - feedRect.top;
      this._updateScrollDateLabel(feedEl);
    } else if (feedEl) {
      feedEl.scrollTop = 0;
      this._scrollDateIso = dateIso;
      this._scrollDateLabel = formatDayHeader(
        Math.floor(new Date(`${dateIso}T12:00:00`).getTime() / 1000),
      );
    }

    // Preload one contiguous batch of newer events above the selected date so scrolling up works immediately
    if (this._hasNewerEvents && this._events.length > 0) {
      await this._loadNewerEvents();
    }
    void this._loadRecordingsForLoadedRange();
  }

  /**
   * Pre-populate AI descriptions: uses Frigate's built-in GenAI description if present,
   * otherwise dispatches missing events to the configured HA AI provider in the background.
   */
  private async _prepopulateAiDescriptions(): Promise<void> {
    const provider = this._config.ai_provider ?? 'none';
    if (provider === 'none' || provider === 'frigate_genai' || this._aiQueueRunning) {
      return;
    }

    const limit = this._config.ai_prepopulate_limit ?? 10;
    const candidates = this._events
      .slice(0, limit)
      .filter((ev) => !ev.data?.description && !ev._aiDescription && !this._aiCache.has(ev.id));

    if (candidates.length === 0) return;

    this._aiQueueRunning = true;
    try {
      for (const ev of candidates) {
        if (!this.isConnected) break;
        const desc = await describeEventWithAi(
          this.hass,
          ev,
          provider,
          this._config.ai_entity,
          this._config.ai_prompt,
        );
        if (desc) {
          this._aiCache.set(ev.id, desc);
          ev._aiDescription = desc;
          this._persistEventsCache();
          this.requestUpdate();
        }
      }
    } finally {
      this._aiQueueRunning = false;
    }
  }

  private _clearWebrtcFallbackTimer(): void {
    if (this._webrtcFallbackTimer !== null) {
      window.clearTimeout(this._webrtcFallbackTimer);
      this._webrtcFallbackTimer = null;
    }
  }

  private _scheduleWebrtcFallback(): void {
    this._clearWebrtcFallbackTimer();
    this._webrtcFallbackTimer = window.setTimeout(() => {
      this._webrtcFallbackTimer = null;
      if (!this._webrtcConnected && this.isConnected) {
        this._useMjpegFallback = true;
      }
    }, WEBRTC_FALLBACK_TIMEOUT_MS);
  }

  private async _closeActiveWebRtcSession(): Promise<void> {
    this._clearWebrtcFallbackTimer();
    this._useMjpegFallback = false;
    if (this._webrtc) {
      await this._webrtc.close();
      this._webrtc = null;
    }
    if (this._liveVideoEl) {
      this._liveVideoEl.srcObject = null;
    }
    this._webrtcConnected = false;
    this._twoWaySupported = false;
    this._talking = false;
  }

  private async _ensureLiveStream(): Promise<void> {
    if (
      this._backgrounded ||
      document.visibilityState === 'hidden' ||
      this._selectedEvent ||
      this._selectedRecording ||
      !this._liveVideoEl ||
      this._config.live_player === 'ha_stream'
    ) {
      return;
    }
    const seq = ++this._liveStreamSeq;
    await this._closeActiveWebRtcSession();
    if (
      seq !== this._liveStreamSeq ||
      this._backgrounded ||
      document.hidden ||
      this._selectedEvent ||
      this._selectedRecording ||
      !this._liveVideoEl ||
      !this.isConnected
    ) {
      return;
    }
    this._webrtcConnected = false;
    this._useMjpegFallback = false;
    this._scheduleWebrtcFallback();

    try {
      const cameraName = this._getCameraName();
      let streamName = cameraName;
      let verifiedTwoWay: boolean | undefined;

      const cacheKey = this._instanceId
        ? `hffv_go2rtc_${this._instanceId}_${cameraName}`
        : '';
      if (this._instanceId && !this._config.go2rtc_url) {
        try {
          const raw = localStorage.getItem(cacheKey);
          if (raw) {
            const cached = JSON.parse(raw) as {
              streamName: string;
              supportsTwoWayAudio: boolean;
            };
            streamName = cached.streamName;
            verifiedTwoWay = cached.supportsTwoWayAudio;
          }
        } catch {
          // Ignore storage errors
        }

        if (verifiedTwoWay === undefined) {
          const info = await inspectGo2RtcTwoWayAudio(this.hass, this._instanceId, cameraName);
          if (seq !== this._liveStreamSeq || !this.isConnected) return;
          this._lastGo2RtcInspectAt = Date.now();
          streamName = info.streamName;
          verifiedTwoWay = info.supportsTwoWayAudio;
          try {
            localStorage.setItem(cacheKey, JSON.stringify(info));
          } catch {
            // Ignore storage errors
          }
        } else {
          const nowMs = Date.now();
          if (nowMs - this._lastGo2RtcInspectAt > GO2RTC_REFRESH_TTL_MS) {
            this._lastGo2RtcInspectAt = nowMs;
            // Refresh go2rtc stream capabilities in background without delaying WebRTC startup
            void inspectGo2RtcTwoWayAudio(this.hass, this._instanceId, cameraName).then((info) => {
              try {
                localStorage.setItem(cacheKey, JSON.stringify(info));
                localStorage.setItem(
                  `hffv_twoway_${this._config.camera_entity}`,
                  String(info.supportsTwoWayAudio),
                );
              } catch {
                // Ignore storage errors
              }
              if (
                seq === this._liveStreamSeq &&
                this.isConnected &&
                this._twoWaySupported !== info.supportsTwoWayAudio
              ) {
                this._twoWaySupported = info.supportsTwoWayAudio;
              }
            });
          }
        }
      }

      if (verifiedTwoWay !== undefined && this._config.two_way_audio !== false) {
        this._twoWaySupported = verifiedTwoWay;
      } else {
        this._twoWaySupported = false;
      }

      const session = await startWebRtcStream(
        this.hass,
        this._config.camera_entity,
        this._liveVideoEl,
        this._config.two_way_audio ?? true,
        (supported) => {
          if (seq !== this._liveStreamSeq) return;
          this._twoWaySupported = supported;
          try {
            localStorage.setItem(
              `hffv_twoway_${this._config.camera_entity}`,
              String(supported),
            );
          } catch {
            // Ignore storage errors
          }
        },
        this._config.go2rtc_url,
        streamName,
        this._instanceId,
        verifiedTwoWay,
        this._config.ice_servers,
      );
      if (
        seq !== this._liveStreamSeq ||
        this._backgrounded ||
        this._selectedEvent ||
        this._selectedRecording ||
        !this.isConnected
      ) {
        await session.close();
        return;
      }
      this._webrtc = session;
      this._liveVideoEl.onloadeddata = () => {
        if (seq !== this._liveStreamSeq) return;
        this._webrtcConnected = true;
        this._clearWebrtcFallbackTimer();
        this._useMjpegFallback = false;
      };
    } catch (err) {
      if (seq !== this._liveStreamSeq) return;
      this._webrtcConnected = false;
      this._twoWaySupported = false;
      this._clearWebrtcFallbackTimer();
      this._useMjpegFallback = true;
      console.warn('[ha-friendly-frigate-viewer] WebRTC stream unavailable, using fallback:', err);
    }
  }

  private async _teardownLiveStream(): Promise<void> {
    this._liveStreamSeq += 1;
    await this._closeActiveWebRtcSession();
  }

  private _clearClipIdleTimer(): void {
    if (this._clipIdleTimer !== null) {
      window.clearTimeout(this._clipIdleTimer);
      this._clipIdleTimer = null;
    }
  }

  private _scheduleClipIdleReturn(): void {
    this._clearClipIdleTimer();
    const delaySec = this._config?.clip_idle_return_seconds ?? 30;
    if (delaySec <= 0) return;
    if (this._selectedEvent === null && this._selectedRecording === null) return;
    this._clipIdleTimer = window.setTimeout(() => {
      this._clipIdleTimer = null;
      if (this._selectedEvent !== null || this._selectedRecording !== null) {
        this._switchToLive();
      }
    }, delaySec * 1000);
  }

  private _syncClipControlsDom(currentTime: number, duration: number): void {
    const safeCurrent = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0;
    const safeDuration = resolveClipDisplayDuration(duration, this._expectedClipDuration);
    this._clipCurrentTime = safeCurrent;
    this._clipDuration = safeDuration;

    if (this._clipTimeEl) {
      this._clipTimeEl.textContent = `${formatClipClock(safeCurrent)} / ${formatClipClock(safeDuration)}`;
    }
    if (this._clipRangeEl) {
      const maxStr = String(safeDuration > 0 ? safeDuration : 1);
      if (this._clipRangeEl.max !== maxStr) {
        this._clipRangeEl.max = maxStr;
      }
      if (!this._clipSeeking) {
        this._clipRangeEl.value = String(safeCurrent);
      }
    }
  }

  private _destroyClipResources(): void {
    this._clearClipIdleTimer();
    if (this._hls) {
      this._hls.destroy();
      this._hls = null;
    }
    if (this._clipBlobUrl) {
      URL.revokeObjectURL(this._clipBlobUrl);
      this._clipBlobUrl = null;
    }
    this._clipPaused = false;
    this._clipSeeking = false;
    this._expectedClipDuration = 0;
    this._syncClipControlsDom(0, 0);
  }

  private _teardownClipPlayer(): void {
    this._clipLoadSeq += 1;
    this._destroyClipResources();
  }

  private async _resolvePlayableUrl(url: string): Promise<string> {
    const parsed = new URL(url, window.location.origin);
    if (!parsed.searchParams.has('authSig') && parsed.pathname.startsWith('/api/')) {
      const signed = await signPath(this.hass, `${parsed.pathname}${parsed.search}`);
      if (signed) return signed;
    }
    return url;
  }

  private async _playAuthenticatedMp4(
    video: HTMLVideoElement,
    url: string,
    clipSeq: number,
  ): Promise<void> {
    try {
      const parsed = new URL(url, window.location.origin);
      if (!parsed.searchParams.has('authSig') && parsed.pathname.startsWith('/api/')) {
        const signed = await signPath(this.hass, `${parsed.pathname}${parsed.search}`);
        if (clipSeq !== this._clipLoadSeq || !this.isConnected) return;
        if (signed) {
          video.src = signed;
          video.load();
          await video.play().catch(() => {});
          return;
        }
      }

      const accessToken = this.hass?.auth?.data?.access_token;
      const resp = await fetch(url, {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
      });
      if (clipSeq !== this._clipLoadSeq || !this.isConnected) return;
      if (!resp.ok) {
        this._error = `Clip unavailable (HTTP ${resp.status}).`;
        return;
      }
      const blob = await resp.blob();
      if (clipSeq !== this._clipLoadSeq || !this.isConnected) return;
      if (this._clipBlobUrl) URL.revokeObjectURL(this._clipBlobUrl);
      this._clipBlobUrl = URL.createObjectURL(blob);
      video.src = this._clipBlobUrl;
      video.load();
      await video.play().catch(() => {});
    } catch (err) {
      if (clipSeq !== this._clipLoadSeq) return;
      this._error = `Failed to load clip: ${String(err)}`;
    }
  }

  private async _attachClipPlayer(
    url: string,
    mimeType = '',
    expectedDuration = 0,
  ): Promise<void> {
    const clipSeq = ++this._clipLoadSeq;
    await this.updateComplete;
    if (clipSeq !== this._clipLoadSeq || !this.isConnected) return;
    const video = this._clipVideoEl;
    if (!video || !url) return;

    this._destroyClipResources();
    this._expectedClipDuration =
      Number.isFinite(expectedDuration) && expectedDuration > 0 ? expectedDuration : 0;
    if (this._expectedClipDuration > 0) {
      this._syncClipControlsDom(0, this._expectedClipDuration);
    }
    this._error = null;
    const isHls =
      url.includes('.m3u8') || mimeType.toLowerCase().includes('mpegurl');

    if (isHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        startFragPrefetch: true,
        xhrSetup: (xhr) => {
          const liveToken = this.hass?.auth?.data?.access_token;
          if (liveToken) {
            xhr.setRequestHeader('Authorization', `Bearer ${liveToken}`);
          }
        },
      });
      this._hls = hls;
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (clipSeq !== this._clipLoadSeq) return;
        void video.play().catch(() => {});
      });
      hls.on(Hls.Events.LEVEL_LOADED, (_ev, data) => {
        if (clipSeq !== this._clipLoadSeq) return;
        const total = data.details?.totalduration;
        if (!data.details?.live && typeof total === 'number' && Number.isFinite(total) && total > 0) {
          this._expectedClipDuration = total;
          this._syncClipControlsDom(this._clipCurrentTime, total);
        }
      });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (clipSeq !== this._clipLoadSeq) return;
        if (data.fatal) {
          console.warn('[ha-friendly-frigate-viewer] HLS fatal error:', data.type, data.details);
          this._destroyClipResources();
          if (this._selectedEvent && this._instanceId) {
            const mp4Fallback = this.hass.hassUrl(
              `/api/frigate/${encodeURIComponent(this._instanceId)}/notifications/${encodeURIComponent(this._selectedEvent.id)}/clip.mp4`,
            );
            void this._playAuthenticatedMp4(video, mp4Fallback, clipSeq);
          } else {
            this._error = `Playback error: ${data.details}`;
          }
        }
      });
    } else if (isHls && video.canPlayType('application/vnd.apple.mpegurl')) {
      const resolvedUrl = await this._resolvePlayableUrl(url);
      if (clipSeq !== this._clipLoadSeq || !this.isConnected) return;
      video.src = resolvedUrl;
      video.load();
      void video.play().catch(() => {});
    } else if (url.includes('/clip.mp4')) {
      await this._playAuthenticatedMp4(video, url, clipSeq);
    } else {
      video.src = url;
      video.load();
      void video.play().catch(() => {});
    }
  }

  private async _selectEvent(event: FrigateEvent): Promise<void> {
    this._searchInputEl?.blur();
    this._searchFocused = false;
    this._resetZoom();
    await this._teardownLiveStream();
    this._teardownClipPlayer();
    this._selectedRecording = null;
    this._selectedEvent = event;
    this._clipTimeLabel = new Date(event.start_time * 1000).toLocaleTimeString();

    if (this._instanceId) {
      const cameraName = this._getCameraName();
      const preSeconds = Math.max(0, Number(this._config.clip_pre_seconds ?? 5) || 0);
      const postSeconds = Math.max(0, Number(this._config.clip_post_seconds ?? 5) || 0);

      if (preSeconds > 0 || postSeconds > 0) {
        const nowSec = Math.floor(Date.now() / 1000);
        const { startTime, endTime } = computePaddedClipRange(
          event.start_time,
          event.end_time,
          preSeconds,
          postSeconds,
          nowSec,
        );
        const url = getRecordingClipUrl(
          this.hass,
          this._instanceId,
          cameraName,
          startTime,
          endTime,
        );
        const expectedDuration = Math.max(0, Math.floor(endTime) - Math.floor(startTime));
        if (this._selectedEvent?.id === event.id) {
          await this._attachClipPlayer(url, 'application/x-mpegURL', expectedDuration);
        }
      } else {
        const resolved = await resolveEventClipUrl(
          this.hass,
          this._instanceId,
          cameraName,
          event.id,
        );
        if (this._selectedEvent?.id === event.id) {
          await this._attachClipPlayer(resolved.url, resolved.mimeType);
        }
      }
    }

    if (
      (this._config.ai_provider === 'ha_ai_task' ||
        this._config.ai_provider === 'ha_conversation') &&
      !event.data?.description &&
      !event._aiDescription
    ) {
      void this._describeEvent(event);
    }
  }

  private async _selectRecordingSlot(slot: RecordingSlot): Promise<void> {
    this._resetZoom();
    await this._teardownLiveStream();
    this._teardownClipPlayer();
    this._selectedEvent = null;
    this._selectedRecording = slot;
    this._clipTimeLabel = new Date(slot.startTime * 1000).toLocaleTimeString();

    if (this._instanceId) {
      const cameraName = this._getCameraName();
      const url = getRecordingClipUrl(
        this.hass,
        this._instanceId,
        cameraName,
        slot.startTime,
        slot.endTime,
      );
      const expectedDuration = Math.max(0, Math.floor(slot.endTime) - Math.floor(slot.startTime));
      await this._attachClipPlayer(url, 'application/x-mpegURL', expectedDuration);
    }
  }

  private _switchToLive(): void {
    this._resetZoom();
    this._teardownClipPlayer();
    this._selectedEvent = null;
    this._selectedRecording = null;
  }

  private _applyZoomTransform(): void {
    const el = this._zoomLayerEl;
    if (!el) return;
    if (this._zoomScale > 1.01 || this._panX !== 0 || this._panY !== 0) {
      el.style.transform = `translate(${this._panX}px, ${this._panY}px) scale(${this._zoomScale})`;
      el.style.willChange = 'transform';
    } else {
      el.style.transform = '';
      el.style.willChange = '';
    }
  }

  private _scheduleZoomTransform(): void {
    if (this._zoomRaf !== null) return;
    this._zoomRaf = window.requestAnimationFrame(() => {
      this._zoomRaf = null;
      this._applyZoomTransform();
    });
  }

  private _syncZoomState(): void {
    const zoomed = this._zoomScale > 1.05;
    if (zoomed !== this._isZoomed) {
      this._isZoomed = zoomed;
    }
  }

  private _resetZoom(): void {
    this._cancelZoomRaf();
    this._zoomScale = 1;
    this._panX = 0;
    this._panY = 0;
    this._activePointers.clear();
    this._syncZoomState();
    this._applyZoomTransform();
  }

  private _zoomToAt(
    nextScale: number,
    clientX: number,
    clientY: number,
    prevClientX = clientX,
    prevClientY = clientY,
  ): void {
    const stage = this._videoStageEl;
    if (!stage) {
      const clampedScale = Math.max(1, Math.min(5, nextScale));
      this._zoomScale = clampedScale <= 1.02 ? 1 : clampedScale;
      this._syncZoomState();
      this._scheduleZoomTransform();
      return;
    }

    const rect = stage.getBoundingClientRect();
    const res = computeZoomAt(
      this._zoomScale,
      this._panX,
      this._panY,
      nextScale,
      clientX,
      clientY,
      rect,
      prevClientX,
      prevClientY,
    );
    this._zoomScale = res.scale;
    this._panX = res.panX;
    this._panY = res.panY;
    if (res.scale === 1) {
      this._activePointers.clear();
    }
    this._syncZoomState();
    this._scheduleZoomTransform();
  }

  private _onVideoPointerDown(e: PointerEvent): void {
    this._activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this._activePointers.size === 1) {
      const now = Date.now();
      if (now - this._lastTapTime < 280) {
        this._lastTapTime = 0;
        if (this._zoomScale > 1.05) {
          this._resetZoom();
        } else {
          this._zoomToAt(2, e.clientX, e.clientY);
        }
        return;
      }
      this._lastTapTime = now;
      this._panStartX = e.clientX;
      this._panStartY = e.clientY;
      this._panOriginX = this._panX;
      this._panOriginY = this._panY;
    } else if (this._activePointers.size === 2) {
      const [p1, p2] = Array.from(this._activePointers.values());
      this._pinchStartDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      this._pinchStartScale = this._zoomScale;
      this._pinchLastMidX = (p1.x + p2.x) / 2;
      this._pinchLastMidY = (p1.y + p2.y) / 2;
    }
  }

  private _onVideoPointerMove(e: PointerEvent): void {
    if (!this._activePointers.has(e.pointerId)) return;
    this._activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this._activePointers.size === 2 && this._pinchStartDist > 0) {
      const [p1, p2] = Array.from(this._activePointers.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const nextScale = this._pinchStartScale * (dist / this._pinchStartDist);
      this._zoomToAt(nextScale, midX, midY, this._pinchLastMidX, this._pinchLastMidY);
      this._pinchLastMidX = midX;
      this._pinchLastMidY = midY;
    } else if (this._activePointers.size === 1 && this._zoomScale > 1.01) {
      const dx = e.clientX - this._panStartX;
      const dy = e.clientY - this._panStartY;
      const clamped = clampPan(
        this._panOriginX + dx,
        this._panOriginY + dy,
        this._zoomScale,
        this._videoStageEl?.clientWidth ?? 0,
        this._videoStageEl?.clientHeight ?? 0,
      );
      this._panX = clamped.x;
      this._panY = clamped.y;
      this._scheduleZoomTransform();
    }
  }

  private _onVideoPointerUp(e: PointerEvent): void {
    this._activePointers.delete(e.pointerId);
    if (this._activePointers.size === 1) {
      const remaining = Array.from(this._activePointers.values())[0];
      this._panStartX = remaining.x;
      this._panStartY = remaining.y;
      this._panOriginX = this._panX;
      this._panOriginY = this._panY;
    }
    if (this._zoomScale <= 1.02) {
      this._zoomScale = 1;
      this._panX = 0;
      this._panY = 0;
      this._syncZoomState();
      this._applyZoomTransform();
    }
  }

  private _onVideoWheel(e: WheelEvent): void {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    this._zoomToAt(this._zoomScale * factor, e.clientX, e.clientY);
  }

  private _onClipTimeUpdate(): void {
    const video = this._clipVideoEl;
    if (!video || this._clipSeeking) return;
    const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    this._syncClipControlsDom(current, duration);
    if (video.paused !== this._clipPaused) {
      this._clipPaused = video.paused;
    }
  }

  private _toggleClipPlay(): void {
    const video = this._clipVideoEl;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  }

  private _onClipScrubInput(e: Event): void {
    this._clearClipIdleTimer();
    const input = e.target as HTMLInputElement;
    const val = Number(input.value);
    this._clipSeeking = true;
    this._clipCurrentTime = val;
    if (this._clipTimeEl) {
      this._clipTimeEl.textContent = `${formatClipClock(val)} / ${formatClipClock(this._clipDuration)}`;
    }
    if (this._clipVideoEl && Number.isFinite(val)) {
      this._clipVideoEl.currentTime = val;
    }
  }

  private _onClipScrubChange(): void {
    this._clipSeeking = false;
  }

  private async _setTalking(enabled: boolean): Promise<void> {
    if (!this._webrtc) return;
    try {
      const ok = await this._webrtc.setTalkEnabled(enabled);
      this._talking = ok;
      if (ok && this._muted) {
        this._muted = false;
      }
    } catch (err) {
      console.warn('[ha-friendly-frigate-viewer] Microphone access failed:', err);
      this._talking = false;
      this._error = 'Microphone unavailable or permission denied.';
      this._setManagedTimeout(() => {
        if (this._error === 'Microphone unavailable or permission denied.') {
          this._error = null;
        }
      }, AI_STATUS_RESET_MS);
    }
  }

  private async _onTalkClick(): Promise<void> {
    if ((this._config.talk_mode ?? 'toggle') !== 'toggle') return;
    await this._setTalking(!this._talking);
  }

  private async _onTalkPointerDown(): Promise<void> {
    if ((this._config.talk_mode ?? 'toggle') !== 'hold') return;
    await this._setTalking(true);
  }

  private async _onTalkPointerUp(): Promise<void> {
    if ((this._config.talk_mode ?? 'toggle') !== 'hold') return;
    await this._setTalking(false);
  }

  private _toggleMute(): void {
    this._muted = !this._muted;
  }

  private async _toggleFullscreen(): Promise<void> {
    const stage = this._videoStageEl;
    if (!stage) return;

    if (this._isFullscreen || this._pseudoFullscreen) {
      this._pseudoFullscreen = false;
      if (document.fullscreenElement) {
        try {
          await document.exitFullscreen();
        } catch {
          // ignore exit errors
        }
      }
      this._isFullscreen = false;
      return;
    }

    if (typeof stage.requestFullscreen === 'function') {
      try {
        await stage.requestFullscreen();
        this._isFullscreen = true;
        return;
      } catch {
        // Fall back to CSS pseudo-fullscreen (e.g. iOS WebView)
      }
    }
    this._pseudoFullscreen = true;
    this._isFullscreen = true;
  }

  private async _toggleRetain(event: FrigateEvent): Promise<void> {
    if (!this._instanceId) return;
    const nextRetain = !event.retain_indefinitely;
    try {
      await retainFrigateEvent(
        this.hass,
        this._instanceId,
        event.id,
        nextRetain,
        this._config.camera_entity,
      );
      event.retain_indefinitely = nextRetain;
      this._persistEventsCache();
      this.requestUpdate();

      if (nextRetain && !this._exportedEventIds.has(event.id)) {
        this._exportedEventIds.add(event.id);
        const preSeconds = Math.max(0, Number(this._config.clip_pre_seconds ?? 5) || 0);
        const postSeconds = Math.max(0, Number(this._config.clip_post_seconds ?? 5) || 0);
        const nowSec = Math.floor(Date.now() / 1000);
        const { startTime, endTime } = computePaddedClipRange(
          event.start_time,
          event.end_time,
          preSeconds,
          postSeconds,
          nowSec,
        );
        const label = event.sub_label ? `${event.label} (${event.sub_label})` : event.label;
        const stamp = new Date(event.start_time * 1000)
          .toISOString()
          .replace('T', ' ')
          .slice(0, 16);
        const exportName = `${label} - ${stamp}`;
        try {
          await exportFrigateRecording(
            this.hass,
            this._config.camera_entity,
            startTime,
            endTime,
            exportName,
          );
        } catch (exportErr) {
          this._exportedEventIds.delete(event.id);
          console.warn('[ha-friendly-frigate-viewer] Failed to export starred clip:', exportErr);
          this._error = 'Clip starred, but failed to export to Frigate Exports.';
          this._setManagedTimeout(() => {
            if (this._error === 'Clip starred, but failed to export to Frigate Exports.') {
              this._error = null;
            }
          }, AI_STATUS_RESET_MS);
        }
      }
    } catch (err) {
      console.warn('[ha-friendly-frigate-viewer] Failed to toggle retain:', err);
      this._error = 'Failed to star clip in Frigate.';
      this._setManagedTimeout(() => {
        if (this._error === 'Failed to star clip in Frigate.') {
          this._error = null;
        }
      }, AI_STATUS_RESET_MS);
    }
  }

  private _triggerBrowserDownload(href: string, filename: string): void {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  private async _downloadClip(event?: FrigateEvent): Promise<void> {
    if (!this._instanceId || this._downloadStatus === 'loading') return;

    const targetEvent = event ?? this._selectedEvent;
    const targetRec = !targetEvent ? this._selectedRecording : null;
    if (!targetEvent && !targetRec) return;

    const cameraName = this._getCameraName();
    let apiPath = '';
    let filename = '';

    if (targetEvent) {
      const preSeconds = Math.max(0, Number(this._config.clip_pre_seconds ?? 5) || 0);
      const postSeconds = Math.max(0, Number(this._config.clip_post_seconds ?? 5) || 0);
      apiPath = buildEventDownloadApiPath(
        this._instanceId,
        cameraName,
        targetEvent,
        preSeconds,
        postSeconds,
        Math.floor(Date.now() / 1000),
      );
      const stamp = new Date(targetEvent.start_time * 1000)
        .toISOString()
        .replace(/[:.]/g, '-')
        .slice(0, 19);
      filename = `${targetEvent.camera || cameraName}_${targetEvent.label}_${stamp}.mp4`;
    } else if (targetRec) {
      apiPath = `/api/frigate/${encodeURIComponent(this._instanceId)}/recording/${encodeURIComponent(cameraName)}/start/${Math.floor(targetRec.startTime)}/end/${Math.floor(targetRec.endTime)}?download=true`;
      const stamp = new Date(targetRec.startTime * 1000)
        .toISOString()
        .replace(/[:.]/g, '-')
        .slice(0, 19);
      filename = `${cameraName}_recording_${stamp}.mp4`;
    }

    this._downloadStatus = 'loading';
    try {
      const signedUrl = await signPath(this.hass, apiPath);
      if (signedUrl) {
        this._triggerBrowserDownload(signedUrl, filename);
        this._downloadStatus = 'success';
      } else {
        const accessToken = this.hass?.auth?.data?.access_token;
        const resp = await fetch(this.hass.hassUrl(apiPath), {
          headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
        });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const blob = await resp.blob();
        const blobUrl = URL.createObjectURL(blob);
        this._triggerBrowserDownload(blobUrl, filename);
        this._setManagedTimeout(() => URL.revokeObjectURL(blobUrl), DOWNLOAD_BLOB_REVOKE_MS);
        this._downloadStatus = 'success';
      }
    } catch (err) {
      console.warn('[ha-friendly-frigate-viewer] Failed to download clip:', err);
      this._downloadStatus = 'error';
      this._error = `Failed to download clip: ${String(err)}`;
    }

    this._setManagedTimeout(() => {
      this._downloadStatus = 'idle';
    }, DOWNLOAD_STATUS_RESET_MS);
  }

  private async _describeEvent(event: FrigateEvent, force = false): Promise<void> {
    if (!this._config.ai_provider || this._config.ai_provider === 'none') return;
    this._aiStatus = { ...this._aiStatus, [event.id]: 'loading' };

    let desc: string | null = null;
    try {
      desc = await describeEventWithAi(
        this.hass,
        event,
        this._config.ai_provider,
        this._config.ai_entity,
        this._config.ai_prompt,
        force,
      );
    } catch {
      desc = null;
    }

    if (desc) {
      this._aiCache.set(event.id, desc);
      event._aiDescription = desc;
      this._persistEventsCache();
      this._aiStatus = { ...this._aiStatus, [event.id]: 'success' };
    } else {
      this._aiStatus = { ...this._aiStatus, [event.id]: 'error' };
    }

    this.requestUpdate();

    this._setManagedTimeout(() => {
      const next = { ...this._aiStatus };
      delete next[event.id];
      this._aiStatus = next;
    }, AI_STATUS_RESET_MS);
  }

  private _activeCalendarDate(): string {
    return this._scrollDateIso || this._selectedDate || toLocalIsoDate(Date.now() / 1000);
  }

  private _formatDuration(ev: FrigateEvent): string {
    if (!ev.end_time) return 'Live';
    const secs = Math.max(1, Math.round(ev.end_time - ev.start_time));
    return `${secs} sec`;
  }

  private _dateButtonLabel(): string {
    if (this._scrollDateLabel) return this._scrollDateLabel;
    if (!this._selectedDate) return 'Today';
    const todayIso = toLocalIsoDate(Date.now() / 1000);
    if (this._selectedDate === todayIso) return 'Today';
    return formatDayHeader(Math.floor(new Date(`${this._selectedDate}T12:00:00`).getTime() / 1000));
  }

  private _renderGroupedList() {
    const events = this._filteredEvents;
    if (events.length === 0) {
      return html`<div class="empty-state">
        ${this._initialLoading
          ? 'Loading events…'
          : this._searchQuery.trim()
            ? 'No matching events found.'
            : 'No recorded events for this selection.'}
      </div>`;
    }

    const now = new Date();
    const todayIso = toLocalIsoDate(now.getTime() / 1000);
    let lastGroup = '';

    return repeat(
      events,
      (ev) => ev.id,
      (ev) => {
        const meta = this._getEventDisplay(ev, todayIso, now);
        const group = meta.dayHeader;
        const dateIso = meta.dateIso;
        const showHeader = group !== lastGroup;
        lastGroup = group;

        const isSelected = this._selectedEvent?.id === ev.id;
        const timeStr = meta.shortTime;
        const thumbUrl = meta.thumbUrl;
        const aiText = meta.aiText;

        return html`
          ${showHeader ? html`<div class="day-header" data-date-iso=${dateIso}>${group}</div>` : null}
          <div
            class="event-card ${isSelected ? 'selected' : ''}"
            data-day=${group}
            data-date-iso=${dateIso}
            data-event-id=${ev.id}
            @click=${() => void this._selectEvent(ev)}
          >
            <div class="event-thumb-wrap">
              <img
                class="event-thumb"
                src=${thumbUrl}
                alt=${ev.label}
                loading="lazy"
                decoding="async"
              />
              ${meta.speedLabel
                ? html`<span class="thumb-speed-pill">${meta.speedLabel}</span>`
                : null}
            </div>
            <div class="event-meta">
              <div class="event-title">${formatEventTitle(ev.label, meta.subLabel, this._config?.hide_label_with_sub_label ?? true)}</div>
              ${aiText ? html`<div class="event-ai">${aiText}</div>` : null}
              <div class="event-sub">${timeStr} · ${meta.durationLabel}</div>
            </div>
            ${isSelected
              ? html`
                  <button
                    class="event-more-btn"
                    title=${ev.retain_indefinitely ? 'Unstar / unretain clip' : 'Star / retain clip'}
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      void this._toggleRetain(ev);
                    }}
                  >
                    <ha-icon
                      icon=${ev.retain_indefinitely ? 'mdi:star' : 'mdi:star-outline'}
                      style="--mdc-icon-size: 18px;"
                    ></ha-icon>
                  </button>
                  <button
                    class="event-more-btn ${this._downloadStatus === 'success' ? 'success' : ''} ${this._downloadStatus === 'error' ? 'error' : ''}"
                    title="Download clip"
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      void this._downloadClip(ev);
                    }}
                  >
                    <ha-icon
                      icon=${this._downloadStatus === 'loading'
                        ? 'mdi:loading'
                        : this._downloadStatus === 'success'
                          ? 'mdi:check'
                          : this._downloadStatus === 'error'
                            ? 'mdi:close'
                            : 'mdi:download'}
                      class=${this._downloadStatus === 'loading' ? 'spin' : ''}
                      style="--mdc-icon-size: 18px;"
                    ></ha-icon>
                  </button>
                  ${this._config.ai_provider &&
                  this._config.ai_provider !== 'none' &&
                  this._config.ai_provider !== 'frigate_genai'
                    ? (() => {
                        const st = this._aiStatus[ev.id];
                        const icon =
                          st === 'loading'
                            ? 'mdi:loading'
                            : st === 'success'
                              ? 'mdi:check'
                              : st === 'error'
                                ? 'mdi:close'
                                : '';
                        return html`
                          <button
                            class="event-more-btn ${st === 'success' ? 'success' : ''} ${st === 'error' ? 'error' : ''}"
                            title="Regenerate AI description"
                            @click=${(e: Event) => {
                              e.stopPropagation();
                              if (st !== 'loading') {
                                void this._describeEvent(ev, true);
                              }
                            }}
                          >
                            ${icon
                              ? html`<ha-icon
                                  icon=${icon}
                                  class=${st === 'loading' ? 'spin' : ''}
                                  style="--mdc-icon-size: 18px;"
                                ></ha-icon>`
                              : '✨'}
                          </button>
                        `;
                      })()
                    : null}
                `
              : null}
          </div>
        `;
      },
    );
  }

  render() {
    if (!this._config) return null;

    const isLive = this._selectedEvent === null && this._selectedRecording === null;
    const camAttrs = this.hass?.states[this._config.camera_entity]?.attributes;
    const accessToken = typeof camAttrs?.access_token === 'string' ? camAttrs.access_token : '';
    const fallbackUrl = accessToken
      ? this.hass.hassUrl(
          `${this._useMjpegFallback ? '/api/camera_proxy_stream/' : '/api/camera_proxy/'}${encodeURIComponent(this._config.camera_entity)}?token=${encodeURIComponent(accessToken)}`,
        )
      : '';

    const talkMode = this._config.talk_mode ?? 'toggle';

    return html`
      <ha-card
        class="${this._isWide ? 'wide' : ''} ${this._searchFocused ? 'search-focused' : ''} ${!isLive ? 'playing-clip' : ''}"
      >
        <div class="video-stage ${this._pseudoFullscreen ? 'pseudo-fullscreen' : ''}">
          <div
            class="video-zoom-layer"
            @pointerdown=${this._onVideoPointerDown}
            @pointermove=${this._onVideoPointerMove}
            @pointerup=${this._onVideoPointerUp}
            @pointercancel=${this._onVideoPointerUp}
            @wheel=${this._onVideoWheel}
          >
            ${isLive
              ? this._config.live_player === 'ha_stream'
                ? html`
                    <ha-camera-stream
                      .hass=${this.hass}
                      .stateObj=${this.hass.states[this._config.camera_entity]}
                      .muted=${this._muted}
                      allow-exoplayer
                      style="width:100%;height:100%;display:block;"
                    ></ha-camera-stream>
                  `
                : html`
                    <video
                      id="live-video"
                      autoplay
                      playsinline
                      .muted=${this._muted}
                      style=${this._webrtcConnected
                        ? ''
                        : 'position:absolute;inset:0;opacity:0;pointer-events:none;'}
                    ></video>
                    ${!this._webrtcConnected && fallbackUrl
                      ? html`<img src=${fallbackUrl} alt="Live camera stream" />`
                      : null}
                  `
              : html`<video
                  id="clip-video"
                  autoplay
                  playsinline
                  .muted=${this._muted}
                  @play=${() => {
                    this._clipPaused = false;
                    this._clearClipIdleTimer();
                  }}
                  @pause=${() => (this._clipPaused = true)}
                  @ended=${() => {
                    this._clipPaused = true;
                    this._scheduleClipIdleReturn();
                  }}
                  @timeupdate=${this._onClipTimeUpdate}
                  @loadedmetadata=${this._onClipTimeUpdate}
                  @durationchange=${this._onClipTimeUpdate}
                ></video>`}
          </div>

          ${!isLive
            ? html`
                <div class="clip-controls-bar" @pointerdown=${(e: Event) => e.stopPropagation()}>
                  <button
                    class="clip-play-btn"
                    @click=${this._toggleClipPlay}
                    title=${this._clipPaused ? 'Play' : 'Pause'}
                  >
                    <ha-icon
                      icon=${this._clipPaused ? 'mdi:play' : 'mdi:pause'}
                      style="--mdc-icon-size: 20px;"
                    ></ha-icon>
                  </button>
                  <span
                    class="clip-time"
                    .textContent=${`${formatClipClock(this._clipCurrentTime)} / ${formatClipClock(this._clipDuration)}`}
                  ></span>
                  <input
                    class="clip-range"
                    type="range"
                    min="0"
                    max=${this._clipDuration > 0 ? this._clipDuration : 1}
                    step="0.1"
                    .value=${String(this._clipCurrentTime)}
                    @input=${this._onClipScrubInput}
                    @change=${this._onClipScrubChange}
                  />
                </div>
              `
            : null}

          <div class="top-overlay">
            <div class="status-pill">
              ${isLive
                ? html`<span class="live-dot"></span><span>Live</span>`
                : html`<span>${this._clipTimeLabel}</span>`}
            </div>
            <div class="overlay-actions">
              ${this._isZoomed
                ? html`
                    <button
                      class="icon-pill-btn"
                      @click=${this._resetZoom}
                      title="Reset zoom"
                    >
                      <ha-icon icon="mdi:magnify-minus-outline"></ha-icon>
                    </button>
                  `
                : null}
              ${!isLive
                ? html`
                    <button
                      class="icon-pill-btn"
                      @click=${() => void this._downloadClip()}
                      title="Download clip"
                    >
                      <ha-icon
                        icon=${this._downloadStatus === 'loading'
                          ? 'mdi:loading'
                          : this._downloadStatus === 'success'
                            ? 'mdi:check'
                            : this._downloadStatus === 'error'
                              ? 'mdi:close'
                              : 'mdi:download'}
                        class=${this._downloadStatus === 'loading' ? 'spin' : ''}
                      ></ha-icon>
                    </button>
                  `
                : null}
              <button
                class="icon-pill-btn"
                @click=${this._toggleMute}
                title=${this._muted ? 'Unmute audio' : 'Mute audio'}
              >
                <ha-icon icon=${this._muted ? 'mdi:volume-off' : 'mdi:volume-high'}></ha-icon>
              </button>
              <button
                class="icon-pill-btn"
                @click=${() => void this._toggleFullscreen()}
                title=${this._isFullscreen || this._pseudoFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              >
                <ha-icon
                  icon=${this._isFullscreen || this._pseudoFullscreen
                    ? 'mdi:fullscreen-exit'
                    : 'mdi:fullscreen'}
                ></ha-icon>
              </button>
            </div>
          </div>
        </div>

        <div class="history-pane">
          ${this._error
            ? html`
                <div class="banner-error">
                  <span>${this._error}</span>
                  <button
                    class="banner-retry-btn"
                    @click=${() => void this._retryRecoverEvents()}
                  >
                    Retry
                  </button>
                </div>
              `
            : null}

          <div class="toolbar">
            <button class="date-btn" @click=${() => (this._calendarOpen = true)}>
              <ha-icon icon="mdi:calendar-today" style="--mdc-icon-size: 18px;"></ha-icon>
              <span>${this._dateButtonLabel()}</span>
            </button>

            <div class="toolbar-icons">
              <button
                class="tool-btn ${this._showSearch ? 'active' : ''}"
                title="Search events"
                @click=${() => {
                  this._showSearch = !this._showSearch;
                  if (this._showSearch) {
                    void this.updateComplete.then(() => this._searchInputEl?.focus());
                  } else {
                    this._setSearchInput('', true);
                  }
                }}
              >
                <ha-icon icon="mdi:magnify" style="--mdc-icon-size: 20px;"></ha-icon>
              </button>

              <button
                class="tool-btn ${this._showFilters ? 'active' : ''}"
                title="Filter detections"
                @click=${() => (this._showFilters = !this._showFilters)}
              >
                <ha-icon icon="mdi:filter-variant" style="--mdc-icon-size: 20px;"></ha-icon>
              </button>

              <button
                class="tool-btn"
                title="Toggle timeline / list view"
                @click=${() => {
                  this._viewMode = this._viewMode === 'list' ? 'timeline' : 'list';
                  if (this._viewMode === 'timeline') {
                    void this._loadRecordingsForLoadedRange();
                  }
                }}
              >
                <ha-icon
                  icon=${this._viewMode === 'list' ? 'mdi:timeline-text-outline' : 'mdi:view-list'}
                  style="--mdc-icon-size: 20px;"
                ></ha-icon>
              </button>
            </div>
          </div>

          ${this._showSearch
            ? html`
                <div class="search-bar">
                  <ha-icon
                    icon="mdi:magnify"
                    style="--mdc-icon-size: 18px; color: var(--hffv-text-muted);"
                  ></ha-icon>
                  <input
                    class="search-input"
                    type="text"
                    placeholder="Search by description or name…"
                    .value=${this._searchInputValue}
                    @focus=${() => (this._searchFocused = true)}
                    @blur=${() => {
                      this._setManagedTimeout(() => {
                        this._searchFocused = false;
                      }, 150);
                    }}
                    @input=${(e: Event) => {
                      this._setSearchInput((e.target as HTMLInputElement).value);
                    }}
                  />
                  ${this._searchInputValue
                    ? html`
                        <button
                          class="search-clear-btn"
                          title="Clear search"
                          @click=${() => this._setSearchInput('', true)}
                        >
                          <ha-icon icon="mdi:close" style="--mdc-icon-size: 18px;"></ha-icon>
                        </button>
                      `
                    : null}
                </div>
              `
            : null}

          ${this._showFilters
            ? html`
                <div class="filter-bar">
                  ${[null, ...this._availableLabels].map(
                    (label) => html`
                      <button
                        class="filter-chip ${this._selectedLabel === label ? 'selected' : ''}"
                        @click=${() => {
                          this._selectedLabel = label;
                          void this._loadEvents();
                        }}
                      >
                        ${label ? label : 'All'}
                      </button>
                    `,
                  )}
                </div>
              `
            : null}

          <div
            class="feed-scroll"
            @scroll=${this._onFeedScroll}
            @wheel=${this._onFeedWheel}
            @touchstart=${this._onFeedTouchStart}
            @touchmove=${this._onFeedTouchMove}
            @touchend=${this._onFeedTouchEnd}
            @touchcancel=${this._onFeedTouchEnd}
          >
            ${this._loadingNewer
              ? html`<div class="empty-state" style="padding: 12px;">Loading newer events…</div>`
              : null}
            ${this._viewMode === 'list'
              ? this._renderGroupedList()
              : html`
                  <hffv-timeline-view
                    .hass=${this.hass}
                    .instanceId=${this._instanceId ?? ''}
                    .events=${this._filteredEvents}
                    .recordings=${this._recordings}
                    .selectedEventId=${this._selectedEvent?.id ?? ''}
                    .selectedRecordingStart=${this._selectedRecording?.startTime ?? 0}
                    @event-selected=${(e: CustomEvent<{ event: FrigateEvent }>) =>
                      void this._selectEvent(e.detail.event)}
                    @recording-selected=${(e: CustomEvent<RecordingSlot>) =>
                      void this._selectRecordingSlot(e.detail)}
                  ></hffv-timeline-view>
                `}
            ${this._loadingMore
              ? html`<div class="empty-state" style="padding: 12px;">Loading older events…</div>`
              : null}
          </div>
        </div>

        <div class="floating-controls">
          ${isLive
            ? this._config.two_way_audio !== false && this._twoWaySupported
              ? html`
                  <button
                    class="primary-pill-btn ${this._talking ? 'talking' : ''}"
                    @click=${this._onTalkClick}
                    @pointerdown=${this._onTalkPointerDown}
                    @pointerup=${this._onTalkPointerUp}
                    @pointercancel=${this._onTalkPointerUp}
                  >
                    <ha-icon
                      icon=${this._talking ? 'mdi:microphone' : 'mdi:microphone-outline'}
                      style="--mdc-icon-size: 20px;"
                    ></ha-icon>
                    <span>
                      ${this._talking
                        ? 'Talking'
                        : talkMode === 'hold'
                          ? 'Hold to Talk'
                          : 'Talk'}
                    </span>
                  </button>
                `
              : null
            : html`
                <button class="primary-pill-btn" @click=${this._switchToLive}>
                  <ha-icon icon="mdi:chevron-up" style="--mdc-icon-size: 20px;"></ha-icon>
                  <span>Live</span>
                </button>
              `}
        </div>

        <hffv-calendar-sheet
          ?wide=${this._isWide}
          .open=${this._calendarOpen}
          .selectedDate=${this._activeCalendarDate()}
          .activeDays=${this._activeDays}
          @close=${() => (this._calendarOpen = false)}
          @date-selected=${(e: CustomEvent<{ date: string }>) =>
            void this._jumpToDate(e.detail.date)}
        ></hffv-calendar-sheet>
      </ha-card>
    `;
  }
}

declare global {
  interface Window {
    customCards?: Array<Record<string, unknown>>;
  }
}

window.customCards = window.customCards || [];
window.customCards.push({
  type: 'ha-friendly-frigate-viewer_doorbell-card',
  name: 'HA Friendly Frigate Viewer: Doorbell Card',
  description:
    'Google Home / Nest-style Frigate doorbell & camera card with two-way audio, timeline, calendar, and optional AI.',
  preview: true,
});
