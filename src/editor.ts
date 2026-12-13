import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { FrigateDoorbellCardConfig, HomeAssistant } from './types';

@customElement('ha-friendly-frigate-viewer_doorbell-card-editor')
export class FrigateDoorbellCardEditor extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @state() private _config!: FrigateDoorbellCardConfig;
  @state() private _copiedSnippet = false;

  static styles = css`
    .editor-container {
      display: flex;
      flex-direction: column;
      gap: 16px;
      padding: 8px 0;
    }

    .hint {
      font-size: 12px;
      color: var(--secondary-text-color);
      line-height: 1.4;
    }

    .genai-note {
      border: 1px solid var(--divider-color, rgba(255, 255, 255, 0.12));
      border-radius: 10px;
      padding: 12px;
      background: var(--secondary-background-color, rgba(255, 255, 255, 0.04));
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .genai-note-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 13px;
      font-weight: 500;
    }

    .genai-status {
      font-size: 11px;
      font-weight: 600;
      color: var(--success-color, #4caf50);
    }

    .copy-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid var(--divider-color, rgba(255, 255, 255, 0.16));
      background: var(--card-background-color, transparent);
      color: var(--primary-text-color);
      font-size: 12px;
      cursor: pointer;
    }

    .copy-btn:hover {
      background: rgba(255, 255, 255, 0.08);
    }

    .yaml-snippet {
      margin: 0;
      padding: 10px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.25);
      font-family: var(--code-font-family, monospace);
      font-size: 11.5px;
      line-height: 1.45;
      overflow-x: auto;
      white-space: pre;
      user-select: all;
    }
  `;

  public setConfig(config: FrigateDoorbellCardConfig): void {
    this._config = { ...config };
  }

  private _valueChanged(ev: CustomEvent<{ value: FrigateDoorbellCardConfig }>): void {
    const newConfig = ev.detail.value;
    this._config = newConfig;
    this.dispatchEvent(
      new CustomEvent('config-changed', {
        detail: { config: newConfig },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private _getSchema() {
    const aiProvider = this._config?.ai_provider ?? 'none';
    const twoWayAudio = this._config?.two_way_audio ?? true;

    const baseSchema: Record<string, unknown>[] = [
      {
        name: 'camera_entity',
        required: true,
        selector: { entity: { domain: ['camera'] } },
      },
      {
        name: 'doorbell_entity',
        selector: { entity: { domain: ['binary_sensor', 'event'] } },
      },
      {
        name: 'frigate_camera_name',
        selector: { text: {} },
      },
      {
        name: 'fill_height',
        selector: { boolean: {} },
      },
      {
        name: 'live_player',
        selector: {
          select: {
            mode: 'dropdown',
            options: [
              { value: 'webrtc', label: 'WebRTC (Low Latency + Two-Way Audio)' },
              { value: 'ha_stream', label: 'Home Assistant Native Stream (HLS / Auto)' },
            ],
          },
        },
      },
      {
        name: 'go2rtc_url',
        selector: { text: {} },
      },
      {
        name: 'two_way_audio',
        selector: { boolean: {} },
      },
    ];

    if (twoWayAudio) {
      baseSchema.push({
        name: 'talk_mode',
        selector: {
          select: {
            mode: 'dropdown',
            options: [
              { value: 'toggle', label: 'Tap to Toggle (Default)' },
              { value: 'hold', label: 'Press & Hold to Talk' },
            ],
          },
        },
      });
    }

    baseSchema.push(
      {
        name: 'default_muted',
        selector: { boolean: {} },
      },
      {
        name: 'clip_idle_return_seconds',
        selector: { number: { min: 0, max: 600, step: 5, mode: 'box' } },
      },
      {
        name: 'default_view',
        selector: {
          select: {
            mode: 'dropdown',
            options: [
              { value: 'list', label: 'Event List (Default)' },
              { value: 'timeline', label: 'Vertical Timeline' },
            ],
          },
        },
      },
      {
        name: 'ai_provider',
        selector: {
          select: {
            mode: 'dropdown',
            options: [
              { value: 'none', label: 'Disabled (Show Frigate Labels Only)' },
              { value: 'frigate_genai', label: 'Frigate Built-in GenAI' },
              { value: 'ha_ai_task', label: 'Home Assistant AI Task' },
              { value: 'ha_conversation', label: 'Home Assistant Conversation Agent' },
            ],
          },
        },
      },
    );

    if (aiProvider === 'ha_ai_task') {
      baseSchema.push({
        name: 'ai_entity',
        selector: { entity: { domain: ['ai_task'] } },
      });
    } else if (aiProvider === 'ha_conversation') {
      baseSchema.push({
        name: 'ai_entity',
        selector: { entity: { domain: ['conversation'] } },
      });
    }

    if (aiProvider !== 'none' && aiProvider !== 'frigate_genai') {
      baseSchema.push(
        {
          name: 'ai_prepopulate_limit',
          selector: { number: { min: 1, max: 50, mode: 'box' } },
        },
        {
          name: 'ai_prompt',
          selector: { text: { multiline: true } },
        },
      );
    }

    return baseSchema;
  }

  private _computeLabel = (schema: { name: string }): string => {
    const labels: Record<string, string> = {
      camera_entity: 'Camera Entity (Frigate)',
      doorbell_entity: 'Doorbell Press Sensor (Optional)',
      frigate_camera_name: 'Frigate Camera Name Override (Optional)',
      fill_height: 'Fill Available Screen Height',
      live_player: 'Live Video Player',
      go2rtc_url: 'Frigate go2rtc URL for Two-Way Audio (Optional, e.g. https://...)',
      two_way_audio: 'Enable Two-Way Audio (WebRTC / HTTPS required)',
      talk_mode: 'Talk Button Behavior',
      default_muted: 'Start Live Feed Muted',
      clip_idle_return_seconds: 'Return to Live After Clip Ends (Seconds, 0 = Off)',
      default_view: 'Default History View',
      ai_provider: 'Generative AI Descriptions',
      ai_entity: 'Home Assistant AI / Conversation Entity',
      ai_prepopulate_limit: 'Pre-populate AI Descriptions (Recent Events)',
      ai_prompt: 'Custom AI Prompt (Optional)',
    };
    return labels[schema.name] ?? schema.name;
  };

  private static readonly _REST_COMMAND_YAML = [
    'rest_command:',
    '  frigate_regenerate_description:',
    '    url: "http://FRIGATE_HOST:5000/api/events/{{ event_id }}/description/regenerate?force=true"',
    '    method: PUT',
  ].join('\n');

  private async _copyRestCommandYaml(): Promise<void> {
    try {
      await navigator.clipboard.writeText(FrigateDoorbellCardEditor._REST_COMMAND_YAML);
      this._copiedSnippet = true;
      window.setTimeout(() => {
        this._copiedSnippet = false;
      }, 2500);
    } catch {
      // Clipboard API may be unavailable in insecure contexts
    }
  }

  render() {
    if (!this.hass || !this._config) return null;

    const isFrigateGenAi = (this._config.ai_provider ?? 'none') === 'frigate_genai';
    const hasRestCommand = Boolean(
      this.hass.services?.rest_command?.frigate_regenerate_description,
    );

    return html`
      <div class="editor-container">
        <div class="hint">
          Select your Frigate camera and optional AI provider. Zero third-party dependencies or
          hardcoded keys—all streams, events, recordings, and AI calls use Home Assistant and
          Frigate directly.
        </div>
        <ha-form
          .hass=${this.hass}
          .data=${this._config}
          .schema=${this._getSchema()}
          .computeLabel=${this._computeLabel}
          @value-changed=${this._valueChanged}
        ></ha-form>
        ${isFrigateGenAi
          ? html`
              <div class="genai-note">
                <div class="genai-note-header">
                  <span>
                    Optional: Regenerate GenAI via <code>configuration.yaml</code>
                  </span>
                  <button
                    type="button"
                    class="copy-btn"
                    title="Copy configuration.yaml snippet to clipboard"
                    @click=${this._copyRestCommandYaml}
                  >
                    <ha-icon
                      icon=${this._copiedSnippet ? 'mdi:check' : 'mdi:content-copy'}
                      style="--mdc-icon-size: 14px;"
                    ></ha-icon>
                    <span>${this._copiedSnippet ? 'Copied!' : 'Copy'}</span>
                  </button>
                </div>
                <div class="hint">
                  Home Assistant's Frigate integration doesn't proxy the GenAI regenerate endpoint.
                  To enable the regenerate button on events, add this to
                  <code>configuration.yaml</code> (replace <code>FRIGATE_HOST</code> with your
                  Frigate IP/hostname) and restart Home Assistant:
                </div>
                <pre class="yaml-snippet">${FrigateDoorbellCardEditor._REST_COMMAND_YAML}</pre>
                ${hasRestCommand
                  ? html`<div class="genai-status">
                      ✓ rest_command.frigate_regenerate_description detected
                    </div>`
                  : null}
              </div>
            `
          : null}
      </div>
    `;
  }
}