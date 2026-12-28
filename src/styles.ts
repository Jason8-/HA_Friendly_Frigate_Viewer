import { css } from 'lit';

export const cardStyles = css`
  :host {
    display: block;
    height: 100%;
    margin: 0;
    padding: 0;
    --hffv-pane-width: 390px;
    --hffv-bg: var(--ha-card-background, var(--card-background-color, #121316));
    --hffv-surface: var(--secondary-background-color, #1e2025);
    --hffv-surface-active: rgba(138, 180, 248, 0.22);
    --hffv-surface-active: color-mix(in srgb, var(--hffv-accent) 22%, var(--hffv-surface));
    --hffv-surface-active-text: var(--hffv-text);
    --hffv-surface-active-muted: var(--hffv-text-muted);
    --hffv-text: var(--primary-text-color, #f1f3f4);
    --hffv-text-muted: var(--secondary-text-color, #9aa0a6);
    --hffv-accent: var(--primary-color, #8ab4f8);
    --hffv-live-green: var(--success-color, #34a853);
    --hffv-danger: var(--error-color, #ea4335);
    --hffv-pill-bg: rgba(20, 22, 26, 0.72);
    --hffv-radius: 16px;
    font-family: var(--ha-font-family-body, Roboto, system-ui, -apple-system, sans-serif);
  }

  ha-card {
    background: var(--hffv-bg);
    color: var(--hffv-text);
    border-radius: var(--ha-card-border-radius, 16px);
    overflow: hidden;
    position: relative;
    display: flex;
    flex-direction: column;
    height: var(
      --hffv-card-height,
      calc(
        100vh - var(--header-height, 56px) - 24px - env(safe-area-inset-top, 0px) -
          env(safe-area-inset-bottom, 0px)
      )
    );
    height: var(
      --hffv-card-height,
      calc(
        100dvh - var(--header-height, 56px) - 24px - env(safe-area-inset-top, 0px) -
          env(safe-area-inset-bottom, 0px)
      )
    );
    min-height: min(
      460px,
      calc(
        100vh - var(--header-height, 56px) - 24px - env(safe-area-inset-top, 0px) -
          env(safe-area-inset-bottom, 0px)
      )
    );
    min-height: min(
      460px,
      calc(
        100dvh - var(--header-height, 56px) - 24px - env(safe-area-inset-top, 0px) -
          env(safe-area-inset-bottom, 0px)
      )
    );
  }

  .history-pane {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    min-width: 0;
  }

  /* Video Stage */
  .video-stage {
    position: relative;
    width: 100%;
    aspect-ratio: var(--hffv-aspect, 4 / 3);
    max-height: 48%;
    background: #000;
    flex-shrink: 0;
    overflow: hidden;
  }

  .video-stage:fullscreen,
  .video-stage.pseudo-fullscreen {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    height: 100dvh;
    max-height: 100vh;
    max-height: 100dvh;
    aspect-ratio: auto;
    z-index: 9999;
    background: #000;
  }

  .video-zoom-layer {
    width: 100%;
    height: 100%;
    transform-origin: center center;
    touch-action: none;
  }

  .video-stage video,
  .video-stage img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    background: #000;
  }

  .top-overlay {
    position: absolute;
    top: 12px;
    left: 12px;
    right: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    pointer-events: none;
    z-index: 3;
  }

  .status-pill {
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: var(--hffv-pill-bg);
    color: #fff;
    padding: 6px 12px;
    border-radius: 999px;
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0.01em;
  }

  .live-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--hffv-live-green);
    box-shadow: 0 0 8px var(--hffv-live-green);
  }

  .overlay-actions {
    pointer-events: auto;
    display: flex;
    gap: 8px;
  }

  .icon-pill-btn {
    width: 36px;
    height: 36px;
    padding: 0;
    border-radius: 50%;
    border: none;
    background: var(--hffv-pill-bg);
    color: #fff;
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .icon-pill-btn:hover {
    background: rgba(45, 48, 56, 0.9);
  }

  .clip-controls-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 18px 12px 10px;
    background: linear-gradient(transparent, rgba(0, 0, 0, 0.78));
    color: #fff;
    z-index: 3;
  }

  .clip-play-btn {
    width: 34px;
    height: 34px;
    padding: 0;
    border-radius: 50%;
    border: none;
    background: rgba(255, 255, 255, 0.16);
    color: #fff;
    display: grid;
    place-items: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .clip-play-btn:hover {
    background: rgba(255, 255, 255, 0.28);
  }

  .clip-time {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    flex-shrink: 0;
    opacity: 0.92;
  }

  .clip-range {
    flex: 1;
    min-width: 0;
    height: 4px;
    accent-color: var(--hffv-accent);
    cursor: pointer;
    margin: 0;
  }

  /* Toolbar */
  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px 8px;
    gap: 8px;
    flex-shrink: 0;
  }

  .date-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: var(--hffv-surface);
    color: var(--hffv-text);
    border: none;
    border-radius: 999px;
    padding: 8px 14px;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
  }

  .date-btn:hover {
    filter: brightness(1.08);
  }

  .toolbar-icons {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .tool-btn {
    width: 38px;
    height: 38px;
    padding: 0;
    border-radius: 50%;
    border: none;
    background: var(--hffv-surface);
    color: var(--hffv-text);
    display: grid;
    place-items: center;
    cursor: pointer;
  }

  .tool-btn.active {
    background: var(--hffv-accent);
    color: var(--text-primary-color, #121316);
  }

  /* Filter Chips */
  .filter-bar {
    display: flex;
    gap: 6px;
    padding: 0 14px 8px;
    overflow-x: auto;
    flex-shrink: 0;
  }

  .filter-chip {
    background: var(--hffv-surface);
    color: var(--hffv-text-muted);
    border: 1px solid var(--divider-color, rgba(255, 255, 255, 0.08));
    border-radius: 999px;
    padding: 5px 12px;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
    text-transform: capitalize;
  }

  .filter-chip.selected {
    background: var(--hffv-accent);
    color: var(--text-primary-color, #121316);
    border-color: transparent;
    font-weight: 600;
  }

  .search-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 14px 8px;
    padding: 6px 12px;
    background: var(--hffv-surface);
    border: 1px solid var(--divider-color, rgba(255, 255, 255, 0.1));
    border-radius: 12px;
    flex-shrink: 0;
  }

  .search-input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    color: var(--hffv-text);
    font-size: 14px;
    font-family: inherit;
    min-width: 0;
  }

  .search-input::placeholder {
    color: var(--hffv-text-muted);
  }

  .search-clear-btn {
    background: transparent;
    border: none;
    color: var(--hffv-text-muted);
    cursor: pointer;
    padding: 2px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  /* Scrollable Event Feed */
  .feed-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 4px 14px 84px;
    scrollbar-width: thin;
  }

  .day-header {
    font-size: 14px;
    font-weight: 600;
    color: var(--hffv-text);
    margin: 14px 2px 8px;
  }

  .event-card {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--hffv-surface);
    border-radius: 16px;
    padding: 8px;
    margin-bottom: 10px;
    cursor: pointer;
    transition: filter 0.15s ease, background 0.15s ease, transform 0.1s ease;
  }

  .event-card:hover {
    filter: brightness(1.06);
  }

  .event-card.selected {
    background: var(--hffv-surface-active);
    color: var(--hffv-surface-active-text);
    filter: none;
  }

  .event-thumb-wrap {
    position: relative;
    width: 84px;
    height: 64px;
    border-radius: 12px;
    overflow: hidden;
    flex-shrink: 0;
    background: #000;
  }

  .event-thumb {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    background: #000;
  }

  .thumb-speed-pill {
    position: absolute;
    left: 4px;
    bottom: 4px;
    background: var(--hffv-pill-bg);
    color: #fff;
    font-size: 10px;
    font-weight: 600;
    line-height: 1;
    padding: 3px 6px;
    border-radius: 999px;
    pointer-events: none;
    white-space: nowrap;
  }

  .event-meta {
    flex: 1;
    min-width: 0;
  }

  .event-title {
    font-size: 15px;
    font-weight: 500;
    text-transform: capitalize;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .event-ai {
    font-size: 12px;
    opacity: 0.85;
    margin-top: 2px;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .event-sub {
    font-size: 12px;
    color: var(--hffv-text-muted);
    margin-top: 3px;
  }

  .event-card.selected .event-sub {
    color: var(--hffv-surface-active-muted, var(--hffv-text-muted));
  }

  .event-more-btn {
    width: 34px;
    height: 34px;
    padding: 0;
    border-radius: 50%;
    border: none;
    background: var(--hffv-bg);
    color: var(--hffv-text);
    display: grid;
    place-items: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .event-more-btn.success {
    background: var(--hffv-live-green);
    color: #fff;
  }

  .event-more-btn.error {
    background: var(--hffv-danger);
    color: #fff;
  }

  @keyframes hffv-spin {
    to {
      transform: rotate(360deg);
    }
  }

  .spin {
    animation: hffv-spin 0.9s linear infinite;
  }

  /* Floating Bottom Pill */
  .floating-controls {
    position: absolute;
    bottom: 16px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 10px;
    z-index: 5;
    transition: bottom 0.15s ease;
  }

  ha-card:not(.wide).playing-clip .floating-controls {
    bottom: 72px;
  }

  .primary-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 46px;
    padding: 0 20px;
    border-radius: 999px;
    border: none;
    background: var(--primary-color, var(--hffv-accent, #03a9f4));
    color: var(--text-primary-color, #ffffff);
    font-size: 15px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
    transition: background 0.15s ease, color 0.15s ease;
  }

  .primary-pill-btn.talking {
    background: var(--hffv-live-green);
    color: #fff;
  }

  /* Empty / Error states */
  .empty-state {
    text-align: center;
    color: var(--hffv-text-muted);
    padding: 36px 16px;
    font-size: 14px;
  }

  .banner-error {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    background: rgba(234, 67, 53, 0.18);
    background: color-mix(in srgb, var(--hffv-danger) 18%, transparent);
    color: var(--hffv-danger);
    padding: 8px 14px;
    font-size: 12px;
    text-align: center;
  }

  .banner-retry-btn {
    border: 1px solid currentColor;
    background: transparent;
    color: inherit;
    border-radius: 999px;
    padding: 3px 10px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
  }

  .banner-retry-btn:hover {
    background: rgba(234, 67, 53, 0.18);
  }

  /* Mobile search collapse & Desktop split layout (driven by ResizeObserver .wide class) */
  ha-card:not(.wide).search-focused .video-stage {
    display: none;
  }

  ha-card.wide {
    display: grid;
    grid-template-columns: minmax(0, 1fr) var(--hffv-pane-width);
    grid-template-rows: 1fr;
    height: var(
      --hffv-card-height,
      calc(
        100vh - var(--header-height, 56px) - 24px - env(safe-area-inset-top, 0px) -
          env(safe-area-inset-bottom, 0px)
      )
    );
    height: var(
      --hffv-card-height,
      calc(
        100dvh - var(--header-height, 56px) - 24px - env(safe-area-inset-top, 0px) -
          env(safe-area-inset-bottom, 0px)
      )
    );
  }

  ha-card.wide .video-stage {
    height: 100%;
    max-height: 100%;
    aspect-ratio: auto;
  }

  ha-card.wide .history-pane {
    height: 100%;
    border-left: 1px solid var(--divider-color, rgba(255, 255, 255, 0.08));
  }

  ha-card.wide .floating-controls {
    left: auto;
    right: 0;
    width: var(--hffv-pane-width);
    justify-content: center;
    transform: none;
  }

  /* Short / mobile landscape viewports */
  @media (max-height: 520px) {
    :host {
      --hffv-pane-width: clamp(240px, 38vw, 340px);
    }

    ha-card {
      min-height: 0;
    }

    .toolbar {
      padding: 8px 10px 6px;
      gap: 6px;
    }

    .date-btn {
      padding: 6px 10px;
      font-size: 13px;
      gap: 6px;
    }

    .tool-btn {
      width: 34px;
      height: 34px;
    }

    .floating-controls {
      bottom: 10px;
    }

    .primary-pill-btn {
      height: 40px;
      padding: 0 16px;
      font-size: 14px;
    }
  }
`;
