import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { FrigateDoorbellCardConfig, HomeAssistant } from './types';

@customElement('ha-friendly-frigate-viewer_doorbell-card-editor')
export class FrigateDoorbellCardEditor extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @state() private _config!: FrigateDoorbellCardConfig;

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
        name: 'clip_pre_seconds',
        selector: { number: { min: 0, max: 60, step: 1, mode: 'box' } },
      },
      {
        name: 'clip_post_seconds',
        selector: { number: { min: 0, max: 60, step: 1, mode: 'box' } },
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
        name: 'hide_label_with_sub_label',
        selector: { boolean: {} },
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
      clip_pre_seconds: 'Event Clip Pre-Roll (Seconds Before Event, Default 5)',
      clip_post_seconds: 'Event Clip Post-Roll (Seconds After Event, Default 5)',
      default_view: 'Default History View',
      hide_label_with_sub_label: 'Hide Category When Sub-Label Is Present (Default On)',
      ai_provider: 'Generative AI Descriptions',
      ai_entity: 'Home Assistant AI / Conversation Entity',
      ai_prepopulate_limit: 'Pre-populate AI Descriptions (Recent Events)',
      ai_prompt: 'Custom AI Prompt (Optional)',
    };
    return labels[schema.name] ?? schema.name;
  };

  render() {
    if (!this.hass || !this._config) return null;

    const editorData: FrigateDoorbellCardConfig = {
      ...this._config,
      hide_label_with_sub_label: this._config.hide_label_with_sub_label ?? true,
    };

    return html`
      <div class="editor-container">
        <div class="hint">
          Select your Frigate camera and optional AI provider. Zero third-party dependencies or
          hardcoded keys—all streams, events, recordings, and AI calls use Home Assistant and
          Frigate directly.
        </div>
        <ha-form
          .hass=${this.hass}
          .data=${editorData}
          .schema=${this._getSchema()}
          .computeLabel=${this._computeLabel}
          @value-changed=${this._valueChanged}
        ></ha-form>
      </div>
    `;
  }
}
