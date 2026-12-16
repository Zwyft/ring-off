export interface Camera {
  id: string
  name: string
  stream: string
  device_id?: string | null
  has_snapshot?: boolean
}

export interface DeviceState {
  id: string
  type: 'camera' | 'chime'
  location_id: string
  battery_level?: number | null
  firmware?: string | null
  last_update?: string | null
  wifi_network?: string | null
  wifi_signal?: number | null
}

export type DeviceStates = Record<string, DeviceState>

export interface RingEvent {
  id: string
  device_id: string
  location_id: string
  kind: 'motion' | 'ding'
  timestamp: string
  person_detected?: boolean
}

export interface Clip {
  device_id: string
  filename: string
  path: string
  size: number
  created: string
  kind: 'motion' | 'ding'
}

export interface HAEntity {
  entity_id: string
  state: string
  attributes: { friendly_name?: string; [key: string]: unknown }
}

export interface Settings {
  ha_url: string
  ha_token_set: boolean
  record_motion: boolean
  record_ding: boolean
  record_duration: number
  retention_days: number
  notify_url: string
  public_url: string
  notify_on_motion: boolean
  notify_on_ding: boolean
  notify_on_low_battery: boolean
  low_battery_threshold: number
  notify_on_connection_lost: boolean
  prewake_seconds: number
  ha_entity_filter: string
  app_password_set: boolean
  aidot_username: string
  aidot_password_set: boolean
  aidot_country: string
}

export interface LightAction {
  on: boolean
  brightness?: number | null
  cct?: number | null
  rgbw?: number[] | null
  effect?: string | null
}

export interface LightSchedule {
  id?: string
  enabled: boolean
  time: string
  days: number[]
  action: LightAction
}

export interface Light {
  id: string
  name: string
  model: string
  online: boolean
  on: boolean
  brightness: number
  cct: number
  cct_min: number
  cct_max: number
  rgbw: number[]
  supports_color: boolean
  supports_cct: boolean
  effect: string
  mode?: 'effect' | 'white' | 'color'
  effects: string[]
  ip: string
  manual_ip: string
  schedules: LightSchedule[]
  triggers: { motion: boolean; ding: boolean }
}

export interface LightsState {
  configured: boolean
  status: string
  error: string
  lights: Light[]
}

export interface AidotCountry {
  id: string
  name: string
  region: string
}

export interface Status {
  ring_configured: boolean
  ha_configured: boolean
}

export type HttpsHealthStatus = 'ok' | 'expiring' | 'expired' | 'off' | 'error'

export interface HealthStatus {
  ring: {
    signed_in: boolean
  }
  https: {
    status: HttpsHealthStatus
    expires_at: string | null
    days_left: number | null
    error: string | null
  }
}

export interface AppStatus {
  auth_required: boolean
  authenticated: boolean
}

export interface SetupState {
  complete: boolean
  ring_authenticated: boolean
  app_password_set: boolean
  cameras_found: number
}

export interface PreflightCheck {
  key: string
  label: string
  ok: boolean
  required: boolean
  hint: string | null
}

export interface Preflight {
  ok: boolean
  checks: PreflightCheck[]
}

export interface DiscoveredDevice {
  device_id: string
  name: string
  enabled?: boolean
  battery_level?: number | null
  wifi_signal?: number | null
  has_snapshot: boolean
}

export interface Discovered {
  ring_authenticated: boolean
  mqtt_connected: boolean
  cameras: DiscoveredDevice[]
  chimes: DiscoveredDevice[]
}
