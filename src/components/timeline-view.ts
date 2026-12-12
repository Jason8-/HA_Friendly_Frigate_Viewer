import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { getEventThumbnailUrl } from '../frigate-api';
import type { FrigateEvent, FrigateRecordingSegment, HomeAssistant } from '../types';

export interface RecordingSlot {
  startTime: number;
  endTime: number;
}

@customElement('hffv-timeline-view')
export class FdcTimelineView extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @property({ type: String }) instanceId = '';
  @property({ type: Array }) events: FrigateEvent[] = [];
  @property({ type: Array }) recordings: FrigateRecordingSegment[] = [];
  @property({ type: String }) selectedEventId = '';
  @property({ type: Number }) selectedRecordingStart = 0;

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
      color: #9aa0a6;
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
      background: #2b2e35;
    }

    .rail-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #e8eaed;
      z-index: 2;
      border: 2px solid #121316;
    }

    .rail-tick {
      width: 6px;
      height: 2px;
      background: #5f6368;
      z-index: 2;
    }

    .timeline-row.selected .playhead-line {
      position: absolute;
      left: 64px;
      right: 0;
      top: 50%;
      height: 2px;
      background: rgba(255, 255, 255, 0.75);
      z-index: 3;
      pointer-events: none;
    }

    .event-pill {
      display: flex;
      align-items: center;
      gap: 12px;
      background: #1e2025;
      border-radius: 16px;
      padding: 8px;
      margin: 4px 12px 4px 8px;
      transition: background 0.15s ease;
    }

    .timeline-row.selected .event-pill {
      background: #d3d5da;
      color: #121316;
    }

    .slot-pill {
      font-size: 11px;
      color: #7c818a;
      padding: 4px 10px;
      margin: 2px 12px 2px 8px;
      border-radius: 8px;
    }

    .slot-pill:hover {
      background: rgba(255, 255, 255, 0.06);
      color: #e8eaed;
    }

    .timeline-row.selected .slot-pill {
      background: rgba(138, 180, 248, 0.18);
      color: #8ab4f8;
      font-weight: 600;
    }

    .thumb {
      width: 72px;
      height: 54px;
      border-radius: 10px;
      object-fit: cover;
      background: #000;
      flex-shrink: 0;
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
      color: #9aa0a6;
      margin-top: 2px;
    }

    .timeline-row.selected .time {
      color: #44474e;
    }
  `;

  private _toLocalIsoDate(epochSec: number): string {
    const d = new Date(epochSec * 1000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  private _formatDayHeader(epochSec: number): string {
    const d = new Date(epochSec * 1000);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);

    if (d.toDateString() === today.toDateString()) return 'Today';
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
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

  /**
   * Build 15-minute recording slots only when 24/7 recordings exist.
   * When no continuous recordings exist, returns empty so the timeline jumps cleanly between events.
   */
  private _buildTimelineItems(): Array<
    | { kind: 'event'; time: number; event: FrigateEvent }
    | { kind: 'slot'; time: number; slot: RecordingSlot }
  > {
    const items: Array<
      | { kind: 'event'; time: number; event: FrigateEvent }
      | { kind: 'slot'; time: number; slot: RecordingSlot }
    > = this.events.map((ev) => ({ kind: 'event', time: ev.start_time, event: ev }));

    if (this.recordings.length > 0 && this.events.length > 0) {
      const minT = Math.min(...this.recordings.map((r) => r.start_time));
      const maxT = Math.max(...this.recordings.map((r) => r.end_time));
      const step = 15 * 60; // 15-minute scrubbing intervals
      const eventBuckets = new Set(this.events.map((e) => Math.floor(e.start_time / step)));

      for (let t = Math.floor(maxT / step) * step; t >= minT; t -= step) {
        const bucket = Math.floor(t / step);
        if (eventBuckets.has(bucket)) continue;
        const hasRec = this.recordings.some((r) => r.start_time <= t + step && r.end_time >= t);
        if (hasRec) {
          items.push({
            kind: 'slot',
            time: t,
            slot: { startTime: t, endTime: Math.min(t + step, maxT) },
          });
        }
      }
      items.sort((a, b) => b.time - a.time);
    }

    return items;
  }

  render() {
    const items = this._buildTimelineItems();
    let lastHour = '';

    return html`
      <div class="timeline-container">
        ${items.map((item) => {
          const dt = new Date(item.time * 1000);
          const dayLabel = this._formatDayHeader(item.time);
          const dateIso = this._toLocalIsoDate(item.time);
          const hourStr = dt.toLocaleTimeString([], { hour: 'numeric' });
          const showHour = hourStr !== lastHour;
          lastHour = hourStr;

          if (item.kind === 'slot') {
            const isSelected = this.selectedRecordingStart === item.slot.startTime;
            const slotLabel = dt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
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
          const timeStr = dt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
          const isSelected = ev.id === this.selectedEventId;
          const thumb = this.instanceId ? getEventThumbnailUrl(this.hass, this.instanceId, ev.id) : '';

          return html`
            <div
              class="timeline-row ${isSelected ? 'selected' : ''}"
              data-day=${dayLabel}
              data-date-iso=${dateIso}
              @click=${() => this._selectEvent(ev)}
            >
              <div class="hour-label">${showHour ? `– ${hourStr}` : ''}</div>
              <div class="rail"><div class="rail-dot"></div></div>
              ${isSelected ? html`<div class="playhead-line"></div>` : null}
              <div class="event-pill">
                <img class="thumb" src=${thumb} alt=${ev.label} loading="lazy" />
                <div class="meta">
                  <div class="title">${ev._aiDescription ?? ev.data?.description ?? ev.label}</div>
                  <div class="time">${timeStr}</div>
                </div>
              </div>
            </div>
          `;
        })}
      </div>
    `;
  }
}
