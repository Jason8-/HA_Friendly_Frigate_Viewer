import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';

@customElement('hffv-calendar-sheet')
export class FdcCalendarSheet extends LitElement {
  @property({ type: Boolean }) open = false;
  @property({ type: String }) selectedDate = ''; // YYYY-MM-DD
  @property({ type: Array }) activeDays: string[] = [];

  @state() private viewYear = new Date().getFullYear();
  @state() private viewMonth = new Date().getMonth(); // 0-indexed

  static styles = css`
    .backdrop {
      position: absolute;
      inset: 0;
      background: rgba(0, 0, 0, 0.55);
      z-index: 20;
      display: flex;
      align-items: flex-end;
    }

    .sheet {
      width: 100%;
      background: #1e2025;
      color: #f1f3f4;
      border-top-left-radius: 22px;
      border-top-right-radius: 22px;
      padding: 10px 18px 22px;
      box-sizing: border-box;
      box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.5);
    }

    .handle {
      width: 36px;
      height: 4px;
      border-radius: 2px;
      background: #5f6368;
      margin: 0 auto 14px;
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

    .grid {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 6px;
      text-align: center;
    }

    .weekday {
      font-size: 12px;
      color: #9aa0a6;
      padding-bottom: 6px;
    }

    .day-cell {
      height: 38px;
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
      background: #a8c7fa;
      color: #062e6f;
      font-weight: 700;
    }

    .day-cell.selected::after {
      display: none;
    }
  `;

  private _prevMonth() {
    if (this.viewMonth === 0) {
      this.viewMonth = 11;
      this.viewYear -= 1;
    } else {
      this.viewMonth -= 1;
    }
  }

  private _nextMonth() {
    if (this.viewMonth === 11) {
      this.viewMonth = 0;
      this.viewYear += 1;
    } else {
      this.viewMonth += 1;
    }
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
    this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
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
        <div class="sheet" @click=${(e: Event) => e.stopPropagation()}>
          <div class="handle"></div>
          <div class="sheet-title">Select Date</div>

          <div class="month-row">
            <button class="nav-btn" @click=${this._prevMonth} aria-label="Previous month">&lsaquo;</button>
            <span>${monthLabel}</span>
            <button class="nav-btn" @click=${this._nextMonth} aria-label="Next month">&rsaquo;</button>
          </div>

          <div class="grid">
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
    `;
  }
}
