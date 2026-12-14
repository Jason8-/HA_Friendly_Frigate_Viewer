# HA Friendly Frigate Viewer (`ha-friendly-frigate-viewer_doorbell-card`)

A **100% independent, Google Home / Nest-style** Lovelace custom card for Home Assistant + Frigate, built for public release via HACS.

## Desktop/Widescreen View
![Desktop/Widescreen View](https://github.com/user-attachments/assets/74120e42-171b-48ac-955f-83f74e34e786)

## Mobile/Narrowscreen View
![Mobile/Narrowscreen View](https://github.com/user-attachments/assets/b0ab7411-f10d-4d42-9b2d-02e68aa658c2)

## Features
- **Live Camera Feed + Two-Way Audio**: Connects via Frigate's `go2rtc` WebRTC proxy for low-latency ONVIF backchannel two-way audio (or falls back to Home Assistant's native WebRTC / HLS stream), automatically detecting backchannel capability and hiding the **Talk** button when unavailable. Supports **Tap to Toggle** or **Press & Hold** modes and automatically pauses streams/microphone when backgrounded.
- **Scrollable Event List & Recording-Aware Timeline**: Switch between a grouped event feed (`Today`, `Yesterday`, ...) with infinite scroll and dynamic date header tracking, or a vertical hour-by-hour timeline. Automatically detects whether Frigate has 24/7 continuous recordings enabled (showing 15-minute scrubbing slots) or event-only recordings.
- **Search, Filters & Client Caching**: Instant local caching of recent events, inline text search by detection label/description/name, and label filter chips.
- **Calendar Date Picker**: Swipeable/draggable bottom-sheet calendar highlighting days with recorded Frigate events for the selected camera.
- **Pinch-to-Zoom, Fullscreen & Clip Scrubbing**: Pointer-anchored pinch/wheel/double-tap zoom and pan, native/pseudo fullscreen, timeline scrubbing, clip downloads, and configurable auto-return to Live after a clip ends.
- **Event Actions**: Retain/star important clips in Frigate (`frigate/event/retain`), download MP4 clips, or regenerate AI descriptions (when using Home Assistant AI providers).
- **Pre-populated Generative AI Descriptions (Optional)**: Displays Frigate's built-in GenAI description if present, or optionally sends missing events to Home Assistant's native **AI Task** or **Conversation Agent** in the background.
- **Visual Setup Wizard**: Zero YAML or hardcoded keys required—configure camera, player, talk mode, doorbell sensor, and AI provider from the Home Assistant UI.
- **Doorbell Notification Blueprint**: Companion blueprint available in [HA-Friendly-Frigate-Doorbell-Notification](https://github.com/Jason8-/HA-Friendly-Frigate-Doorbell-Notification) to send high-priority live-preview notifications to phones when a `binary_sensor` or `event` doorbell entity triggers, deep-linking straight into `?live=1`.

---

## Requirements
- **Home Assistant** (2024.11+ recommended for native WebRTC `camera/webrtc/offer` and `camera/webrtc/get_client_config`)
- **Frigate** + the official **Frigate Home Assistant Integration** (`frigate-hass-integration`)
- **HTTPS** (or `localhost`) for browser/app microphone access when using two-way audio
- A camera configured with **go2rtc** backchannel audio in Frigate if using two-way talk

---

## Installation (HACS)
1. Click the quick-install button below (or open **HACS** → **Frontend** → **⋮** → **Custom repositories** and add `https://github.com/Jason8-/HA_Friendly_Frigate_Viewer` with category **Dashboard**):

   [![Open your Home Assistant instance and open a repository inside the Home Assistant Community Store.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=Jason8-&repository=HA_Friendly_Frigate_Viewer&category=plugin)

2. Install **HA Friendly Frigate Viewer** and reload your browser.
3. Add a new card to any dashboard, search for **HA Friendly Frigate Viewer: Doorbell Card** (or `custom:ha-friendly-frigate-viewer_doorbell-card`), and use the visual Setup Wizard.
Note: For a full-screen, screen-adaptive view, create a new Lovelace view as a "Panel (single card)".

---

## Doorbell Phone Notifications (Blueprint)
The doorbell notification blueprint is maintained in its own repository: **[HA-Friendly-Frigate-Doorbell-Notification](https://github.com/Jason8-/HA-Friendly-Frigate-Doorbell-Notification)**.

Click the button below to import [`ha-friendly-frigate-viewer_doorbell-call.yaml`](https://github.com/Jason8-/HA-Friendly-Frigate-Doorbell-Notification/blob/main/ha-friendly-frigate-viewer_doorbell-call.yaml) directly into Home Assistant:

[![Open your Home Assistant instance and show the blueprint import dialog with a specific blueprint pre-filled.](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FJason8-%2FHA-Friendly-Frigate-Doorbell-Notification%2Fblob%2Fmain%2Fha-friendly-frigate-viewer_doorbell-call.yaml)

Or import manually via **Settings → Automations & Scenes → Blueprints → Import Blueprint**:
```
https://github.com/Jason8-/HA-Friendly-Frigate-Doorbell-Notification/blob/main/ha-friendly-frigate-viewer_doorbell-call.yaml
```
Select your doorbell `binary_sensor` or `event` entity, Frigate `camera`, phone `notify` targets, optional alert title/message, and the dashboard path containing this card (e.g. `/lovelace/doorbell?live=1`).

---

## Configuration Options (Visual Editor & YAML)
| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `camera_entity` | `string` | **Required** | Frigate `camera.*` entity in Home Assistant |
| `doorbell_entity` | `string` | — | Optional `binary_sensor.*` or `event.*` for doorbell ring |
| `frigate_camera_name` | `string` | Auto-inferred | Override if Frigate camera name differs from HA entity |
| `frigate_instance_id` | `string` | Auto-discovered | Override if you run multiple Frigate instances |
| `fill_height` | `boolean` | `true` | Fill available viewport height in dashboard view |
| `aspect_ratio` | `string` | `'4 / 3'` | Video container aspect ratio CSS value (e.g. `'16 / 9'`) |
| `live_player` | `'webrtc' \| 'ha_stream'` | `'webrtc'` | Live video player mode |
| `go2rtc_url` | `string` | — | Optional direct `go2rtc` HTTP(S) base URL for WebRTC |
| `ice_servers` | `RTCIceServer[]` | Auto / STUN fallback | Optional custom WebRTC STUN/TURN servers (YAML) |
| `two_way_audio` | `boolean` | `true` | Enable WebRTC microphone `Talk` button when supported |
| `talk_mode` | `'toggle' \| 'hold'` | `'toggle'` | Tap-to-toggle or press-and-hold to talk |
| `default_muted` | `boolean` | `true` | Start live feed muted |
| `clip_idle_return_seconds` | `number` | `30` | Return to live view N seconds after clip playback ends (`0` = off) |
| `default_view` | `'list' \| 'timeline'` | `'list'` | Default history view |
| `labels_filter` | `string[]` | All labels | Default Frigate detection labels filter |
| `max_events` | `number` | `50` | Page size for Frigate event queries and infinite scroll |
| `ai_provider` | `'none' \| 'frigate_genai' \| 'ha_ai_task' \| 'ha_conversation'` | `'none'` | Optional AI event description source |
| `ai_entity` | `string` | — | Target `ai_task.*` or `conversation.*` entity |
| `ai_prepopulate_limit` | `number` | `10` | Recent events to pre-populate with AI descriptions |
| `ai_prompt` | `string` | — | Custom prompt for AI descriptions |

---

## Development
```bash
npm install
npm test
npm run build
```
The compiled bundle is written to `dist/ha-friendly-frigate-viewer_doorbell-card.js`.

## License
[MIT](LICENSE)
