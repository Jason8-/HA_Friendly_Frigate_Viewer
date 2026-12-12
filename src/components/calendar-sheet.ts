import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';

@customElement('hffv-calendar-sheet')
export class FdcCalendarSheet extends LitElement {
  @property({ type: Boolean, reflect: true }) wide = false;
  @property({ type: Boolean }) open = false;
  @property({ type: String }) selectedDate = ''; // YYYY-MM-DD
  @property({ type: Array }) activeDays: string[] = [];

  @state() private viewYear = new Date().getFullYear();
  @state() private viewMonth = new Date().getMonth(); // 0-indexed
  @state() private _dragOffsetY = 0;
  @state() private _dragOffsetX = 0;
  @state() private _dragOffsetXUnit: 'px' | '%' = 'px';
  @state() private _gridOpacity = 1;
  @state() private _gridTransition = 'transform 0.22s cubic-bezier(0, 0, 0.2, 1), opacity 0.18s ease';
  @state() private _dragging = false;

  private _dragStartX = 0;
  private _dragStartY = 0;
  private _dragAxis: 'none' | 'x' | 'y' = 'none';
  private _pointerActive = false;
  private _dragCaptured = false;
  private _wheelAccumX = 0;
  private _wheelCooldownUntil = 0;
  private _animTimer: number | null = null;

  static styles = css`
    .backdrop {
      position: absolute;
      inset: 0;
      background: rgba(0, 0, 0, 0.55);
      z-index: 20;
      display: flex;
      align-items: flex-end;
    }

    :host([wide]) .backdrop {
      left: auto;
      width: 390px;
      max-width: 100%;
    }

    .sheet {
      width: 100%;
      background: #1e2025;
      color: #f1f3f4;
      border-top-left-radius: 22px;
      border-top-right-radius: 22px;
      padding: 4px 18px 22px;
      box-sizing: border-box;
      box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.5);
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      transition: transform 0.2s ease;
    }

    .sheet.dragging {
      transition: none;
    }

    .handle-bar {
      width: 100%;
      padding: 10px 0 14px;
      display: flex;
      justify-content: center;
      background: transparent;
      border: none;
      cursor: grab;
    }

    .handle {
      width: 40px;
      height: 4px;
      border-radius: 2px;
      background: #75797f;
    }

    .sheet-title {
      font-size: 20px;
      font-weight: 500;
      margin-bottom: 14px;
    }

    .month-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
      font-size: 15px;
      font-weight: 500;
    }

    .nav-btn {
      background: transparent;
      border: none;
      color: #f1f3f4;
      width: 34px;
      height: 34px;
      border-radius: 50%;
      cursor: pointer;
      font-size: 18px;
    }

    .nav-btn:hover {
      background: rgba(255, 255, 255, 0.08);
    }

    .nav-btn:disabled {
      opacity: 0.25;
      cursor: default;
      pointer-events: none;
    }

    .grid-viewport {
      overflow: hidden;
    }

    .grid {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 6px;
      text-align: center;
      will-change: transform, opacity;
    }

    .grid.dragging {
      transition: none !important;
    }

    .weekday {
      font-size: 12px;
      color: #9aa0a6;
      padding-bottom: 6px;
    }

    .day-cell {
      width: 38px;
      height: 38px;
      padding: 0;
      margin: 0 auto;
      border-radius: 50%;
      border: none;
      background: transparent;
      color: #6e737a;
      font-size: 14px;
      cursor: pointer;
      position: relative;
      display: grid;
      place-items: center;
    }

    .day-cell.has-events {
      color: #f1f3f4;
      font-weight: 500;
    }

    .day-cell.has-events::after {
      content: '';
      position: absolute;
      bottom: 4px;
      width: 4px;
      height: 4px;
      border-radius: 50%;
      background: #8ab4f8;
    }

    .day-cell.selected {
      background: var(--primary-color, #a8c7fa);
      color: var(--text-primary-color, #ffffff);
      font-weight: 700;
    }

    .day-cell.selected::after {
      display: none;
    }
  `;

