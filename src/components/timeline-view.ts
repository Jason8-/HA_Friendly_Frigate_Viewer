import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { getEventThumbnailUrl } from '../frigate-api';
import type { FrigateEvent, FrigateRecordingSegment, HomeAssistant } from '../types';
import {
  buildTimelineItems,
  formatDayHeader,
  formatEventDescription,
  formatEventSpeed,
  formatHourLabel,
  formatShortTime,
  getEventLicensePlate,
  toLocalIsoDate,
  type RecordingSlot,
  type TimelineItem,
} from '../utils';

export type { RecordingSlot };

@customElement('hffv-timeline-view')
export class FdcTimelineView extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @property({ type: String }) instanceId = '';
  @property({ type: Array }) events: FrigateEvent[] = [];
  @property({ type: Array }) recordings: FrigateRecordingSegment[] = [];
  @property({ type: String }) selectedEventId = '';
  @property({ type: Number }) selectedRecordingStart = 0;

  private _items: TimelineItem[] = [];
  private _hasRendered = false;

  static styles = css`
    :host {
      display: block;
      position: relative;
    }

    .timeline-container {
      position: relative;
      padding: 8px 0 84px;
    }

    .timeline-row {
      display: grid;
      grid-template-columns: 64px 20px 1fr;
      align-items: center;
      min-height: 76px;
      position: relative;
      cursor: pointer;
    }

    .timeline-row.slot-row {
      min-height: 34px;
    }

    .hour-label {
      font-size: 11px;
      color: var(--hffv-text-muted, #9aa0a6);
      text-align: right;
      padding-right: 8px;
      white-space: nowrap;
    }

    .rail {
      position: relative;
      height: 100%;
      display: flex;
      justify-content: center;
      align-items: center;
    }

    .rail::before {
      content: '';
      position: absolute;
      top: 0;
      bottom: 0;
      width: 4px;
      background: var(--divider-color, #2b2e35);
    }

    .rail-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--hffv-text, #e8eaed);
      z-index: 2;
      border: 2px solid var(--hffv-bg, #121316);
    }

    .rail-tick {
      width: 6px;
      height: 2px;
      background: var(--hffv-text-muted, #5f6368);
      z-index: 2;
    }

    .timeline-row.selected .playhead-line {
      position: absolute;
      left: 64px;
      right: 0;
      top: 50%;
      height: 2px;
      background: var(--hffv-accent, rgba(255, 255, 255, 0.75));
      z-index: 3;
      pointer-events: none;
    }

    .event-pill {
      display: flex;
      align-items: center;
      gap: 12px;
      background: var(--hffv-surface, #1e2025);
      color: var(--hffv-text, #f1f3f4);
      border-radius: 16px;
      padding: 8px;
      margin: 4px 12px 4px 8px;
      transition: background 0.15s ease;
    }

    .timeline-row.selected .event-pill {
      background: var(--hffv-surface-active, #d3d5da);
      color: var(--hffv-surface-active-text, #121316);
    }

    .slot-pill {
      font-size: 11px;
      color: var(--hffv-text-muted, #7c818a);
      padding: 4px 10px;
      margin: 2px 12px 2px 8px;
      border-radius: 8px;
    }

    .slot-pill:hover {
      background: var(--divider-color, rgba(255, 255, 255, 0.06));
      color: var(--hffv-text, #e8eaed);
    }

    .timeline-row.selected .slot-pill {
      background: var(--hffv-surface-active, rgba(138, 180, 248, 0.18));
      color: var(--hffv-accent, #8ab4f8);
      font-weight: 600;
    }

    .thumb-wrap {
      position: relative;
      width: 72px;
      height: 54px;
      border-radius: 10px;
      overflow: hidden;
      flex-shrink: 0;
      background: #000;
    }

    .thumb {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      background: #000;
    }

    .thumb-speed-pill {
      position: absolute;
      left: 3px;
      bottom: 3px;
      background: var(--hffv-pill-bg, rgba(20, 22, 26, 0.78));
      color: #fff;
      font-size: 9px;
      font-weight: 600;
      line-height: 1;
      padding: 2px 5px;
      border-radius: 999px;
      pointer-events: none;
      white-space: nowrap;
    }

    .meta {
      flex: 1;
      min-width: 0;
    }

    .title {
      font-size: 14px;
      font-weight: 500;
      text-transform: capitalize;
    }

    .time {
      font-size: 12px;
      color: var(--hffv-text-muted, #9aa0a6);
      margin-top: 2px;
    }

    .timeline-row.selected .time {
      color: var(--hffv-surface-active-muted, var(--hffv-text-muted, #9aa0a6));
    }
  `;

  protected shouldUpdate(changedProps: Map<string, unknown>): boolean {
    if (changedProps.size === 1 && changedProps.has('hass') && this._hasRendered) {
      return false;
    }
    return true;
  }

  protected willUpdate(changedProps: Map<string, unknown>): void {
    if (changedProps.has('events') || changedProps.has('recordings')) {
      this._items = buildTimelineItems(this.events, this.recordings);
    }
  }

  private _selectEvent(event: FrigateEvent) {
    this.dispatchEvent(
      new CustomEvent('event-selected', {
        detail: { event },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private _selectRecordingSlot(slot: RecordingSlot) {
    this.dispatchEvent(
      new CustomEvent('recording-selected', {
        detail: slot,
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    this._hasRendered = true;
    const now = new Date();
    let lastHour = '';

    return html`
      <div class="timeline-container">
        ${repeat(
          this._items,
          (item) => (item.kind === 'event' ? item.event.id : `slot-${item.slot.startTime}`),
          (item) => {
            const dayLabel = formatDayHeader(item.time, now);
            const dateIso = toLocalIsoDate(item.time);
            const hourStr = formatHourLabel(item.time);
            const showHour = hourStr !== lastHour;
            lastHour = hourStr;

            if (item.kind === 'slot') {
              const isSelected = this.selectedRecordingStart === item.slot.startTime;
              const slotLabel = formatShortTime(item.time);
              return html`
                <div
                  class="timeline-row slot-row ${isSelected ? 'selected' : ''}"
                  data-day=${dayLabel}
                  data-date-iso=${dateIso}
                  @click=${() => this._selectRecordingSlot(item.slot)}
                >
                  <div class="hour-label">${showHour ? `– ${hourStr}` : ''}</div>
                  <div class="rail"><div class="rail-tick"></div></div>
                  ${isSelected ? html`<div class="playhead-line"></div>` : null}
                  <div class="slot-pill">Continuous recording · ${slotLabel}</div>
                </div>
              `;
            }

            const ev = item.event;
            const timeStr = formatShortTime(item.time);
            const isSelected = ev.id === this.selectedEventId;
            const thumb = this.instanceId
              ? getEventThumbnailUrl(this.hass, this.instanceId, ev.id)
              : '';
            const speedLabel = formatEventSpeed(
              ev.data?.average_estimated_speed,
              this.hass?.config?.unit_system?.length,
            );
            const titleText = formatEventDescription(
              ev.data?.description ?? ev._aiDescription ?? ev.label,
              getEventLicensePlate(ev),
            );

            return html`
              <div
                class="timeline-row ${isSelected ? 'selected' : ''}"
                data-day=${dayLabel}
                data-date-iso=${dateIso}
                data-event-id=${ev.id}
                @click=${() => this._selectEvent(ev)}
              >
                <div class="hour-label">${showHour ? `– ${hourStr}` : ''}</div>
                <div class="rail"><div class="rail-dot"></div></div>
                ${isSelected ? html`<div class="playhead-line"></div>` : null}
                <div class="event-pill">
                  <div class="thumb-wrap">
                    <img
                      class="thumb"
                      src=${thumb}
                      alt=${ev.label}
                      loading="lazy"
                      decoding="async"
                    />
                    ${speedLabel ? html`<span class="thumb-speed-pill">${speedLabel}</span>` : null}
                  </div>
                  <div class="meta">
                    <div class="title">${titleText}</div>
                    <div class="time">${timeStr}</div>
                  </div>
                </div>
              </div>
            `;
          },
        )}
      </div>
    `;
  }
}