  protected updated(changedProps: Map<string, unknown>): void {
    super.updated(changedProps);
    if (changedProps.has('open') && this.open && this.selectedDate) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(this.selectedDate);
      if (m) {
        this.viewYear = Number(m[1]);
        this.viewMonth = Number(m[2]) - 1;
      }
    }
  }

  private _minYearMonth(): { year: number; month: number } {
    const now = new Date();
    let earliest: string | null = null;
    for (const d of this.activeDays) {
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

  private _maxYearMonth(): { year: number; month: number } {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  }

  private _canPrevMonth(): boolean {
    const min = this._minYearMonth();
    return this.viewYear * 12 + this.viewMonth > min.year * 12 + min.month;
  }

  private _canNextMonth(): boolean {
    const max = this._maxYearMonth();
    return this.viewYear * 12 + this.viewMonth < max.year * 12 + max.month;
  }

  private _animateMonthChange(direction: 1 | -1) {
    if (this._animTimer !== null) {
      window.clearTimeout(this._animTimer);
      this._animTimer = null;
    }

    // Slide current month out in the direction of travel
    this._gridTransition = 'transform 0.15s cubic-bezier(0.4, 0, 1, 1), opacity 0.13s ease';
    this._dragOffsetXUnit = '%';
    this._dragOffsetX = direction === 1 ? -100 : 100;
    this._gridOpacity = 0;

    this._animTimer = window.setTimeout(() => {
      this._animTimer = null;
      if (direction === 1) {
        if (this.viewMonth === 11) {
          this.viewMonth = 0;
          this.viewYear += 1;
        } else {
          this.viewMonth += 1;
        }
      } else {
        if (this.viewMonth === 0) {
          this.viewMonth = 11;
          this.viewYear -= 1;
        } else {
          this.viewMonth -= 1;
        }
      }

      // Position new month on the incoming side without transition
      this._gridTransition = 'none';
      this._dragOffsetXUnit = '%';
      this._dragOffsetX = direction === 1 ? 65 : -65;
      this._gridOpacity = 0;

      // Slide new month smoothly into place on the next frame
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          this._gridTransition =
            'transform 0.22s cubic-bezier(0, 0, 0.2, 1), opacity 0.18s ease';
          this._dragOffsetXUnit = 'px';
          this._dragOffsetX = 0;
          this._gridOpacity = 1;
        });
      });
    }, 145);
  }

  private _prevMonth() {
    if (!this._canPrevMonth()) return;
    this._animateMonthChange(-1);
  }

  private _nextMonth() {
    if (!this._canNextMonth()) return;
    this._animateMonthChange(1);
  }

  private _selectDay(dateStr: string) {
    this.dispatchEvent(
      new CustomEvent('date-selected', {
        detail: { date: dateStr },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private _close() {
    if (this._animTimer !== null) {
      window.clearTimeout(this._animTimer);
      this._animTimer = null;
    }
    this._dragOffsetY = 0;
    this._dragOffsetX = 0;
    this._dragOffsetXUnit = 'px';
    this._gridOpacity = 1;
    this._dragAxis = 'none';
    this._dragging = false;
    this._pointerActive = false;
    this._dragCaptured = false;
    this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
  }

  private _onPointerDown(e: PointerEvent) {
    const target = e.target as HTMLElement | null;
    if (target?.closest('.nav-btn')) {
      return;
    }
    this._pointerActive = true;
    this._dragCaptured = false;
    this._dragAxis = 'none';
    this._dragStartX = e.clientX;
    this._dragStartY = e.clientY;
    this._dragOffsetY = 0;
    this._dragOffsetX = 0;
  }

  private _onPointerMove(e: PointerEvent) {
    if (!this._pointerActive) return;
    const dx = e.clientX - this._dragStartX;
    const dy = e.clientY - this._dragStartY;

    if (this._dragAxis === 'none') {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      this._dragAxis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (this._dragAxis === 'y' && dy < 0) {
        this._dragAxis = 'none';
        return;
      }
      this._dragging = true;
      if (!this._dragCaptured) {
        this._dragCaptured = true;
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          // Ignore if pointer is no longer active
        }
      }
    }

    if (this._dragAxis === 'x') {
      const minX = this._canNextMonth() ? -220 : 0;
      const maxX = this._canPrevMonth() ? 220 : 0;
      this._dragOffsetXUnit = 'px';
      this._dragOffsetX = Math.max(minX, Math.min(maxX, dx));
      this._gridOpacity = Math.max(0.35, 1 - Math.abs(this._dragOffsetX) / 360);
    } else if (this._dragAxis === 'y') {
      this._dragOffsetY = Math.max(0, dy);
    }
  }

  private _onPointerUp() {
    if (!this._pointerActive) return;
    this._pointerActive = false;
    const axis = this._dragAxis;
    const offsetX = this._dragOffsetX;
    const offsetY = this._dragOffsetY;
    const wasDragging = this._dragging;

    this._dragging = false;
    this._dragCaptured = false;
    this._dragAxis = 'none';

    if (wasDragging && axis === 'x') {
      if (offsetX <= -50 && this._canNextMonth()) {
        this._nextMonth();
        this._dragOffsetY = 0;
        return;
      } else if (offsetX >= 50 && this._canPrevMonth()) {
        this._prevMonth();
        this._dragOffsetY = 0;
        return;
      }
      this._gridTransition = 'transform 0.2s cubic-bezier(0, 0, 0.2, 1), opacity 0.16s ease';
      this._dragOffsetXUnit = 'px';
      this._dragOffsetX = 0;
      this._gridOpacity = 1;
    } else if (wasDragging && axis === 'y' && offsetY > 80) {
      this._close();
      return;
    } else {
      this._dragOffsetXUnit = 'px';
      this._dragOffsetX = 0;
      this._gridOpacity = 1;
    }
    this._dragOffsetY = 0;
  }

  private _onWheel(e: WheelEvent) {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 4) {
      return;
    }
    e.preventDefault();
    const now = Date.now();
    if (now < this._wheelCooldownUntil) {
      return;
    }
    this._wheelAccumX += e.deltaX;
    if (this._wheelAccumX >= 45) {
      this._wheelAccumX = 0;
      this._wheelCooldownUntil = now + 320;
      this._nextMonth();
    } else if (this._wheelAccumX <= -45) {
      this._wheelAccumX = 0;
      this._wheelCooldownUntil = now + 320;
      this._prevMonth();
    }
  }

  render() {
    if (!this.open) return null;

    const firstDay = new Date(this.viewYear, this.viewMonth, 1).getDay();
    const daysInMonth = new Date(this.viewYear, this.viewMonth + 1, 0).getDate();
    const monthLabel = new Date(this.viewYear, this.viewMonth, 1).toLocaleDateString(undefined, {
      month: 'long',
      year: 'numeric',
    });

    const activeSet = new Set(this.activeDays);
    const cells: (number | null)[] = [
      ...Array.from({ length: firstDay }, () => null),
      ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
    ];

    return html`
      <div class="backdrop" @click=${this._close}>
        <div
          class="sheet ${this._dragging ? 'dragging' : ''}"
          style="transform: translateY(${this._dragOffsetY}px)"
          @click=${(e: Event) => e.stopPropagation()}
          @pointerdown=${this._onPointerDown}
          @pointermove=${this._onPointerMove}
          @pointerup=${this._onPointerUp}
          @pointercancel=${this._onPointerUp}
          @wheel=${this._onWheel}
        >
          <button
            class="handle-bar"
            aria-label="Minimize calendar"
            @click=${() => {
              if (this._dragOffsetY < 6) this._close();
            }}
          >
            <div class="handle"></div>
          </button>
          <div class="sheet-title">Select Date</div>

          <div class="month-row">
            <button
              class="nav-btn"
              ?disabled=${!this._canPrevMonth()}
              @click=${this._prevMonth}
              aria-label="Previous month"
            >
              &lsaquo;
            </button>
            <span>${monthLabel}</span>
            <button
              class="nav-btn"
              ?disabled=${!this._canNextMonth()}
              @click=${this._nextMonth}
              aria-label="Next month"
            >
              &rsaquo;
            </button>
          </div>

          <div class="grid-viewport">
            <div
              class="grid ${this._dragging && this._dragAxis === 'x' ? 'dragging' : ''}"
              style="transform: translateX(${this._dragOffsetX}${this._dragOffsetXUnit}); opacity: ${this._gridOpacity}; transition: ${this._gridTransition};"
            >
              ${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => html`<div class="weekday">${d}</div>`)}
              ${cells.map((day) => {
                if (!day) return html`<div></div>`;
                const mm = String(this.viewMonth + 1).padStart(2, '0');
                const dd = String(day).padStart(2, '0');
                const iso = `${this.viewYear}-${mm}-${dd}`;
                const hasEvents = activeSet.has(iso);
                const isSelected = iso === this.selectedDate;
                return html`
                  <button
                    class="day-cell ${hasEvents ? 'has-events' : ''} ${isSelected ? 'selected' : ''}"
                    @click=${() => this._selectDay(iso)}
                  >
                    ${day}
                  </button>
                `;
              })}
            </div>
          </div>
        </div>
      </div>
    `;
  }
}
