import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'

export type PreviewMode = 'effect' | 'white' | 'color'

interface Props {
  online: boolean
  on: boolean
  brightness: number
  cct: number
  rgbw: number[]
  effect: string
  mode: PreviewMode
}

type RGB = [number, number, number]

const ZONE_COUNT = 50

// AiDot "Firefly" LScript (p_3084): the stick has 8 columns x 6 side zones
// plus 2 top zones. Each 50 ms frame lights exactly one side zone.
const GRID_COLS = 8
const GRID_ROWS = 6
const SIDE_HEIGHT = 1.67
const SIDE_ZONE_COUNT = GRID_COLS * GRID_ROWS
// Each zone is drawn as a block of texels so bilinear filtering only softens
// the zone edge a little instead of blurring one whole zone into the next.
const GRID_TEX_SCALE = 4
const GRID_TEX_COLS = GRID_COLS * GRID_TEX_SCALE
const GRID_TEX_ROWS = GRID_ROWS * GRID_TEX_SCALE
const TOP_TEX_WIDTH = 32
const FIREFLY_FRAME_MS = 50
const FIREFLY_SPEED = 128
const FIREFLY_PALETTE: [number, RGB][] = [
  [0, [1, 0, 0]],
  [128, [0, 1, 0]],
  [255, [0, 0, 1]],
]

function clamp(value: number, lo = 0, hi = 1) {
  return Math.max(lo, Math.min(hi, value))
}

function fract(value: number) {
  return value - Math.floor(value)
}

function mod(value: number, divisor: number) {
  return ((value % divisor) + divisor) % divisor
}

function smoothstep(a: number, b: number, x: number) {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const k = clamp(t)
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)]
}

function sin8(phase: number) {
  const p = ((phase % 256) + 256) % 256
  return Math.round((Math.sin((p * Math.PI * 2) / 256) + 1) * 127.5)
}

function fireflyPaletteColor(index: number): RGB {
  for (let i = 0; i < FIREFLY_PALETTE.length - 1; i++) {
    const [posA, rgbA] = FIREFLY_PALETTE[i]
    const [posB, rgbB] = FIREFLY_PALETTE[i + 1]
    if (index <= posB) {
      const t = posB === posA ? 0 : clamp((index - posA) / (posB - posA))
      return mixRgb(rgbA, rgbB, t)
    }
  }
  return FIREFLY_PALETTE[FIREFLY_PALETTE.length - 1][1]
}

function fireflyFrame(elapsedMs: number) {
  // Direct port of onFrame/onRender in the AiDot p_3084 script.
  const t = elapsedMs / (18 - Math.floor(FIREFLY_SPEED / 16))
  const x = ((Math.floor(t / 14) % GRID_COLS) + GRID_COLS) % GRID_COLS
  const yWave = sin8(t * 5) + sin8(t * 4) + sin8(t * 2)
  const y = clamp(Math.floor(((765 - yWave) * (GRID_ROWS - 1)) / 765), 0, GRID_ROWS - 1)
  const colorIndex = clamp(Math.floor((y * 255) / (GRID_ROWS - 1) + 0.5), 0, 255)
  return { x, y, color: fireflyPaletteColor(colorIndex) }
}

type ByteRgb = [number, number, number]
type ScriptEffectKind = 'firefly' | 'heart' | 'smile' | 'campfire' | 'coals' | 'rainbow-spin' | 'icefire' | 'lava' | 'lightning' | 'autumn' | 'halo' | 'twinkle' | 'aurora' | 'sunset' | 'warm' | 'golden' | 'gentle' | 'meteor' | 'spark' | 'seawave' | 'oxygen' | 'color-preset' | 'fading' | 'breath' | 'meteor-shower' | 'ivory' | 'slant' | 'glowfall' | 'static' | 'hover' | 'afterglow' | 'swirl' | 'party' | 'drop' | 'serenity' | 'smooth' | 'radiance' | 'flare' | 'x-shape' | 'cross' | 'heartbeat' | 'spaceship' | 'stacker' | 'jump' | 'ripple' | 'vibe' | 'honey' | 'shimmer' | 'brilliance' | 'ember-glow' | 'halloween-coral' | 'halloween-venom' | 'halloween-eye' | 'halloween-demon' | 'halloween-pumpkin' | 'halloween-eyes' | 'halloween-drift' | 'halloween-spiral' | 'halloween-circle' | 'halloween-stagger' | 'halloween-magic' | 'christmas-blink' | 'christmas-cane' | 'christmas-glowmerry' | 'christmas-honey' | 'christmas-dance' | 'christmas-surge' | 'christmas-jump' | 'christmas-sweep' | 'valentine-sweet' | 'valentine-berry' | 'valentine-velvet' | 'valentine-blush' | 'winter' | 'spring' | 'thanksgiving' | 'thanksgiving-spread' | 'grinch' | 'red-blue' | 'red-green' | 'yellow-purple' | 'purple-green' | 'purple-yellow' | 'pink-yellow' | 'orange-red' | 'orange-cyan' | 'pink-green' | 'green-red' | 'orange-blue' | 'cyan-red' | 'blue-red' | 'super-bowl' | 'independence-leap' | 'easter-jump' | 'summer' | 'bloom' | 'new-year-cheer' | 'candy' | 'st-patricks-day' | 'twilight' | 'sky' | 'surround' | 'cotton' | 'aurae' | 'oblique' | 'current' | 'spin' | 'glimmer' | 'drift' | 'wip' | 'lumina' | 'surge' | 'spiral' | 'cherry' | 'glowtide' | 'flick' | 'kindle' | 'wick'

const COALS_FRAME_MS = 24
const FADING_FRAME_MS = 50
const BREATH_FRAME_MS = 24
const METEOR_SHOWER_FRAME_MS = 33
const IVORY_FRAME_MS = 50
const SLANT_FRAME_MS = 16
const GLOWFALL_FRAME_MS = 50
const LIGHTNING_FRAME_MS = 30
const AUTUMN_FRAME_MS = 80
const HALO_FRAME_MS = 50
const AURORA_FRAME_MS = 60
const SUNSET_FRAME_MS = 16
const WARM_FRAME_MS = 16
const GOLDEN_FRAME_MS = 16
const GENTLE_FRAME_MS = 40
const METEOR_FRAME_MS = 60
const SEAWAVE_FRAME_MS = 40
const OXYGEN_FRAME_MS = 40
const CAMPFIRE_FRAME_MS = 24
const RAINBOW_SPIN_FRAME_MS = 24
const RAINBOW_SPIN_SPEED = 255
const LAVA_FRAME_MS = 40
const LAVA_INDEX_MAP = [2, 1, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 11, 10, 9, 8, 7, 6, 5, 4, 2]
const HOVER_FRAME_MS = 16
const AFTERGLOW_FRAME_MS = 80
const SWIRL_FRAME_MS = 80
const PARTY_FRAME_MS = 33
const DROP_FRAME_MS = 50
const SERENITY_FRAME_MS = 16
const SMOOTH_FRAME_MS = 16
const RADIANCE_FRAME_MS = 50
const FLARE_FRAME_MS = 12
const XSHAPE_FRAME_MS = 50
const CROSS_FRAME_MS = 60
const HEARTBEAT_FRAME_MS = 40
const SPACESHIP_FRAME_MS = 80
const STACKER_FRAME_MS = 24
const JUMP_FRAME_MS = 80
const RIPPLE_FRAME_MS = 33
const VIBE_FRAME_MS = 33
const HONEY_FRAME_MS = 50
const SHIMMER_FRAME_MS = 50
const BRILLIANCE_FRAME_MS = 50
const EMBER_GLOW_FRAME_MS = 50
const HALLOWEEN_CORAL_FRAME_MS = 24
const HALLOWEEN_VENOM_FRAME_MS = 40
const HALLOWEEN_EYE_FRAME_MS = 50
const HALLOWEEN_DEMON_FRAME_MS = 30
const HALLOWEEN_PUMPKIN_FRAME_MS = 50
const HALLOWEEN_EYES_FRAME_MS = 50
const HALLOWEEN_DRIFT_FRAME_MS = 50
const HALLOWEEN_SPIRAL_FRAME_MS = 60
const HALLOWEEN_CIRCLE_FRAME_MS = 20
const SWEEP_FRAME_MS = 24
const HALLOWEEN_MAGIC_FRAME_MS = 100
const CHRISTMAS_BLINK_FRAME_MS = 33
const CHRISTMAS_CANE_FRAME_MS = 20
const CHRISTMAS_GLOWMERRY_FRAME_MS = 40
const CHRISTMAS_HONEY_FRAME_MS = 24
const CHRISTMAS_DANCE_FRAME_MS = 50
const CHRISTMAS_SURGE_FRAME_MS = 40
const CHRISTMAS_JUMP_FRAME_MS = 25
const VALENTINE_SWEET_FRAME_MS = 30
const VALENTINE_BERRY_FRAME_MS = 24
const VALENTINE_VELVET_FRAME_MS = 80
const VALENTINE_BLUSH_FRAME_MS = 80
const WINTER_FRAME_MS = 80
const SPRING_FRAME_MS = 100
const THANKSGIVING_FRAME_MS = 40
const THANKSGIVING_SPREAD_FRAME_MS = 60
const GRINCH_FRAME_MS = 24
const PAIR_FRAME_MS = 30
const SUPER_BOWL_FRAME_MS = 50
const INDEPENDENCE_LEAP_FRAME_MS = 80
const JUMP_FLASH_FRAME_MS = 40
const CANDY_FRAME_MS = 40
const SKY_FRAME_MS = 40
const SURROUND_FRAME_MS = 24
const COTTON_FRAME_MS = 60
const FLOW_SHIFT_FRAME_MS = 60
const DRIFT_FRAME_MS = 40
const LUMINA_FRAME_MS = 24
const SURGE_FRAME_MS = 100
const SPIRAL_FRAME_MS = 40
const FLICK_FRAME_MS = 50
const KINDLE_FRAME_MS = 33

const CAMPFIRE_PALETTE: [number, ByteRgb][] = [
  [0, [0, 0, 0]],
  [46, [18, 0, 0]],
  [96, [113, 0, 0]],
  [108, [142, 3, 1]],
  [119, [175, 17, 1]],
  [146, [213, 44, 2]],
  [174, [255, 82, 4]],
  [188, [255, 115, 4]],
  [202, [255, 156, 4]],
  [218, [255, 203, 4]],
  [234, [255, 255, 4]],
  [244, [255, 255, 71]],
  [255, [255, 255, 255]],
]

const COALS_PALETTE: [number, ByteRgb][] = [
  [0, [40, 0, 0]],
  [40, [100, 8, 0]],
  [80, [160, 16, 0]],
  [160, [200, 24, 0]],
  [255, [255, 32, 0]],
]

const ICEFIRE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 247, 247]],
  [127, [255, 247, 247]],
  [255, [0, 123, 255]],
]

const TWINKLE_PALETTE: [number, ByteRgb][] = [
  [0, [184, 4, 0]],
  [60, [184, 4, 0]],
  [65, [144, 44, 2]],
  [125, [144, 44, 2]],
  [130, [4, 96, 2]],
  [190, [4, 96, 2]],
  [195, [7, 7, 88]],
  [255, [7, 7, 88]],
]

const AUTUMN_COLORS: ByteRgb[] = [
  [255, 160, 30],
  [255, 100, 10],
  [255, 70, 5],
  [255, 180, 40],
  [220, 80, 10],
  [255, 130, 20],
]

const HALO_PALETTE: [number, ByteRgb][] = [
  [0, [255, 140, 0]],
  [19, [255, 140, 0]],
  [39, [255, 140, 0]],
  [58, [255, 153, 0]],
  [78, [255, 153, 0]],
  [98, [255, 153, 0]],
  [117, [255, 166, 0]],
  [137, [255, 179, 0]],
  [156, [255, 179, 0]],
  [176, [255, 179, 0]],
  [196, [255, 184, 54]],
  [215, [255, 184, 54]],
  [235, [255, 184, 54]],
  [255, [255, 184, 54]],
]

const AURORA_PALETTE: [number, ByteRgb][] = [
  [0, [0, 255, 100]],
  [128, [0, 255, 0]],
  [192, [128, 0, 128]],
  [255, [0, 100, 255]],
]

const SUNSET_COLORS: ByteRgb[] = [
  [120, 10, 0],
  [255, 80, 0],
  [255, 140, 20],
  [255, 140, 0],
]

const WARM_COLORS: ByteRgb[] = [
  [200, 120, 0],
  [255, 200, 20],
  [255, 220, 60],
  [255, 230, 80],
]

const GOLDEN_COLORS: ByteRgb[] = [
  [110, 8, 0],
  [210, 55, 0],
  [255, 125, 18],
  [255, 205, 120],
]

const SPARK_PALETTE: [number, ByteRgb][] = [
  [0, [255, 81, 0]],
  [36, [255, 81, 0]],
  [72, [255, 81, 0]],
  [109, [255, 81, 0]],
  [145, [255, 81, 0]],
  [182, [255, 81, 0]],
  [218, [255, 81, 0]],
  [255, [255, 106, 0]],
]

const METEOR_COLORS: ByteRgb[] = [
  [180, 30, 30],
  [180, 150, 0],
  [180, 80, 0],
  [40, 80, 180],
  [120, 40, 180],
  [30, 180, 150],
]

const METEOR_SHOWER_COLORS: ByteRgb[] = [
  [190, 225, 255],
  [235, 248, 255],
  [145, 195, 255],
  [205, 235, 255],
  [170, 210, 255],
  [245, 250, 255],
]

const FADING_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [128, [0, 255, 0]],
  [255, [0, 0, 255]],
]

const SLANT_COLORS: ByteRgb[] = [
  [120, 70, 0],
  [200, 150, 0],
  [255, 210, 0],
  [255, 220, 0],
]

const GENTLE_INDEX_MAP = [2, 1, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 11, 10, 9, 8, 7, 6, 5, 4, 3]

const AFTERGLOW_PALETTE: [number, ByteRgb][] = [
  [0, [255, 50, 0]],
  [42, [255, 80, 0]],
  [85, [255, 110, 0]],
  [128, [255, 130, 0]],
  [170, [255, 150, 0]],
  [212, [255, 160, 0]],
  [255, [255, 170, 0]],
]

const SWIRL_PALETTE: [number, ByteRgb][] = [
  [0, [255, 210, 0]],
  [60, [255, 150, 0]],
  [140, [255, 80, 0]],
  [210, [255, 50, 0]],
  [255, [255, 210, 0]],
]

const PARTY_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [128, [0, 255, 0]],
  [255, [0, 0, 255]],
]

const RADIANCE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [128, [255, 255, 0]],
  [255, [255, 255, 255]],
]

const RIPPLE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [128, [0, 255, 0]],
  [255, [0, 0, 255]],
]

const VIBE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [128, [0, 0, 255]],
  [255, [128, 0, 128]],
]

const HONEY_PALETTE: [number, ByteRgb][] = [
  [0, [255, 147, 41]],
  [128, [255, 87, 34]],
  [255, [255, 215, 0]],
]

const SHIMMER_PALETTE: [number, ByteRgb][] = [
  [0, [255, 111, 0]],
  [21, [255, 128, 0]],
  [42, [255, 128, 0]],
  [63, [255, 128, 0]],
  [85, [255, 128, 0]],
  [106, [255, 128, 0]],
  [127, [255, 153, 0]],
  [148, [255, 153, 0]],
  [170, [255, 153, 0]],
  [191, [255, 183, 0]],
  [212, [255, 183, 0]],
  [233, [255, 183, 0]],
  [255, [255, 191, 0]],
]

const BRILLIANCE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [85, [0, 0, 255]],
  [170, [255, 255, 0]],
  [255, [255, 165, 0]],
]

const EMBER_GLOW_PALETTE: [number, ByteRgb][] = [
  [0, [255, 80, 20]],
  [128, [255, 40, 0]],
  [255, [255, 0, 0]],
]

const JUMP_COLORS: ByteRgb[] = [
  [255, 192, 203],
  [255, 105, 180],
  [255, 0, 0],
  [220, 20, 60],
  [128, 0, 128],
  [75, 0, 130],
  [0, 0, 255],
  [65, 105, 225],
  [173, 216, 230],
  [255, 255, 255],
  [240, 248, 255],
  [255, 228, 225],
]

const HALLOWEEN_VENOM_PALETTE: [number, ByteRgb][] = [
  [0, [240, 160, 20]],
  [40, [30, 120, 255]],
  [80, [220, 140, 15]],
  [127, [10, 40, 150]],
  [128, [0, 220, 60]],
  [180, [0, 130, 25]],
  [220, [0, 240, 90]],
  [255, [0, 220, 60]],
]

// Shared by Halloween-Eyes, Valentine-Sweet, and Christmas-Dance.
const RED_GREEN_BLUE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [128, [0, 255, 0]],
  [255, [0, 0, 255]],
]

const HALLOWEEN_DEMON_PALETTE: [number, ByteRgb][] = [
  [0, [170, 0, 255]],
  [64, [30, 5, 40]],
  [128, [5, 180, 20]],
  [192, [30, 5, 40]],
  [255, [170, 0, 255]],
]

const HALLOWEEN_MAGIC_PALETTE: [number, ByteRgb][] = [
  [0, [85, 0, 171]],
  [31, [181, 0, 75]],
  [63, [232, 23, 0]],
  [95, [171, 119, 0]],
  [127, [171, 85, 0]],
  [159, [242, 0, 14]],
  [191, [143, 0, 113]],
  [223, [0, 7, 249]],
  [255, [85, 0, 171]],
]

const VALENTINE_BLUSH_PALETTE: [number, ByteRgb][] = [
  [0, [255, 100, 0]],
  [64, [255, 192, 203]],
  [128, [128, 0, 128]],
  [192, [139, 0, 0]],
  [255, [255, 100, 0]],
]

const VALENTINE_VELVET_COLORS: ByteRgb[] = [
  [255, 64, 128],
  [220, 30, 80],
  [180, 0, 60],
]

const CHRISTMAS_JUMP_COLORS: ByteRgb[] = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0],
]

const SPRING_COLORS: ByteRgb[] = [
  [255, 120, 180],
  [80, 220, 80],
  [255, 150, 220],
  [20, 200, 140],
  [255, 100, 160],
  [140, 255, 120],
]

const WINTER_COLORS: ByteRgb[] = [
  [20, 60, 180],
  [80, 180, 255],
  [210, 240, 255],
  [255, 255, 255],
  [150, 230, 255],
  [40, 120, 220],
]

const THANKSGIVING_PALETTE: [number, ByteRgb][] = [
  [0, [255, 120, 30]],
  [64, [218, 165, 32]],
  [128, [139, 69, 19]],
  [192, [255, 99, 71]],
]

const THANKSGIVING_SPREAD_PALETTE: [number, ByteRgb][] = [
  [0, [255, 255, 255]],
  [85, [255, 215, 0]],
  [170, [255, 165, 0]],
  [255, [139, 69, 19]],
]

const SUPER_BOWL_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [255, [0, 0, 255]],
]

const EASTER_JUMP_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [51, [204, 0, 255]],
  [102, [255, 184, 0]],
  [153, [51, 255, 0]],
  [204, [0, 20, 255]],
  [255, [204, 0, 255]],
]

const SUMMER_PALETTE: [number, ByteRgb][] = [
  [0, [38, 255, 0]],
  [255, [255, 252, 74]],
]

const BLOOM_PALETTE: [number, ByteRgb][] = [
  [0, [255, 25, 0]],
  [127, [255, 0, 230]],
  [255, [229, 255, 0]],
]

const ST_PATRICKS_PALETTE: [number, ByteRgb][] = [
  [0, [38, 255, 0]],
  [255, [150, 255, 125]],
]

const COTTON_PALETTE: [number, ByteRgb][] = [
  [0, [255, 123, 0]],
  [31, [255, 178, 122]],
  [63, [255, 178, 122]],
  [95, [255, 137, 74]],
  [127, [255, 137, 74]],
  [159, [255, 137, 74]],
  [191, [255, 140, 69]],
  [223, [255, 140, 69]],
  [255, [255, 140, 69]],
]

const AURAE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 128, 0]],
  [85, [255, 106, 0]],
  [170, [255, 132, 0]],
  [255, [255, 174, 0]],
]

const OBLIQUE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 183, 0]],
  [85, [255, 174, 0]],
  [170, [255, 123, 0]],
  [255, [255, 115, 0]],
]

const CURRENT_PALETTE: [number, ByteRgb][] = [
  [0, [255, 149, 43]],
  [36, [255, 145, 0]],
  [72, [255, 187, 128]],
  [109, [255, 166, 23]],
  [145, [255, 143, 69]],
  [182, [255, 143, 69]],
  [218, [255, 143, 69]],
  [255, [255, 111, 0]],
]

const SPIN_PALETTE: [number, ByteRgb][] = [
  [0, [255, 85, 85]],
  [51, [255, 221, 51]],
  [102, [51, 153, 255]],
  [153, [186, 85, 211]],
  [204, [255, 105, 180]],
  [255, [255, 85, 85]],
]

const GLIMMER_PALETTE: [number, ByteRgb][] = [
  [0, [255, 136, 0]],
  [51, [255, 149, 0]],
  [102, [255, 149, 0]],
  [153, [255, 153, 0]],
  [204, [255, 157, 0]],
  [255, [255, 94, 0]],
]

const DRIFT_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [128, [255, 128, 0]],
  [255, [255, 255, 0]],
]

const WICK_PALETTE: [number, ByteRgb][] = [
  [0, [255, 128, 0]],
  [36, [255, 136, 0]],
  [72, [255, 136, 0]],
  [109, [255, 136, 0]],
  [145, [255, 136, 0]],
  [182, [255, 136, 0]],
  [218, [255, 132, 0]],
  [255, [255, 149, 0]],
]

const WIP_PALETTE: [number, ByteRgb][] = [
  [0, [255, 111, 0]],
  [28, [255, 111, 0]],
  [56, [255, 111, 0]],
  [85, [255, 111, 0]],
  [113, [255, 111, 0]],
  [141, [255, 111, 0]],
  [170, [255, 136, 0]],
  [198, [255, 136, 0]],
  [226, [255, 136, 0]],
  [255, [255, 136, 0]],
]

const LUMINA_PALETTE: [number, ByteRgb][] = [
  [0, [255, 170, 0]],
  [85, [255, 145, 0]],
  [170, [255, 187, 0]],
  [255, [255, 170, 0]],
]

const SURGE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 136, 0]],
  [85, [255, 140, 0]],
  [170, [255, 170, 0]],
  [255, [255, 191, 0]],
]

const SPIRAL_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 0]],
  [127, [0, 255, 0]],
  [255, [255, 0, 0]],
]

const GLOWTIDE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 145, 0]],
  [28, [255, 149, 0]],
  [56, [255, 140, 0]],
  [85, [255, 153, 0]],
  [113, [255, 101, 5]],
  [141, [255, 101, 5]],
  [170, [255, 111, 0]],
  [198, [255, 145, 71]],
  [226, [255, 175, 143]],
  [255, [255, 207, 189]],
]

const CHERRY_PALETTE: [number, ByteRgb][] = [
  [0, [255, 106, 0]],
  [17, [255, 106, 0]],
  [34, [255, 119, 0]],
  [51, [255, 119, 0]],
  [68, [255, 47, 0]],
  [85, [255, 47, 0]],
  [102, [255, 47, 0]],
  [119, [255, 72, 0]],
  [136, [255, 72, 0]],
  [153, [255, 72, 0]],
  [170, [255, 72, 0]],
  [187, [255, 72, 0]],
  [204, [255, 72, 0]],
  [221, [255, 72, 0]],
  [238, [255, 72, 0]],
  [255, [255, 72, 0]],
]

const FLICK_PALETTE: [number, ByteRgb][] = [
  [0, [255, 128, 0]],
  [63, [255, 98, 0]],
  [127, [255, 157, 0]],
  [191, [255, 157, 0]],
  [255, [255, 119, 0]],
]

const KINDLE_PALETTE: [number, ByteRgb][] = [
  [0, [255, 132, 0]],
  [21, [255, 132, 0]],
  [42, [255, 132, 0]],
  [63, [255, 132, 0]],
  [85, [255, 132, 0]],
  [106, [255, 128, 0]],
  [127, [255, 128, 0]],
  [148, [255, 140, 0]],
  [170, [255, 126, 46]],
  [191, [255, 123, 0]],
  [212, [255, 123, 0]],
  [233, [255, 123, 0]],
  [255, [255, 111, 0]],
]

// The 13 two-colour pair effects share one LScript. All use intensity 2,
// speed 25, offset 5 and 30 ms frames; only their two palette colours differ.
const PAIR_FLAME_PALETTES: Record<string, [ByteRgb, ByteRgb]> = {
  'red-blue': [[255, 0, 0], [0, 72, 255]],
  'red-green': [[255, 0, 68], [64, 255, 0]],
  'yellow-purple': [[255, 230, 0], [123, 0, 255]],
  'purple-green': [[132, 0, 255], [4, 255, 0]],
  'purple-yellow': [[140, 0, 255], [255, 200, 0]],
  'pink-yellow': [[255, 0, 225], [255, 200, 0]],
  'orange-red': [[255, 136, 0], [255, 0, 25]],
  'orange-cyan': [[255, 123, 0], [0, 255, 119]],
  'pink-green': [[255, 0, 251], [0, 255, 8]],
  'green-red': [[0, 255, 13], [255, 0, 85]],
  'orange-blue': [[255, 132, 0], [0, 55, 255]],
  'cyan-red': [[0, 234, 255], [255, 0, 64]],
  'blue-red': [[0, 51, 255], [255, 0, 0]],
}

function scriptEffectKindFor(name: string): ScriptEffectKind | null {
  switch (name.trim().toLowerCase()) {
    case 'firefly': return 'firefly'
    case 'heart': return 'heart'
    case 'smile': return 'smile'
    case 'campfire': return 'campfire'
    case 'coals': return 'coals'
    case 'rainbow spin': return 'rainbow-spin'
    case 'icefire': return 'icefire'
    case 'lava': return 'lava'
    case 'lightning': return 'lightning'
    case 'autumn': return 'autumn'
    case 'halo': return 'halo'
    case 'twinkle': return 'twinkle'
    case 'aurora': return 'aurora'
    case 'sunset': return 'sunset'
    case 'warm': return 'warm'
    case 'golden': return 'golden'
    case 'gentle': return 'gentle'
    case 'meteor': return 'meteor'
    case 'spark': return 'spark'
    case 'seawave': return 'seawave'
    case 'oxygen': return 'oxygen'
    case 'fading': return 'fading'
    case 'breath': return 'breath'
    case 'meteor shower': return 'meteor-shower'
    case 'ivory': return 'ivory'
    case 'slant': return 'slant'
    case 'glowfall': return 'glowfall'
    case 'orange':
    case 'purple':
    case 'blue':
    case 'green':
    case 'pink':
    case 'cyan':
    case 'red':
    case 'amber':
    case 'gold':
    case 'dawn':
    case 'ember':
    case 'warmth':
    case 'hearth':
    case 'alabaster':
    case 'moonlight': return 'color-preset'
    case 'static': return 'static'
    case 'hover': return 'hover'
    case 'afterglow': return 'afterglow'
    case 'swirl': return 'swirl'
    case 'party': return 'party'
    case 'drop': return 'drop'
    case 'serenity': return 'serenity'
    case 'smooth': return 'smooth'
    case 'radiance': return 'radiance'
    case 'flare': return 'flare'
    case 'x-shape': return 'x-shape'
    case 'cross': return 'cross'
    case 'heartbeat': return 'heartbeat'
    case 'spaceship': return 'spaceship'
    case 'stacker': return 'stacker'
    case 'jump': return 'jump'
    case 'ripple': return 'ripple'
    case 'vibe': return 'vibe'
    case 'honey': return 'honey'
    case 'shimmer': return 'shimmer'
    case 'brilliance': return 'brilliance'
    case 'ember glow': return 'ember-glow'
    case 'halloween-coral': return 'halloween-coral'
    case 'halloween-venom': return 'halloween-venom'
    case 'halloween-eye': return 'halloween-eye'
    case 'halloween-demon': return 'halloween-demon'
    case 'halloween-pumpkin': return 'halloween-pumpkin'
    case 'halloween-eyes': return 'halloween-eyes'
    case 'halloween-drift': return 'halloween-drift'
    case 'halloween-spiral': return 'halloween-spiral'
    case 'halloween-circle': return 'halloween-circle'
    case 'halloween-stagger': return 'halloween-stagger'
    case 'halloween-magic': return 'halloween-magic'
    case 'christmas-blink': return 'christmas-blink'
    case 'christmas-cane': return 'christmas-cane'
    case 'christmas-glowmerry': return 'christmas-glowmerry'
    case 'christmas-honey': return 'christmas-honey'
    case 'christmas-dance': return 'christmas-dance'
    case 'christmas-surge': return 'christmas-surge'
    case 'christmas-grinch': return 'twinkle'
    case 'christmas-jump': return 'christmas-jump'
    case 'christmas-sweep': return 'christmas-sweep'
    case 'valentine-sweet': return 'valentine-sweet'
    case 'valentine-berry': return 'valentine-berry'
    case 'valentine- velvet': return 'valentine-velvet'
    case 'valentine-blush': return 'valentine-blush'
    case 'winter': return 'winter'
    case 'spring': return 'spring'
    case 'thanksgiving': return 'thanksgiving'
    case 'thanksgiving-spread': return 'thanksgiving-spread'
    case 'grinch': return 'grinch'
    case 'independence-celebrate': return 'jump'
    case 'diffuse': return 'thanksgiving-spread'
    case 'red-blue': return 'red-blue'
    case 'red-green': return 'red-green'
    case 'yellow-purple': return 'yellow-purple'
    case 'purple-green': return 'purple-green'
    case 'purple-yellow': return 'purple-yellow'
    case 'pink-yellow': return 'pink-yellow'
    case 'orange-red': return 'orange-red'
    case 'orange-cyan': return 'orange-cyan'
    case 'pink-green': return 'pink-green'
    case 'green-red': return 'green-red'
    case 'orange-blue': return 'orange-blue'
    case 'cyan-red': return 'cyan-red'
    case 'blue-red': return 'blue-red'
    case 'super bowl': return 'super-bowl'
    case 'independence-leap': return 'independence-leap'
    case 'easter-jump': return 'easter-jump'
    case 'summer': return 'summer'
    case 'bloom': return 'bloom'
    case 'new year-cheer': return 'new-year-cheer'
    case 'candy': return 'candy'
    case "st. patrick's day": return 'st-patricks-day'
    case 'twilight': return 'twilight'
    case 'sky': return 'sky'
    case 'surround': return 'surround'
    case 'cotton': return 'cotton'
    case 'aurae': return 'aurae'
    case 'oblique': return 'oblique'
    case 'current': return 'current'
    case 'spin': return 'spin'
    case 'glimmer': return 'glimmer'
    case 'drift': return 'drift'
    case 'wip': return 'wip'
    case 'lumina': return 'lumina'
    case 'surge': return 'surge'
    case 'spiral': return 'spiral'
    case 'cherry': return 'cherry'
    case 'glowtide': return 'glowtide'
    case 'flick': return 'flick'
    case 'kindle': return 'kindle'
    case 'wick': return 'wick'
    default: return null
  }
}

function randInt(min: number, max: number) {
  return min + Math.floor(Math.random() * (max - min + 1))
}

function paletteColorBytes(stops: [number, ByteRgb][], value: number): ByteRgb {
  if (value <= stops[0][0]) return stops[0][1]
  for (let i = 0; i < stops.length - 1; i++) {
    const [posA, rgbA] = stops[i]
    const [posB, rgbB] = stops[i + 1]
    if (value <= posB) {
      const t = posB === posA ? 0 : (value - posA) / (posB - posA)
      return [
        Math.floor(lerp(rgbA[0], rgbB[0], t)),
        Math.floor(lerp(rgbA[1], rgbB[1], t)),
        Math.floor(lerp(rgbA[2], rgbB[2], t)),
      ]
    }
  }
  return stops[stops.length - 1][1]
}

export function pixelArtFrame(kind: 'heart' | 'smile', elapsedMs: number): RGB[] {
  // Direct port of the AiDot Heart / Smile LScripts (100 ms frames).
  const frameDuration = 100
  const speedFrames = kind === 'heart' ? 3 : 4
  const frameIndex = Math.floor(elapsedMs / frameDuration)
  const shift = Math.floor(frameIndex / speedFrames) % GRID_COLS
  const foreground: RGB = kind === 'heart' ? [1, 0, 0] : [1, 0, 180 / 255]
  const background: RGB = kind === 'heart' ? [1, 1, 0] : [0, 1, 0]
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    if (index >= SIDE_ZONE_COUNT) {
      colors[index] = background
      continue
    }
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const localX = (x - shift + GRID_COLS) % GRID_COLS
    let isShape = false
    if (kind === 'heart') {
      isShape = (y === 1 && localX >= 2 && localX <= 4) ||
        (y === 2 && localX >= 1 && localX <= 5) ||
        (y === 3 && localX >= 2 && localX <= 4) ||
        (y === 4 && localX === 3)
    } else {
      isShape = ((y === 1 || y === 2) && (localX === 3 || localX === 5)) ||
        (y === 3 && (localX === 2 || localX === 6)) ||
        (y === 4 && localX >= 3 && localX <= 5)
    }
    colors[index] = isShape ? foreground : background
  }
  return colors
}

function hsvToRgb(h: number, s: number, v: number): RGB {
  const hue = ((((h % 1) + 1) % 1) * 6)
  const c = v * s
  const x = c * (1 - Math.abs((hue % 2) - 1))
  const m = v - c
  let r = 0
  let g = 0
  let b = 0
  if (hue < 1) { r = c; g = x }
  else if (hue < 2) { r = x; g = c }
  else if (hue < 3) { g = c; b = x }
  else if (hue < 4) { g = x; b = c }
  else if (hue < 5) { r = x; b = c }
  else { r = c; b = x }
  return [r + m, g + m, b + m]
}

export function rainbowSpinFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Rainbow Spin LScript (speed 255, 24 ms frames).
  const period = Math.max(1, RAINBOW_SPIN_SPEED * 4)
  const frameMs = Math.floor(elapsedMs / RAINBOW_SPIN_FRAME_MS) * RAINBOW_SPIN_FRAME_MS
  const time = ((((frameMs % period) + period) % period) / period)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const hue = ((((time + index / ZONE_COUNT) % 1) + 1) % 1)
    colors[index] = hsvToRgb(hue, 1, 1)
  }
  return colors
}

function smoother01(x: number) {
  const v = clamp(x, 0, 1)
  return v * v * v * (v * (v * 6 - 15) + 10)
}

function easeCosCycle(p: number) {
  return 0.5 - 0.5 * Math.cos(2 * Math.PI * clamp(p, 0, 1))
}

export class LavaSim {
  private twinkleSpeed: number
  private prevW: (number | undefined)[] = new Array(ZONE_COUNT).fill(undefined)
  private prevV: (number | undefined)[] = new Array(ZONE_COUNT).fill(undefined)

  constructor(twinkleSpeedParam = 50) {
    // AiDot Lava default twinkleSpeed = 50, 40 ms frames.
    this.twinkleSpeed = (twinkleSpeedParam / 100) * 2.0
  }

  tick(ptsMs: number): RGB[] {
    const speedFactor = 0.5 + 1.8 * this.twinkleSpeed
    const tNorm = ((((ptsMs % 10000) + 10000) % 10000) / 10000) * speedFactor
    const aW = 0.10 + 0.10 * (this.twinkleSpeed * 0.5)
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      const logical = LAVA_INDEX_MAP[index % LAVA_INDEX_MAP.length] ?? (index % 12)
      const u = logical / 11
      const phase = ((((u + tNorm) % 1) + 1) % 1)
      const base = smoother01(easeCosCycle(phase))
      const wOraw = clamp(Math.pow(base, 1.18) - 0.02, 0, 1)
      const wO = this.emaW(index, wOraw, aW)
      const wR = 1 - wO
      const h = 0.12 * clamp(wO, 0, 1)
      let v = 0.97 * wR + 0.99 * wO
      if (v > 0.99) v = 0.99
      v = this.emaV(index, v, 0.12)
      colors[index] = hsvToRgb(h, 1, v)
    }
    return colors
  }

  private emaW(index: number, x: number, a: number) {
    const p = this.prevW[index]
    if (p === undefined) {
      this.prevW[index] = x
      return x
    }
    const y = p + (x - p) * a
    this.prevW[index] = y
    return y
  }

  private emaV(index: number, v: number, a: number) {
    const p = this.prevV[index]
    if (p === undefined) {
      this.prevV[index] = v
      return v
    }
    const y = p + (v - p) * a
    this.prevV[index] = y
    return y
  }
}

export function autumnFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Autumn LScript (80 ms frames).
  const frameIndex = Math.floor(elapsedMs / AUTUMN_FRAME_MS)
  const gradientHeight = 40
  const offset = mod(-1 - frameIndex, gradientHeight)
  const count = AUTUMN_COLORS.length
  const seg = gradientHeight / (count - 1)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const y = mod(mod(index, GRID_ROWS) - offset, gradientHeight)
    let i = Math.floor(y / seg) + 1
    if (i >= count) i = count - 1
    const t = (y % seg) / seg
    const a = AUTUMN_COLORS[i - 1]
    const b = AUTUMN_COLORS[i]
    colors[index] = [
      Math.floor(lerp(a[0], b[0], t)) / 255,
      Math.floor(lerp(a[1], b[1], t)) / 255,
      Math.floor(lerp(a[2], b[2], t)) / 255,
    ]
  }
  return colors
}

export function haloFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Halo LScript (50 ms frames, default intensity 100).
  const frameMs = Math.floor(elapsedMs / HALO_FRAME_MS) * HALO_FRAME_MS
  const scale = 100 + 2
  const t = frameMs * 0.01
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const noise = (Math.sin((x * scale + t) * 0.05) + Math.sin((y * scale + t) * 0.05)) * 0.5
    const z = clamp(Math.floor((noise + 1) * 127.5), 0, 255)
    const [r, g, b] = paletteColorBytes(HALO_PALETTE, z)
    colors[index] = [r / 255, g / 255, b / 255]
  }
  return colors
}

export class LightningSim {
  private readonly pixels: number[] = new Array(ZONE_COUNT).fill(0)
  private readonly delayFactor: number
  private readonly resetDelayFactor = 500
  private readonly fade = 15
  private readonly boltMin = Math.floor(ZONE_COUNT / 12)
  private readonly boltMax = Math.ceil(ZONE_COUNT / 5)
  private x = 0
  private timer = 0
  private lastPts = 0

  constructor(speed = 9) {
    // AiDot Lightning default speed 9, 30 ms frames.
    let s = speed
    if (s < 0 || s > 10) s = 10
    this.delayFactor = ((s - 0) * (100 - 2000)) / (10 - 0) + 2000
  }

  tick(ptsMs: number): RGB[] {
    if (ptsMs < this.lastPts) this.lastPts = ptsMs
    const delta = ptsMs - this.lastPts
    this.lastPts = ptsMs
    for (let i = 0; i < ZONE_COUNT; i++) {
      this.pixels[i] = this.pixels[i] - (this.pixels[i] * this.fade * (delta / 1000))
    }
    this.timer -= delta
    if (this.timer <= 0) {
      let boltSize = this.boltMin + randInt(1, this.boltMax - this.boltMin)
      while (boltSize > 0 && this.x < ZONE_COUNT) {
        this.pixels[this.x] = 1
        this.x += 1
        boltSize -= 1
      }
      this.timer = randInt(1, Math.floor(this.delayFactor / 5)) + this.delayFactor
      if (this.x >= ZONE_COUNT) {
        this.x = 0
        this.timer = randInt(1, this.resetDelayFactor) + this.resetDelayFactor / 3
      }
    }
    return this.pixels.map(v => {
      const c = clamp(v)
      return [c, c, c] as RGB
    })
  }
}

export function auroraFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Aurora LScript (60 ms frames, default speed 15, intensity 90).
  const frameIndex = Math.floor(elapsedMs / AURORA_FRAME_MS)
  const speed = Math.floor(15 / 256 * 50 + 0.5) + 1
  const offset = (speed * (frameIndex + 1)) % 256
  const intensity = 90 / 255
  const density = 0.5 + intensity * intensity * 49.5
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const pos = Math.floor(index * density + offset) % 256
    const [r, g, b] = paletteColorBytes(AURORA_PALETTE, pos)
    colors[index] = [r / 255, g / 255, b / 255]
  }
  return colors
}

function smooth01(t: number) {
  const x = clamp(t, 0, 1)
  return x * x * (3 - 2 * x)
}

function fireplaceGradientColor(layer: number, table: ByteRgb[]): RGB {
  const x = mod(layer, 4)
  let a: ByteRgb
  let b: ByteRgb
  let t: number
  if (x < 1) {
    a = table[0]; b = table[1]; t = x
  } else if (x < 2) {
    a = table[1]; b = table[2]; t = x - 1
  } else if (x < 3) {
    a = table[2]; b = table[3]; t = x - 2
  } else {
    a = table[3]; b = table[0]; t = x - 3
  }
  const s = smooth01(t)
  return [
    Math.floor(lerp(a[0], b[0], s)) / 255,
    Math.floor(lerp(a[1], b[1], s)) / 255,
    Math.floor(lerp(a[2], b[2], s)) / 255,
  ]
}

export function sunsetFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Sunset LScript (16 ms frames, 12 s cycle).
  const frameMs = Math.floor(elapsedMs / SUNSET_FRAME_MS) * SUNSET_FRAME_MS
  const t = mod(frameMs, 12000) / 12000
  const rise = t * 4
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const row = index >= SIDE_ZONE_COUNT ? GRID_ROWS : GRID_ROWS - 1 - (index % GRID_ROWS)
    colors[index] = fireplaceGradientColor(row / 2.1 + rise, SUNSET_COLORS)
  }
  return colors
}

function warmFireFrame(elapsedMs: number, frameMsDuration: number, table: ByteRgb[]): RGB[] {
  const frameMs = Math.floor(elapsedMs / frameMsDuration) * frameMsDuration
  const t = mod(frameMs, 22000) / 22000
  const rise = t * 4
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    let row: number
    let col: number
    if (index >= SIDE_ZONE_COUNT) {
      row = GRID_ROWS + 0.35
      col = index - SIDE_ZONE_COUNT
    } else {
      col = Math.floor(index / GRID_ROWS)
      row = GRID_ROWS - 1 - (index % GRID_ROWS)
    }
    const layer = rise + row / 3.1 + col * 0.03
    colors[index] = fireplaceGradientColor(layer, table)
  }
  return colors
}

export function warmFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Warm LScript (16 ms frames, 22 s cycle).
  return warmFireFrame(elapsedMs, WARM_FRAME_MS, WARM_COLORS)
}

export function goldenFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Golden LScript (16 ms frames, 22 s cycle).
  return warmFireFrame(elapsedMs, GOLDEN_FRAME_MS, GOLDEN_COLORS)
}

export function seawaveFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Seawave LScript (40 ms frames, default speed 128).
  const frameMs = Math.floor(elapsedMs / SEAWAVE_FRAME_MS) * SEAWAVE_FRAME_MS
  const tGlobal = mod(frameMs, 3000) / 3000
  const blue: RGB = [0, 0, 255 / 255]
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const pos = index % 4
    if (pos === 0 || pos === 3) {
      colors[index] = blue
    } else {
      const wavePos = fract(tGlobal + index * 0.02)
      let w = sin8(Math.floor(wavePos * 255)) / 255
      w = w * w
      colors[index] = [0, Math.floor(255 * w + 0.5) / 255, 0]
    }
  }
  return colors
}

export function oxygenFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Oxygen LScript (40 ms frames).
  const frameMs = Math.floor(elapsedMs / OXYGEN_FRAME_MS) * OXYGEN_FRAME_MS
  const tGlobal = mod(frameMs, 3000) / 3000
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const pos = index % 4
    if (pos === 0 || pos === 3) {
      colors[index] = [0, 0, 0]
    } else {
      let wavePos = tGlobal + index * 0.02
      if (wavePos >= 1) wavePos -= 1
      let w = sin8(wavePos * 255) / 255
      w = w * w
      colors[index] = hsvToRgb(0.33, 1, w)
    }
  }
  return colors
}

const RED_PRESET_PALETTE: [number, ByteRgb][] = [
  [0, [255, 0, 153]],
  [127, [255, 0, 4]],
  [255, [255, 21, 0]],
]

const COLOR_PRESET_RGB: Record<string, ByteRgb> = {
  orange: [255, 50, 0],
  purple: [180, 0, 255],
  blue: [135, 206, 235],
  green: [100, 220, 60],
  pink: [255, 105, 180],
  cyan: [0, 255, 255],
  red: paletteColorBytes(RED_PRESET_PALETTE, 128),
  amber: [255, 170, 20],
  gold: [255, 210, 30],
  dawn: [255, 147, 41],
  ember: [255, 120, 20],
  warmth: [255, 170, 80],
  hearth: [255, 180, 110],
  alabaster: [255, 200, 140],
  moonlight: [255, 235, 220],
}

export function colorPresetFrame(name: string): RGB[] {
  // Direct port of the AiDot named color LScripts: top two zones only.
  const bytes = COLOR_PRESET_RGB[name.trim().toLowerCase()] ?? [0, 0, 0]
  const rgb: RGB = [bytes[0] / 255, bytes[1] / 255, bytes[2] / 255]
  const colors: RGB[] = Array.from({ length: ZONE_COUNT }, () => [0, 0, 0] as RGB)
  colors[48] = rgb
  colors[49] = rgb
  return colors
}

export class GentleSim {
  private readonly ks: (number | undefined)[] = new Array(ZONE_COUNT).fill(undefined)
  private readonly r: (number | undefined)[] = new Array(ZONE_COUNT).fill(undefined)
  private readonly g: (number | undefined)[] = new Array(ZONE_COUNT).fill(undefined)
  private readonly b: (number | undefined)[] = new Array(ZONE_COUNT).fill(undefined)

  tick(ptsMs: number): RGB[] {
    // Direct port of the AiDot Gentle LScript (40 ms frames, default wind 50).
    const duration = 30000
    const windSpeed = (50 / 100) * 2.0
    const total = GENTLE_INDEX_MAP.length
    const tRaw = (mod(ptsMs, duration) / duration) * windSpeed
    const f0 = mod(tRaw * 0.7 + 0.25, 1) * 2
    const tri = f0 <= 1 ? f0 : 2 - f0
    const b = 0.5 - 0.5 * Math.cos(Math.PI * tri)
    const b2 = 1 - b
    const feather = 0.36
    const featherSoft = feather * 1.8
    const softK = 0.45
    const speedN = clamp(windSpeed * 0.5, 0, 1)
    const aK = 0.18 + 0.28 * (1 - speedN)
    const aC = 0.10 + 0.18 * Math.pow(speedN, 1.05)
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      const i0 = index >= 1 && index <= total ? index - 1 : index
      const logical = GENTLE_INDEX_MAP[(i0 % total + total) % total] ?? (i0 % 12)
      const u = logical / 11
      const d1 = u - b
      const d2 = u - b2
      const wLeftCore = smooth01(0.5 + clamp((-d1) / (2 * feather), -0.5, 0.5))
      const wRightCore = smooth01(0.5 + clamp(d1 / (2 * feather), -0.5, 0.5))
      const wLeftSoft = smooth01(0.5 + clamp((-d2) / (2 * featherSoft), -0.5, 0.5))
      const wRightSoft = smooth01(0.5 + clamp(d2 / (2 * featherSoft), -0.5, 0.5))
      let wLeft = wLeftCore + softK * wLeftSoft
      let wRight = wRightCore + softK * wRightSoft
      let wSum = wLeft + wRight
      if (wSum < 1e-6) { wLeft = 0.5; wRight = 0.5; wSum = 1.0 }
      wLeft /= wSum
      const ksRaw = 1 - wLeft
      const ksPrev = this.ks[i0] ?? ksRaw
      const ks = ksPrev + (ksRaw - ksPrev) * aK
      this.ks[i0] = ks
      let h: number
      if (ks < 0.32) {
        h = hueLerpShortest(0.77, 0.08, smooth01(ks / 0.32))
      } else {
        h = hueLerpShortest(0.08, 1.0, smooth01((ks - 0.32) / 0.68))
      }
      const [tr, tg, tb] = gentleHsv2Rgb255(h, 0.90, 0.88)
      const pr0 = this.r[i0] ?? tr
      const pg0 = this.g[i0] ?? tg
      const pb0 = this.b[i0] ?? tb
      const pr = pr0 + (tr - pr0) * aC
      const pg = pg0 + (tg - pg0) * aC
      const pb = pb0 + (tb - pb0) * aC
      this.r[i0] = pr
      this.g[i0] = pg
      this.b[i0] = pb
      colors[index] = [
        clamp(Math.floor(pr + 0.5), 0, 255) / 255,
        clamp(Math.floor(pg + 0.5), 0, 255) / 255,
        clamp(Math.floor(pb + 0.5), 0, 255) / 255,
      ]
    }
    return colors
  }
}

function hueLerpShortest(h1: number, h2: number, t: number) {
  let d = h2 - h1
  if (d > 0.5) d -= 1
  if (d < -0.5) d += 1
  let h = h1 + d * t
  if (h < 0) h += 1
  if (h >= 1) h -= 1
  return h
}

function gentleHsv2Rgb255(h: number, s: number, v: number): RGB {
  const hh = mod(h, 1)
  const i = Math.floor(hh * 6)
  const f = hh * 6 - i
  const p = v * (1 - s)
  const q = v * (1 - s * f)
  const tt = v * (1 - s * (1 - f))
  const m = i % 6
  const r = m === 0 ? v : m === 1 ? q : m === 2 ? p : m === 3 ? p : m === 4 ? tt : v
  const g = m === 0 ? tt : m === 1 ? v : m === 2 ? v : m === 3 ? q : m === 4 ? p : p
  const b = m === 0 ? p : m === 1 ? p : m === 2 ? tt : m === 3 ? v : m === 4 ? v : q
  return [r * 255, g * 255, b * 255]
}

export class MeteorSim {
  private readonly brightness: number[][] = Array.from({ length: GRID_COLS * GRID_ROWS }, () => [0, 0, 0])
  private readonly meteors: { col: number; color: ByteRgb; len: number; speed: number; pos: number }[] = []
  private readonly maxMeteors = 8
  private readonly decay = 0.85
  private readonly spawnChance = 0.18

  tick(): RGB[] {
    // Direct port of the AiDot Meteor LScript (60 ms frames).
    for (const cell of this.brightness) {
      cell[0] *= this.decay
      cell[1] *= this.decay
      cell[2] *= this.decay
    }
    let i = 0
    while (i < this.meteors.length) {
      const m = this.meteors[i]
      m.pos += m.speed * 0.3
      for (let j = 0; j < m.len; j++) {
        const row = Math.floor(m.pos - j)
        if (row >= 0 && row < GRID_ROWS) {
          const index = m.col * GRID_ROWS + row
          const fade = 1 - j / m.len
          this.brightness[index][0] += m.color[0] * fade / 255
          this.brightness[index][1] += m.color[1] * fade / 255
          this.brightness[index][2] += m.color[2] * fade / 255
        }
      }
      if (m.pos - m.len > GRID_ROWS) {
        this.meteors[i] = this.meteors[this.meteors.length - 1]
        this.meteors.pop()
      } else {
        i += 1
      }
    }
    if (Math.random() < this.spawnChance && this.meteors.length < this.maxMeteors) {
      const col = randInt(0, GRID_COLS - 1)
      const color = METEOR_COLORS[randInt(1, METEOR_COLORS.length) - 1]
      const len = randInt(3, 5)
      const speed = randInt(1, 2)
      this.meteors.push({ col, color, len, speed, pos: -len })
    }
    const colors: RGB[] = Array.from({ length: ZONE_COUNT }, () => [0, 0, 0] as RGB)
    for (let index = 0; index < SIDE_ZONE_COUNT; index++) {
      const cell = this.brightness[index]
      colors[index] = [
        Math.floor(Math.min(255, cell[0] * 255)) / 255,
        Math.floor(Math.min(255, cell[1] * 255)) / 255,
        Math.floor(Math.min(255, cell[2] * 255)) / 255,
      ]
    }
    return colors
  }
}

function wave01(t: number) {
  // Normalized smooth wave used by the AiDot WaveForm.Wave helper (0..1).
  return 0.5 - 0.5 * Math.cos(2 * Math.PI * t)
}

function triwave8(value: number) {
  let i = Math.floor(value) & 0xFF
  if (i & 0x80) i = 255 - i
  return i << 1
}

function ease8InOutQuad(value: number) {
  const i = value & 0xFF
  let j = i
  const high = (i & 0x80) !== 0
  if (high) j = 255 - j
  const jj = (j * j) >> 8
  const jj2 = jj >> 1
  return high ? 255 - jj2 : jj2
}

function quadratic8(value: number) {
  // FastLED-style 8-bit quadratic wave used by WaveForm.Quadratic8.
  return ease8InOutQuad(triwave8(value))
}

export function fadingFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Fading LScript (50 ms frames, default intensity 128).
  const frameMs = Math.floor(elapsedMs / FADING_FRAME_MS) * FADING_FRAME_MS
  const saw = mod(frameMs, 4000) / 4000
  const wave = wave01(saw)
  const brightness = 30 + wave * 128
  const blendRatio = brightness / 255
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const pos = Math.floor((index * 255) / ZONE_COUNT)
    const [r2, g2, b2] = paletteColorBytes(FADING_PALETTE, pos)
    colors[index] = [
      Math.floor(255 * blendRatio + r2 * (1 - blendRatio)) / 255,
      Math.floor(0 * blendRatio + g2 * (1 - blendRatio)) / 255,
      Math.floor(0 * blendRatio + b2 * (1 - blendRatio)) / 255,
    ]
  }
  return colors
}

export function breathFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Breath LScript (24 ms frames, default speed 200).
  const frameMs = Math.floor(elapsedMs / BREATH_FRAME_MS) * BREATH_FRAME_MS
  const duration = 10000 - (200 * 9000) / 255
  const v = Math.floor((frameMs * 255) / duration)
  const bright = quadratic8(v & 0xFF)
  const r = Math.floor((100 * bright) / 256) / 255
  const g = Math.floor((255 * bright) / 256) / 255
  const b = Math.floor((255 * bright) / 256) / 255
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) colors[index] = [r, g, b]
  return colors
}

export function ivoryFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Ivory LScript (50 ms frames, 7 s cycle).
  const frameMs = Math.floor(elapsedMs / IVORY_FRAME_MS) * IVORY_FRAME_MS
  const t = mod(frameMs, 7000) / 7000
  const wave = wave01(t)
  const breath = 0.85 + wave * 0.15
  const offset = (wave - 0.5) * (GRID_ROWS / 3)
  const bot: ByteRgb = [255, 170, 10]
  const mid: ByteRgb = [255, 200, 40]
  const top: ByteRgb = [255, 205, 140]
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const row = index >= SIDE_ZONE_COUNT ? GRID_ROWS + 0.35 : GRID_ROWS - 1 - (index % GRID_ROWS)
    const pos = (row + offset) / GRID_ROWS
    let a: ByteRgb
    let b: ByteRgb
    let mixT: number
    if (pos < 0.5) { a = bot; b = mid; mixT = pos * 2 } else { a = mid; b = top; mixT = (pos - 0.5) * 2 }
    // Ivory's mix() calls smooth01 without clamping.
    const s = mixT * mixT * (3 - 2 * mixT)
    const r = Math.floor(a[0] + (b[0] - a[0]) * s)
    const g = Math.floor(a[1] + (b[1] - a[1]) * s)
    const bl = Math.floor(a[2] + (b[2] - a[2]) * s)
    colors[index] = [
      Math.floor(r * breath) / 255,
      Math.floor(g * breath) / 255,
      Math.floor(bl * breath) / 255,
    ]
  }
  return colors
}

export function slantFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Slant LScript (16 ms frames, 8 s cycle).
  const frameMs = Math.floor(elapsedMs / SLANT_FRAME_MS) * SLANT_FRAME_MS
  const t = mod(frameMs, 8000) / 8000
  const rise = t * 8
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    let row: number
    let col: number
    if (index >= SIDE_ZONE_COUNT) {
      row = GRID_ROWS + 0.35
      col = index - SIDE_ZONE_COUNT
    } else {
      col = Math.floor(index / GRID_ROWS)
      row = GRID_ROWS - 1 - (index % GRID_ROWS)
    }
    const layer = rise + (row * 0.3 + col * 0.6)
    colors[index] = fireplaceGradientColor(layer, SLANT_COLORS)
  }
  return colors
}

export function glowfallFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Glowfall LScript (50 ms frames, 22 s cycle).
  const frameMs = Math.floor(elapsedMs / GLOWFALL_FRAME_MS) * GLOWFALL_FRAME_MS
  const t = mod(frameMs, 22000) / 22000
  const phase = 0.5 - 0.5 * Math.cos(2 * Math.PI * t)
  const c1: RGB = [255, 235, 90]
  const c2: RGB = [255, 160, 50]
  const c3: RGB = [255, 90, 25]
  const center = (1 - smooth01(phase)) * GRID_ROWS
  const radius = 2.8
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const baseRow = GRID_ROWS - 1 - (index % GRID_ROWS)
    const fade = index / Math.max(1, ZONE_COUNT - 1)
    const row = baseRow + fade * 0.6
    const d = Math.abs(row - center)
    if (d < radius) {
      let k = 1 - d / radius
      k = smooth01(k * 0.85)
      let r: number
      let g: number
      let b: number
      const mixChannel = (a: number, bb: number, tt: number) => a + (bb - a) * smooth01(tt)
      if (phase < 0.5) {
        const tt = phase * 2
        r = mixChannel(c1[0], c2[0], tt); g = mixChannel(c1[1], c2[1], tt); b = mixChannel(c1[2], c2[2], tt)
      } else {
        const tt = (phase - 0.5) * 2
        r = mixChannel(c2[0], c3[0], tt); g = mixChannel(c2[1], c3[1], tt); b = mixChannel(c2[2], c3[2], tt)
      }
      colors[index] = [
        Math.floor(r * k) / 255,
        Math.floor(g * k) / 255,
        Math.floor(b * k) / 255,
      ]
    } else {
      colors[index] = [0, 0, 0]
    }
  }
  return colors
}

function byteRgb(r: number, g: number, b: number): RGB {
  return [clamp(r / 255), clamp(g / 255), clamp(b / 255)]
}

function paletteRgb(stops: [number, ByteRgb][], value: number): RGB {
  const [r, g, b] = paletteColorBytes(stops, value)
  return [r / 255, g / 255, b / 255]
}

function triangle01(phase: number): number {
  const p = mod(phase, 1)
  return p < 0.5 ? p * 2 : 2 - p * 2
}

export function staticFrame(): RGB[] {
  // Direct port of the AiDot Static LScript: one constant orange colour.
  return Array.from({ length: ZONE_COUNT }, () => byteRgb(255, 137, 18) as RGB)
}

export function hoverFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Hover LScript (16 ms frames, 3500 ms cycle).
  const frameMs = Math.floor(elapsedMs / HOVER_FRAME_MS) * HOVER_FRAME_MS
  const base = Math.floor((mod(frameMs, 3500) / 3500) * 255)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    let row: number
    let col: number
    if (index >= SIDE_ZONE_COUNT) {
      row = GRID_ROWS
      col = index - SIDE_ZONE_COUNT
    } else {
      col = Math.floor(index / GRID_ROWS)
      row = GRID_ROWS - 1 - (index % GRID_ROWS)
    }
    const z = mod(base + row * 52 + col * 17 + sin8((base + col * 21) % 256), 256)
    const heat = quadratic8(z)
    const t = heat / 255
    const v = 0.22 + 0.78 * t
    colors[index] = byteRgb(
      Math.floor((255 + (255 - 255) * t) * v),
      Math.floor((56 + (147 - 56) * t) * v),
      Math.floor((0 + (41 - 0) * t) * v),
    )
  }
  return colors
}

export function afterglowFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Afterglow LScript (80 ms frames, glowSpeed 1).
  const frameIndex = Math.floor(elapsedMs / AFTERGLOW_FRAME_MS)
  const timeVal = frameIndex
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const wave = wave01((index + timeVal) * 0.006)
    colors[index] = paletteRgb(AFTERGLOW_PALETTE, Math.floor(wave * 255))
  }
  return colors
}

export function swirlFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Swirl LScript (80 ms frames, speed 5).
  const frameIndex = Math.floor(elapsedMs / SWIRL_FRAME_MS)
  const t = (frameIndex * 5) % 256
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const offset = Math.floor(mod((index * 256) / ZONE_COUNT + t, 256))
    colors[index] = paletteRgb(SWIRL_PALETTE, offset)
  }
  return colors
}

function partyWaveFrame(elapsedMs: number, palette: [number, ByteRgb][], frameMsDuration: number): RGB[] {
  // Shared by Party and Kindle (33 ms frames, intensity 128).
  const frameMs = Math.floor(elapsedMs / frameMsDuration) * frameMsDuration
  const t = frameMs / 1000
  // The script picks two random phase offsets at start. Fixed values keep the
  // same wave pattern for every preview session.
  const phaseOffset1 = 0.37
  const phaseOffset2 = 0.61
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const wave1 = Math.sin(index * 0.3 + t * 2 + phaseOffset1 * Math.PI * 2)
    const wave2 = Math.cos(index * 0.2 + t * 1.5 + phaseOffset2 * Math.PI * 2)
    const mix = (wave1 + wave2) * 0.5 + 0.5
    const z = clamp(Math.floor(mix * 255), 0, 255)
    colors[index] = paletteRgb(palette, z)
  }
  return colors
}

export function partyFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Party LScript (33 ms frames, intensity 128).
  return partyWaveFrame(elapsedMs, PARTY_PALETTE, PARTY_FRAME_MS)
}

export function kindleFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Kindle LScript (same script as Party, 33 ms frames).
  return partyWaveFrame(elapsedMs, KINDLE_PALETTE, KINDLE_FRAME_MS)
}

export function dropFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Drop LScript (50 ms frames).
  const frameIndex = Math.floor(elapsedMs / DROP_FRAME_MS)
  const chasePos = (frameIndex + 1) % ZONE_COUNT
  const hue = (((frameIndex * 8) % 256) + 256) % 256 / 255
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    if (index === chasePos) {
      colors[index] = hsvToRgb(hue, 1, 1)
    } else if ((index + 1) % ZONE_COUNT === chasePos) {
      colors[index] = byteRgb(50, 50, 50)
    } else {
      colors[index] = [0, 0, 0]
    }
  }
  return colors
}

export function serenityFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Serenity LScript (16 ms frames, 5000 ms cycle).
  const frameMs = Math.floor(elapsedMs / SERENITY_FRAME_MS) * SERENITY_FRAME_MS
  const t = mod(frameMs, 5000) / 5000
  const height = Math.floor(ZONE_COUNT / GRID_COLS)
  const phase = t * 12
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const row = height - 1 - (index % height)
    const cycleT = mod((row + phase) / 12, 1)
    const s = 0.5 - 0.5 * Math.cos(cycleT * 2 * Math.PI)
    colors[index] = byteRgb(
      Math.floor(255 + (255 - 255) * s),
      Math.floor(185 + (85 - 185) * s),
      Math.floor(130 + (0 - 130) * s),
    )
  }
  return colors
}

export function smoothFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Smooth LScript (16 ms frames).
  const frameIndex = Math.floor(elapsedMs / SMOOTH_FRAME_MS)
  const height = Math.floor(ZONE_COUNT / GRID_COLS)
  // offset adds (0.05 + 0.03 * sin(k / 100)) each frame, starting at frame 0.
  const a = 0.01
  const sumSin = (Math.sin((frameIndex * a) / 2) * Math.sin(((frameIndex + 1) * a) / 2)) / Math.sin(a / 2)
  const offset = mod(0.05 * (frameIndex + 1) + 0.03 * sumSin, 12)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const row = height - 1 - (index % height)
    const hue = mod((row + offset) / 12, 1)
    colors[index] = hsvToRgb(hue, 1, 1)
  }
  return colors
}

export function radianceFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Radiance LScript (50 ms frames, lavaSize 40).
  const frameMs = Math.floor(elapsedMs / RADIANCE_FRAME_MS) * RADIANCE_FRAME_MS
  const t = frameMs / 1000
  const scale = 40 / 20
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const wave = Math.sin((x + t * 5) * 0.2 * scale + Math.cos((y + t * 2) * 0.1 * scale))
    const z = clamp(Math.floor((wave * 0.5 + 0.5) * 255), 0, 255)
    colors[index] = paletteRgb(RADIANCE_PALETTE, z)
  }
  return colors
}

const FLARE_PAIRS: { inner: ByteRgb; outer: ByteRgb }[] = [
  { inner: [255, 0, 0], outer: [255, 80, 0] },
  { inner: [255, 0, 200], outer: [255, 32, 0] },
  { inner: [0, 0, 255], outer: [192, 0, 255] },
]

export function flareFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Flare LScript (12 ms frames).
  const f = Math.floor(elapsedMs / FLARE_FRAME_MS)
  const t = (f % 64) / 64
  const step = Math.floor(f / 64)
  const current = step % 3
  const next = (step + 1) % 3
  const blendWeight = Math.pow(smooth01(t), 1.2)
  let brightness: number
  if (t < 0.25) brightness = 0.4 + 0.6 * smooth01(t / 0.25)
  else if (t < 0.75) brightness = 1
  else brightness = 0.4 + 0.6 * smooth01((1 - t) / 0.25)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const isOdd = index % 2 === 1
    const from = isOdd ? FLARE_PAIRS[current].inner : FLARE_PAIRS[current].outer
    const to = isOdd ? FLARE_PAIRS[next].inner : FLARE_PAIRS[next].outer
    const blend = (a: number, b: number) => a * (1 - blendWeight) + b * blendWeight
    colors[index] = byteRgb(
      Math.floor(blend(from[0], to[0]) * brightness + 0.5),
      Math.floor(blend(from[1], to[1]) * brightness + 0.5),
      Math.floor(blend(from[2], to[2]) * brightness + 0.5),
    )
  }
  return colors
}

const XSHAPE_PATTERN_X = [1, 5, 2, 4, 3, 2, 4, 1, 5]
const XSHAPE_PATTERN_Y = [0, 0, 1, 1, 2, 3, 3, 4, 4]

export function xShapeFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot X-shape LScript (50 ms frames).
  const frameIndex = Math.floor(elapsedMs / XSHAPE_FRAME_MS)
  const shift = Math.floor(frameIndex / 5) % GRID_COLS
  const red = byteRgb(255, 0, 0)
  const trail1 = byteRgb(255, 80, 0)
  const trail2 = byteRgb(255, 160, 0)
  const yellow = byteRgb(255, 255, 0)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    if (index >= SIDE_ZONE_COUNT) {
      colors[index] = yellow
      continue
    }
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    let color: RGB = yellow
    for (let i = 0; i < XSHAPE_PATTERN_X.length; i++) {
      if (y === XSHAPE_PATTERN_Y[i] && x === mod(XSHAPE_PATTERN_X[i] + shift, GRID_COLS)) {
        color = red
        break
      }
    }
    if (color === yellow) {
      for (let i = 0; i < XSHAPE_PATTERN_X.length; i++) {
        if (y === XSHAPE_PATTERN_Y[i] && x === mod(XSHAPE_PATTERN_X[i] + shift - 1, GRID_COLS)) {
          color = trail1
          break
        }
      }
    }
    if (color === yellow) {
      for (let i = 0; i < XSHAPE_PATTERN_X.length; i++) {
        if (y === XSHAPE_PATTERN_Y[i] && x === mod(XSHAPE_PATTERN_X[i] + shift - 2, GRID_COLS)) {
          color = trail2
          break
        }
      }
    }
    colors[index] = color
  }
  return colors
}

const CROSS_X = [3, 3, 2, 3, 4, 3, 3, 3]
const CROSS_Y = [0, 1, 2, 2, 2, 3, 4, 5]
const HEARTBEAT_X = [2, 3, 4, 1, 2, 3, 4, 5, 2, 3, 4, 3]
const HEARTBEAT_Y = [1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 4]

export function crossFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Cross LScript (60 ms frames, 5200 ms cycle).
  const frameMs = Math.floor(elapsedMs / CROSS_FRAME_MS) * CROSS_FRAME_MS
  const phase = (mod(frameMs, 5200) / 5200) * 8
  const cyan = byteRgb(0, 220, 230)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    if (index >= SIDE_ZONE_COUNT) {
      colors[index] = cyan
      continue
    }
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const lx = mod(x - phase + 8, 8)
    let best = 99
    for (let i = 0; i < CROSS_X.length; i++) {
      let dx = Math.abs(lx - CROSS_X[i])
      if (dx > 4) dx = 8 - dx
      const dy = Math.abs(y - CROSS_Y[i])
      best = Math.min(best, dx + dy * 0.7)
    }
    const strength = clamp(1.2 - best, 0, 1)
    colors[index] = byteRgb(
      Math.floor(255 * strength),
      Math.floor(220 * (1 - strength * 0.85)),
      Math.floor(230 * (1 - strength)),
    )
  }
  return colors
}

export function heartbeatFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Heartbeat LScript (40 ms frames, 2600 ms cycle).
  const frameMs = Math.floor(elapsedMs / HEARTBEAT_FRAME_MS) * HEARTBEAT_FRAME_MS
  const phase = (mod(frameMs, 2600) / 2600) * 8
  const yellow = byteRgb(255, 255, 0)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    if (index >= SIDE_ZONE_COUNT) {
      colors[index] = yellow
      continue
    }
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const lx = mod(x - phase + 8, 8)
    let best = 99
    for (let i = 0; i < HEARTBEAT_X.length; i++) {
      let dx = Math.abs(lx - HEARTBEAT_X[i])
      if (dx > 4) dx = 8 - dx
      const dy = Math.abs(y - HEARTBEAT_Y[i])
      best = Math.min(best, dx + dy * 0.55)
    }
    const strength = clamp(1 - best, 0, 1)
    colors[index] = byteRgb(255, Math.floor(255 * (1 - strength)), 0)
  }
  return colors
}

export function spaceshipFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Spaceship LScript (80 ms frames).
  const frameIndex = Math.floor(elapsedMs / SPACESHIP_FRAME_MS)
  const shift = Math.floor(frameIndex / 3) % GRID_COLS
  const flicker = frameIndex % 4
  const blue = byteRgb(20, 155, 235)
  const orange = byteRgb(255, 115, 0)
  const flame = byteRgb(255, 210, 0)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    if (index >= SIDE_ZONE_COUNT) {
      colors[index] = blue
      continue
    }
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const lx = mod(x - shift + 8, 8)
    if (y === 2 && lx === 3) colors[index] = orange
    else if (y === 3 && lx >= 1 && lx <= 5) colors[index] = orange
    else if (y === 4 && lx === 3) colors[index] = orange
    else if (flicker < 2 && y === 3 && lx === 0) colors[index] = flame
    else colors[index] = blue
  }
  return colors
}

export function jumpFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Jump LScript (80 ms frames, speed 128).
  const frameIndex = Math.floor(elapsedMs / JUMP_FRAME_MS)
  const offset = (frameIndex + 1) % 40
  const gradientHeight = 40
  const count = JUMP_COLORS.length
  const segmentSize = gradientHeight / (count - 1)
  const height = GRID_ROWS
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const y = index % height
    const normalizedPos = mod(y + offset, gradientHeight)
    let segmentIndex = Math.floor(normalizedPos / segmentSize)
    let nextIndex: number
    if (segmentIndex >= count - 1) {
      segmentIndex = count - 1
      nextIndex = 0
    } else {
      nextIndex = segmentIndex + 1
      if (nextIndex > count) nextIndex = count - 1
    }
    const localPos = (normalizedPos % segmentSize) / segmentSize
    const a = JUMP_COLORS[segmentIndex]
    const b = JUMP_COLORS[nextIndex]
    colors[index] = byteRgb(
      Math.floor(lerp(a[0], b[0], localPos)),
      Math.floor(lerp(a[1], b[1], localPos)),
      Math.floor(lerp(a[2], b[2], localPos)),
    )
  }
  return colors
}

function rippleCenter(t: number, size: number, border: number): number {
  return Math.floor((Math.sin(t) * 0.5 + 0.5) * (size - 2 * border) + border)
}

function rippleCenters(t: number): { cx: number; cy: number } {
  const w = GRID_COLS
  const h = GRID_ROWS
  const border = 2
  const i = rippleCenter(t * 1.9, w, border)
  const j = rippleCenter(t * 2.2, w, border)
  const k = rippleCenter(t * 1.7, w, border)
  const m = rippleCenter(t * 1.8, h, border)
  const n = rippleCenter(t * 1.5, h, border)
  const p = rippleCenter(t * 2.0, h, border)
  return { cx: (i + j + k) / 3, cy: (m + n + p) / 3 }
}

export function rippleFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Ripple LScript (33 ms frames).
  const frameIndex = Math.floor(elapsedMs / RIPPLE_FRAME_MS)
  const frameMs = frameIndex * RIPPLE_FRAME_MS
  const t = frameMs / 1000
  const colorPhase = (frameIndex * 3) % 255
  const { cx, cy } = rippleCenters(t)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    const brightness = Math.max(0, 1 - dist / (GRID_COLS / 2))
    const [pr, pg, pb] = paletteColorBytes(RIPPLE_PALETTE, (colorPhase + Math.floor(brightness * 255)) % 255)
    colors[index] = byteRgb(
      Math.floor(pr * brightness),
      Math.floor(pg * brightness),
      Math.floor(pb * brightness),
    )
  }
  return colors
}

export function vibeFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Vibe LScript (33 ms frames).
  const frameIndex = Math.floor(elapsedMs / VIBE_FRAME_MS)
  const frameMs = frameIndex * VIBE_FRAME_MS
  const t = frameMs / 1000
  const flash = 0.7 + 0.3 * Math.sin(t * 10)
  const colorPhase = (frameIndex * 6) % 255
  const { cx, cy } = rippleCenters(t)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    const brightness = Math.max(0, 1 - dist / (GRID_COLS / 2)) * flash
    const [pr, pg, pb] = paletteColorBytes(VIBE_PALETTE, (colorPhase + Math.floor(brightness * 255)) % 255)
    colors[index] = byteRgb(
      Math.floor(pr * brightness),
      Math.floor(pg * brightness),
      Math.floor(pb * brightness),
    )
  }
  return colors
}

export function honeyFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Honey LScript (50 ms frames, defaults).
  const frameMs = Math.floor(elapsedMs / HONEY_FRAME_MS) * HONEY_FRAME_MS
  const t = frameMs
  const flicker = 30 / 100
  const maxBrightness = 80 / 100
  const baseSpeed = 200 * 10
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const zone = index / ZONE_COUNT
    const zoneSpeed = baseSpeed * (zone < 0.4 ? 3.0 : 1.8)
    const phase = mod(t + index * 11 * flicker, zoneSpeed) / zoneSpeed
    const brightness = (0.5 + 0.5 * triangle01(phase)) * maxBrightness
    const z = Math.floor((index * 255) / ZONE_COUNT)
    const [r, g, b] = paletteColorBytes(HONEY_PALETTE, z)
    colors[index] = byteRgb(
      Math.floor(r * brightness),
      Math.floor(g * brightness),
      Math.floor(b * brightness),
    )
  }
  return colors
}

export function shimmerFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Shimmer LScript (50 ms frames).
  const frameMs = Math.floor(elapsedMs / SHIMMER_FRAME_MS) * SHIMMER_FRAME_MS
  const t = frameMs * 0.01
  const w = GRID_COLS
  const h = GRID_ROWS
  const x1 = Math.floor(((Math.sin(t * 0.23) + 1) * 0.5) * (w - 1))
  const y1 = Math.floor(((Math.sin(t * 0.28) + 1) * 0.5) * (h - 1))
  const x2 = Math.floor((sin8((t * 1.1) % 256) / 255) * (w - 1))
  const y2 = Math.floor((sin8((t * 1.3) % 256) / 255) * (h - 1))
  const x3 = Math.floor((sin8((t * 1.7) % 256) / 255) * (w - 1))
  const y3 = Math.floor((sin8((t * 1.9) % 256) / 255) * (h - 1))
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const d1 = Math.hypot(x - x1, y - y1)
    const d2 = Math.hypot(x - x2, y - y2)
    const d3 = Math.hypot(x - x3, y - y3)
    let sum = 0
    if (d1 > 0) sum += 2 / d1
    if (d2 > 0) sum += 1 / d2
    if (d3 > 0) sum += 1 / d3
    let mapped = 0
    if (sum > 0.1) mapped = Math.min(255, Math.floor((sum * 255) / 3))
    colors[index] = paletteRgb(SHIMMER_PALETTE, mapped)
  }
  return colors
}

export class StackerSim {
  private readonly count = ZONE_COUNT
  private readonly center = Math.floor(ZONE_COUNT / 2)
  private pos = 0
  private counter = 0
  private frameTime = 0
  private lastPts = 0
  private readonly msPerFrame = 600 - 57 * 9

  tick(ptsMs: number): RGB[] {
    // Direct port of the AiDot Stacker LScript (24 ms frames, speed 9,
    // colorMode 1, stacked yellow, traveling red).
    if (ptsMs < this.lastPts) this.lastPts = ptsMs
    this.frameTime += ptsMs - this.lastPts
    this.lastPts = ptsMs
    if (this.frameTime >= this.msPerFrame) {
      this.pos += 1
      if (this.pos > this.center - this.counter) {
        this.counter += 2
        if (this.counter >= this.center) this.counter = 0
        this.pos = 0
      }
      this.frameTime = 0
    }
    const yellow: RGB = [1, 1, 0]
    const red: RGB = [1, 0, 0]
    const black: RGB = [0, 0, 0]
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      let folded = index % this.count
      folded = this.center - Math.abs(folded - this.center)
      if (folded > this.center - this.counter) colors[index] = yellow
      else if (Math.abs(folded - this.pos) < 1) colors[index] = red
      else colors[index] = black
    }
    return colors
  }
}

export class BrillianceSim {
  private readonly state = Array.from({ length: ZONE_COUNT }, () => ({ fadeUp: false, r: 0, g: 0, b: 0 }))
  private readonly fadeUpAmount = 40
  private readonly fadeDownAmount = 24

  tick(): RGB[] {
    // Direct port of the AiDot Brilliance LScript (50 ms frames, defaults).
    for (const pixel of this.state) {
      if (pixel.fadeUp) {
        pixel.r = Math.min(255, pixel.r + this.fadeUpAmount)
        pixel.g = Math.min(255, pixel.g + this.fadeUpAmount)
        pixel.b = Math.min(255, pixel.b + this.fadeUpAmount)
        if (pixel.r === 255 || pixel.g === 255 || pixel.b === 255) pixel.fadeUp = false
      } else {
        pixel.r = Math.max(0, pixel.r - this.fadeDownAmount)
        pixel.g = Math.max(0, pixel.g - this.fadeDownAmount)
        pixel.b = Math.max(0, pixel.b - this.fadeDownAmount)
      }
    }
    const spawnCount = Math.max(1, Math.floor(ZONE_COUNT / 50))
    for (let j = 0; j < spawnCount; j++) {
      if (randInt(0, 255) <= 128) {
        for (let tries = 0; tries < 5; tries++) {
          const i = randInt(0, ZONE_COUNT - 1)
          const pixel = this.state[i]
          if (pixel.r === 0 && pixel.g === 0 && pixel.b === 0) {
            const [r, g, b] = paletteColorBytes(BRILLIANCE_PALETTE, randInt(0, 255))
            pixel.r = Math.floor(r / 4)
            pixel.g = Math.floor(g / 4)
            pixel.b = Math.floor(b / 4)
            pixel.fadeUp = true
            break
          }
        }
      }
    }
    return this.state.map(pixel => [pixel.r / 255, pixel.g / 255, pixel.b / 255] as RGB)
  }
}

export class EmberGlowSim {
  private readonly fade = new Array(ZONE_COUNT).fill(128)
  private readonly target = new Array(ZONE_COUNT).fill(132)
  private readonly step = new Array(ZONE_COUNT).fill(1)
  private initialized = false

  tick(): RGB[] {
    // Direct port of the AiDot Ember Glow LScript (50 ms frames, intensity 224).
    if (!this.initialized) {
      for (let i = 0; i < ZONE_COUNT; i++) {
        this.fade[i] = 128
        this.target[i] = 130 + randInt(0, 3)
        this.step[i] = 1
      }
      this.initialized = true
    }
    const rndval = 224 >> 1
    const offset = 255 - 224
    const speedFactor = 2
    for (let i = 0; i < ZONE_COUNT; i++) {
      let s: number = this.fade[i] ?? 128
      let t: number = this.target[i] ?? s + 2
      let step: number = this.step[i] ?? 1
      let newTarget = false
      if (t > s) {
        s = Math.min(s + step, t)
        if (s >= t) newTarget = true
      } else {
        s = Math.max(s - step, t)
        if (s <= t) newTarget = true
      }
      if (newTarget) {
        t = randInt(0, rndval) + randInt(0, rndval)
        if (t < (rndval >> 1)) t = (rndval >> 1) + randInt(0, rndval)
        t += offset
        const diff = Math.abs(t - s)
        step = Math.max(1, diff >> speedFactor)
      }
      this.fade[i] = s
      this.target[i] = t
      this.step[i] = step
    }
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      const blend = this.fade[index] ?? 128
      const [r, g, b] = paletteColorBytes(EMBER_GLOW_PALETTE, Math.floor((index * 256) / ZONE_COUNT))
      colors[index] = byteRgb(
        Math.floor((r * blend) / 255),
        Math.floor((g * blend) / 255),
        Math.floor((b * blend) / 255),
      )
    }
    return colors
  }
}

function frameClock(elapsedMs: number, frameMs: number) {
  const frameIndex = Math.floor(elapsedMs / frameMs)
  return { frameIndex, frameMs: frameIndex * frameMs }
}

export function halloweenCoralFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, HALLOWEEN_CORAL_FRAME_MS)
  const speed = 128 / 51
  const pi = 3.14159
  const pi2 = pi * 2
  const t1 = (mod(frameMs, 9830) / 9830) * pi2 * speed
  const t2 = (mod(frameMs, 6553) / 6553) * speed
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    let h = t2 + 1 + Math.sin(index / 2 + 5 * Math.sin(t1)) / 5 + index / (ZONE_COUNT * 4)
    h = mod(h, 1)
    let v = wave01((index / 2 + 5 * Math.sin(t1)) / pi2)
    v = v * v * v * v
    colors[index] = hsvToRgb(h, 1, clamp(v))
  }
  return colors
}

export function halloweenVenomFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, HALLOWEEN_VENOM_FRAME_MS)
  const counter = Math.floor((frameMs * 30) / 256)
  const globalWave = counter & 0xFF
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    let s = 0
    let colorPos = 0
    if (index % 2 === 1) {
      const upperWave = (globalWave + index * 12) & 0xFF
      s = sin8(upperWave)
      colorPos = ((counter >> 3) + Math.floor((index * 4) / ZONE_COUNT)) & 0x7F
    } else {
      const lowerWave = (globalWave * 2 - ((index * 130) >> 3)) & 0xFF
      const baseS = sin8(lowerWave)
      if (baseS > 140) {
        const mix = (baseS - 140) / 115
        s = Math.floor(Math.pow(mix, 6) * 255)
      }
      colorPos = 128 + (((counter >> 1) - index * 2) & 0x7F)
    }
    const [r, g, b] = paletteColorBytes(HALLOWEEN_VENOM_PALETTE, colorPos)
    colors[index] = [
      ((r * s) >> 8 & 0xFF) / 255,
      ((g * s) >> 8 & 0xFF) / 255,
      ((b * s) >> 8 & 0xFF) / 255,
    ]
  }
  return colors
}

export function halloweenEyeFrame(): RGB[] {
  const w = GRID_COLS
  const h = GRID_ROWS
  const x1 = Math.floor(((Math.sin(0) + 1) * 0.5) * (w - 1))
  const y1 = Math.floor(((Math.sin(0) + 1) * 0.5) * (h - 1))
  const x2 = Math.floor((sin8(0) / 255) * (w - 1))
  const y2 = Math.floor((sin8(0) / 255) * (h - 1))
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const d1 = Math.hypot(x - x1, y - y1)
    const d2 = Math.hypot(x - x2, y - y2)
    const d3 = Math.hypot(x - x2, y - y2)
    let sum = 0
    if (d1 > 0) sum += 2 / d1
    if (d2 > 0) sum += 1 / d2
    if (d3 > 0) sum += 1 / d3
    if (sum > 0.1) {
      const mapped = Math.min(255, Math.floor((sum * 255) / 3))
      const [r, g, b] = paletteColorBytes(RED_GREEN_BLUE_PALETTE, mapped)
      colors[index] = byteRgb(r, g, Math.min(255, Math.floor((b * b) / 150 + b * 3.2)))
    } else {
      colors[index] = paletteRgb(RED_GREEN_BLUE_PALETTE, 0)
    }
  }
  return colors
}

export function halloweenDemonFrame(elapsedMs: number): RGB[] {
  const { frameIndex } = frameClock(elapsedMs, HALLOWEEN_DEMON_FRAME_MS)
  const framesPerStep = Math.floor((17 * 5) / 4)
  const step = Math.floor(frameIndex / framesPerStep) + 1
  const progress = (frameIndex % framesPerStep) / framesPerStep
  const pulse = Math.sin(progress * 3.14159)
  const first = paletteColorBytes(HALLOWEEN_DEMON_PALETTE, 0)
  const second = paletteColorBytes(HALLOWEEN_DEMON_PALETTE, 128)
  const bgR = 20, bgG = 3, bgB = 25
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const idx = index % 4
    if (step % 2 === 0) {
      if (idx === 0) {
        const v = 0.6 + 0.4 * pulse
        colors[index] = byteRgb(Math.floor(first[0] * v), Math.floor(first[1] * v), Math.floor(first[2] * v))
      } else if (idx === 3) {
        const v = 0.3 + 0.7 * progress
        colors[index] = byteRgb(Math.floor(second[0] * v), Math.floor(second[1] * v), Math.floor(second[2] * v))
      } else {
        const bgPulse = 0.4 + 0.6 * (1 - pulse)
        colors[index] = byteRgb(Math.floor(bgR * bgPulse), Math.floor(bgG * bgPulse), Math.floor(bgB * bgPulse))
      }
    } else {
      if (idx === 1) {
        const v = 1 - progress * 0.5
        colors[index] = byteRgb(Math.floor(first[0] * v), Math.floor(first[1] * v), Math.floor(first[2] * v))
      } else if (idx === 2) {
        const v = 0.7 + 0.3 * pulse
        colors[index] = byteRgb(Math.floor(second[0] * v), Math.floor(second[1] * v), Math.floor(second[2] * v))
      } else {
        const bgPulse = 0.4 + 0.6 * pulse
        colors[index] = byteRgb(Math.floor(bgR * bgPulse), Math.floor(bgG * bgPulse), Math.floor(bgB * bgPulse))
      }
    }
  }
  return colors
}

export class HalloweenPumpkinSim {
  private readonly sparks: number[] = []
  private readonly sparkX: number[] = []
  private readonly pixels = new Array(ZONE_COUNT).fill(0)

  constructor() {
    const maxSpeed = 0.4
    const numSparks = 1 + Math.floor(ZONE_COUNT / 10)
    for (let i = 0; i < numSparks; i++) {
      this.sparks.push(maxSpeed / 2 - Math.random() * maxSpeed)
      this.sparkX.push(Math.random() * ZONE_COUNT)
    }
  }

  tick(): RGB[] {
    const maxSpeed = 0.4
    const newThreshold = 0.01
    const decay = 0.99
    for (let i = 0; i < ZONE_COUNT; i++) this.pixels[i] = this.pixels[i] * 0.9
    for (let i = 0; i < this.sparks.length; i++) {
      if (Math.abs(this.sparks[i]) <= newThreshold) {
        this.sparks[i] = maxSpeed / 2 - Math.random() * maxSpeed
        this.sparkX[i] = Math.random() * ZONE_COUNT
      }
      this.sparks[i] *= decay
      this.sparkX[i] += this.sparks[i] * 5
      if (this.sparkX[i] >= ZONE_COUNT) this.sparkX[i] = 0
      else if (this.sparkX[i] < 0) this.sparkX[i] = ZONE_COUNT - 1
      const pos = Math.floor(this.sparkX[i]) + 1
      if (pos >= 1 && pos <= ZONE_COUNT) this.pixels[pos - 1] += this.sparks[i]
    }
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      const v = this.pixels[index] ?? 0
      const bright = clamp(v * v * 10)
      colors[index] = hsvToRgb(0.05, 1, bright)
    }
    return colors
  }
}

export function halloweenEyesFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, HALLOWEEN_EYES_FRAME_MS)
  const t = frameMs * 0.02
  const w = GRID_COLS
  const h = GRID_ROWS
  const x1 = Math.floor(((Math.sin(t * 0.23) + 1) * 0.5) * (w - 1))
  const y1 = Math.floor(((Math.sin(t * 0.28) + 1) * 0.5) * (h - 1))
  const x2 = Math.floor((sin8((t * 1.1) % 256) / 255) * (w - 1))
  const y2 = Math.floor((sin8((t * 1.3) % 256) / 255) * (h - 1))
  const x3 = Math.floor((sin8((t * 1.7) % 256) / 255) * (w - 1))
  const y3 = Math.floor((sin8((t * 1.9) % 256) / 255) * (h - 1))
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const d1 = Math.hypot(x - x1, y - y1)
    const d2 = Math.hypot(x - x2, y - y2)
    const d3 = Math.hypot(x - x3, y - y3)
    let sum = 0
    if (d1 > 0) sum += 2 / d1
    if (d2 > 0) sum += 1 / d2
    if (d3 > 0) sum += 1 / d3
    let mapped = 0
    if (sum > 0.1) mapped = Math.min(255, Math.floor((sum * 255) / 3))
    colors[index] = paletteRgb(RED_GREEN_BLUE_PALETTE, mapped)
  }
  return colors
}

export function halloweenDriftFrame(elapsedMs: number): RGB[] {
  const { frameIndex } = frameClock(elapsedMs, HALLOWEEN_DRIFT_FRAME_MS)
  const timeOffset = (frameIndex + 1) * 0.5
  const w = 10
  const h = 6
  const stripeWidth = 2
  const totalWidth = 6
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = index % w
    const y = Math.floor(index / w)
    const diagonalLineId = x + (h - 1 - y)
    const movedLineId = diagonalLineId + timeOffset
    const stripeGroup = Math.floor(movedLineId / totalWidth)
    const posInGroup = mod(movedLineId, totalWidth)
    if (posInGroup < stripeWidth) {
      const hue = mod(stripeGroup * 0.2, 1)
      colors[index] = hsvToRgb(hue, 1, 1)
    } else {
      colors[index] = [0, 0, 0]
    }
  }
  return colors
}

export function halloweenSpiralFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, HALLOWEEN_SPIRAL_FRAME_MS)
  const duration = Math.floor(80000 / 80)
  const phase = (mod(frameMs, duration) / duration) * Math.PI * 2
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    if (index < SIDE_ZONE_COUNT) {
      const row = Math.floor(index / 8)
      const col = index % 8
      const angle = (col / 8) * Math.PI * 2 + phase
      const heightFactor = row / 6
      const intensity = (Math.sin(angle + heightFactor * Math.PI * 2) + 1) / 2
      colors[index] = byteRgb(
        Math.floor(140 + (255 - 140) * intensity),
        Math.floor(10 + (69 - 10) * intensity),
        Math.floor(10 + (0 - 10) * intensity),
      )
    } else {
      const pulse = Math.abs(Math.sin(phase * 1.5))
      colors[index] = byteRgb(255, Math.floor(120 + 40 * pulse), Math.floor(30 + 10 * pulse))
    }
  }
  return colors
}

export function halloweenCircleFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, HALLOWEEN_CIRCLE_FRAME_MS)
  const t1 = mod(frameMs, 16384) / 16384
  const t2 = t1
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    let h = (index / ZONE_COUNT) * (5 + wave01(t1) * 5) + wave01(t2) * 2
    h = mod(h, 1)
    h = mod(h + t1, 1)
    let v = triangle01(mod((index / ZONE_COUNT) * 5 + t1 * 10, 1))
    v = v * v * v
    colors[index] = hsvToRgb(h, 1, v)
  }
  return colors
}

function sweepPaletteFrame(elapsedMs: number, palette: [number, ByteRgb][]): RGB[] {
  // Shared by Christmas-Sweep, Halloween-Stagger and Wip (speed 60, 24 ms frames).
  const { frameMs } = frameClock(elapsedMs, SWEEP_FRAME_MS)
  const bpm16 = 60 << 8
  const stp = Math.floor(frameMs / 20) & 0xFF
  const beat = Math.floor((frameMs * bpm16 * 288) / 16777216) & 0xFF
  const beatsin = sin8(beat)
  const beatscale = (64 + ((beatsin * 192) >> 8)) & 0xFF
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const z = mod(stp + index * 2, 256)
    const brightness = (beatscale - stp + index * 10) & 0xFF
    const [r, g, b] = paletteColorBytes(palette, z)
    colors[index] = [
      (Math.floor((r * (1 + brightness)) / 256) & 0xFF) / 255,
      (Math.floor((g * (1 + brightness)) / 256) & 0xFF) / 255,
      (Math.floor((b * (1 + brightness)) / 256) & 0xFF) / 255,
    ]
  }
  return colors
}

export function sweepFrame(elapsedMs: number): RGB[] {
  return sweepPaletteFrame(elapsedMs, TWINKLE_PALETTE)
}

export function wipFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Wip LScript (same script as Sweep/Stagger, own palette).
  return sweepPaletteFrame(elapsedMs, WIP_PALETTE)
}

export function halloweenMagicFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, HALLOWEEN_MAGIC_FRAME_MS)
  const counter = Math.floor((frameMs * 200) / 512)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const a = (index * 32 - counter) & 0xFF
    const s = sin8(a)
    if (s === 0) {
      colors[index] = [0, 0, 0]
      continue
    }
    const z = Math.floor((index * 255) / (ZONE_COUNT - 1))
    const [r, g, b] = paletteColorBytes(HALLOWEEN_MAGIC_PALETTE, z)
    if (s === 255) colors[index] = byteRgb(r, g, b)
    else colors[index] = [
      ((r * s) >> 8) / 255,
      ((g * s) >> 8) / 255,
      ((b * s) >> 8) / 255,
    ]
  }
  return colors
}

export function christmasGlowmerryFrame(elapsedMs: number): RGB[] {
  const { frameIndex } = frameClock(elapsedMs, CHRISTMAS_GLOWMERRY_FRAME_MS)
  const t = frameIndex + 1
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const sparkleSeed = mod(x * 17 + y * 23 + t * 5, 113)
    if (sparkleSeed < 2) {
      const blink = mod(t * 7 + x * 3 + y * 11, 100) < 50
      if (blink) {
        colors[index] = [1, 1, 1]
        continue
      }
    }
    const spiralPhase = (x + y) * 0.4 + t * 0.5
    const wave = Math.sin(spiralPhase)
    const brightness = Math.floor(((wave + 1) / 2) * 255 + 0.5)
    if (mod(x + y + t, 20) < 10) colors[index] = byteRgb(brightness, 0, 0)
    else colors[index] = byteRgb(0, brightness, 0)
  }
  return colors
}

export function christmasBlinkFrame(elapsedMs: number): RGB[] {
  const { frameIndex, frameMs } = frameClock(elapsedMs, CHRISTMAS_BLINK_FRAME_MS)
  const flowSpeed = 0.12 + (64 / 255) * 0.5
  const offset = mod((frameIndex + 1) * flowSpeed * 0.67, 8)
  const breath = 0.9 + 0.1 * Math.sin(frameMs / 1600)
  const factor = (200 / 255) * breath
  const edgeZone = 0.45
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const y = index % GRID_ROWS
    const x = Math.floor(index / GRID_ROWS)
    const value = mod(y - x - offset, 8)
    const t = mod(value, 4) / 4
    const mix = clamp((t - (1 - edgeZone)) / edgeZone)
    let r: number
    let g: number
    if (value < 4) {
      r = lerp(255, 0, mix)
      g = lerp(0, 255, mix)
    } else {
      r = lerp(0, 255, mix)
      g = lerp(255, 0, mix)
    }
    let ri = Math.floor(r * factor)
    let gi = Math.floor(g * factor)
    if (ri + gi === 0) ri = 1
    colors[index] = [ri / 255, gi / 255, 0]
  }
  return colors
}

export function christmasCaneFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, CHRISTMAS_CANE_FRAME_MS)
  const speed = 105
  let duration = Math.floor((7200 - speed * 28) * 1.32)
  if (duration < 1848) duration = 1848
  const phase = (mod(frameMs, duration) / duration) * 8
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const spatial = mod(index + phase, 8)
    let r = 255
    let g = 0
    let b = 0
    if (spatial < 3.5) {
      r = 255; g = 0; b = 0
    } else if (spatial < 4.0) {
      const mix = smoother01((spatial - 3.5) / 0.5)
      r = 255
      g = Math.floor(255 * mix + 0.5)
      b = g
    } else if (spatial < 7.5) {
      r = 255; g = 255; b = 255
    } else {
      const mix = smoother01((spatial - 7.5) / 0.5)
      r = 255
      g = Math.floor(255 * (1 - mix) + 0.5)
      b = g
    }
    colors[index] = byteRgb(r, g, b)
  }
  return colors
}

export function christmasHoneyFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, CHRISTMAS_HONEY_FRAME_MS)
  const tf = (256 - 200) / 10
  const fCycle = Math.floor(tf * 6.6 / 65.536 * 65536)
  const t1Cycle = Math.floor(tf * 9.8 / 65.536 * 65536)
  const t2Cycle = Math.floor(tf * 12.5 / 65.536 * 65536)
  const t4Cycle = Math.floor(tf * 0.66 / 65.536 * 65536)
  const f = wave01(mod(frameMs, fCycle) / fCycle) * 5 + 2
  const t1 = wave01(mod(frameMs, t1Cycle) / t1Cycle) * Math.PI * 2
  const t2 = wave01(mod(frameMs, t2Cycle) / t2Cycle) * Math.PI * 2
  const t3 = wave01(mod(frameMs, t1Cycle) / t1Cycle)
  const t4 = mod(frameMs, t4Cycle) / t4Cycle
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = 3 * (index / ZONE_COUNT)
    const y = 0
    const z = (1 + Math.sin(x * f + t1) + Math.cos(y * f + t2)) * 0.5
    let v = wave01(z + t4)
    v = v * v * v
    const h = triangle01(z) / 2 + t3
    colors[index] = hsvToRgb(h, 1, v)
  }
  return colors
}

export class ChristmasDanceSim {
  private readonly positions: number[]

  constructor() {
    this.positions = Array.from({ length: 8 }, () => randInt(0, ZONE_COUNT - 1))
  }

  tick(): RGB[] {
    const intensity = 70
    const fadeFactor = 1 - intensity / 510
    for (let i = 0; i < this.positions.length; i++) {
      this.positions[i] = mod(this.positions[i] + 0.03 * ZONE_COUNT * 0.5, ZONE_COUNT)
    }
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      let colorR = 0, colorG = 0, colorB = 0
      for (let i = 0; i < this.positions.length; i++) {
        const d = Math.abs(index - this.positions[i])
        if (d < 5) {
          let fade = 1 - d * fadeFactor * 0.4
          if (fade < 0) fade = 0
          const [r, g, b] = paletteColorBytes(RED_GREEN_BLUE_PALETTE, mod(index * 5 + (i + 1) * 30, 255))
          colorR += r * fade
          colorG += g * fade
          colorB += b * fade
        }
      }
      colors[index] = [
        Math.floor(Math.min(255, colorR) + 0.5) / 255,
        Math.floor(Math.min(255, colorG) + 0.5) / 255,
        Math.floor(Math.min(255, colorB) + 0.5) / 255,
      ]
    }
    return colors
  }
}

export function christmasSurgeFrame(elapsedMs: number): RGB[] {
  const { frameIndex } = frameClock(elapsedMs, CHRISTMAS_SURGE_FRAME_MS)
  const step = (128 / 255) * 0.5 + 0.05
  const smoothOffset = -(frameIndex + 1) * step
  const width = 8
  const height = GRID_ROWS
  const centerX = Math.floor(width / 2)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const y = index % height
    const x = Math.floor(index / height)
    const v = x <= centerX
      ? (centerX - x) + (height - 1 - y) + smoothOffset
      : (x - centerX) + (height - 1 - y) + smoothOffset
    colors[index] = stripeSurgeColor(Math.floor(v))
  }
  return colors
}

function stripeSurgeColor(v: number): RGB {
  const stripeSeg = 12
  const whiteGap = 3
  const totalSeg = (stripeSeg + whiteGap) * 2
  let pos = mod(v, totalSeg)
  if (pos < stripeSeg) return pos < 3 ? [0, 0, 0] : [1, 0, 0]
  pos -= stripeSeg
  if (pos < whiteGap) return [1, 1, 1]
  pos -= whiteGap
  if (pos < stripeSeg) return pos < 3 ? [0, 0, 0] : [0, 1, 0]
  return [1, 1, 1]
}

export function christmasJumpFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, CHRISTMAS_JUMP_FRAME_MS)
  let basePos = Math.floor(frameMs / 1001)
  basePos = -basePos
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const colorPos = Math.floor(mod(basePos + index, 8) / 2)
    const [r, g, b] = CHRISTMAS_JUMP_COLORS[colorPos]
    colors[index] = byteRgb(r, g, b)
  }
  return colors
}

function sweetWaveFrame(elapsedMs: number, palette: [number, ByteRgb][]): RGB[] {
  // Shared by Valentine-Sweet and Cherry (30 ms frames, speed 6, freq 64, white fg).
  const { frameIndex } = frameClock(elapsedMs, VALENTINE_SWEET_FRAME_MS)
  const step = (1 + (frameIndex + 1) * 6) % 256
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const wavePos = (index * 64 + step) % 256
    const bri = sin8(wavePos) / 255
    const z = Math.floor((index * 256) / ZONE_COUNT)
    const [pr, pg, pb] = paletteColorBytes(palette, z)
    colors[index] = byteRgb(
      Math.floor(255 * (1 - bri) + pr * bri),
      Math.floor(255 * (1 - bri) + pg * bri),
      Math.floor(255 * (1 - bri) + pb * bri),
    )
  }
  return colors
}

export function valentineSweetFrame(elapsedMs: number): RGB[] {
  return sweetWaveFrame(elapsedMs, RED_GREEN_BLUE_PALETTE)
}

export function cherryFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Cherry LScript (same script and timing as Valentine-Sweet).
  return sweetWaveFrame(elapsedMs, CHERRY_PALETTE)
}

export class ValentineBerrySim {
  private startingPoint = 0
  private readonly speed = 50 / 255 / 2
  private readonly blockLength = ZONE_COUNT / 8

  tick(): RGB[] {
    // Direct port of the AiDot Valentine-Berry LScript (24 ms frames).
    if (this.startingPoint > ZONE_COUNT) this.startingPoint = 0
    this.startingPoint += this.speed
    const red = byteRgb(255, 0, 0)
    const white = byteRgb(255, 255, 255)
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      const adjusted = mod(index + Math.floor(this.startingPoint), ZONE_COUNT)
      const blockPosition = Math.floor(adjusted / this.blockLength)
      colors[index] = blockPosition % 2 === 0 ? red : white
    }
    return colors
  }
}

export class ValentineVelvetSim {
  private readonly buffer = Array.from({ length: ZONE_COUNT }, () => ({ r: 128, g: 0, b: 84, hold: 0, decay: 0 }))

  private clampByte(x: number): number {
    return Math.max(0, Math.min(255, Math.floor(x)))
  }

  tick(): RGB[] {
    const minR = 128
    const minG = 0
    const minB = Math.floor(128 * 0.66)
    const density = 20
    const fadeAmount = 6
    const sparkleSpeed = 5
    for (const px of this.buffer) {
      if (px.hold > 0) {
        px.hold -= 1
      } else if (px.decay > 0) {
        const fade = 1 - 0.02 * fadeAmount * (11 - sparkleSpeed) / 10
        px.r = this.clampByte(px.r * fade + minR * (1 - fade))
        px.g = this.clampByte(px.g * fade + minG * (1 - fade))
        px.b = this.clampByte(px.b * fade + minB * (1 - fade))
        px.decay -= 1
      } else if (randInt(0, 100) < density) {
        const z = randInt(0, 255)
        const idx = Math.max(0, Math.min(VALENTINE_VELVET_COLORS.length - 1, Math.floor((z / 256) * VALENTINE_VELVET_COLORS.length)))
        const point = VALENTINE_VELVET_COLORS[idx]
        px.r = this.clampByte(point[0])
        px.g = this.clampByte(point[1])
        px.b = this.clampByte(point[2])
        px.hold = randInt(4, 8)
        px.decay = randInt(12, 24)
      } else {
        px.r = this.clampByte(px.r * 0.95 + minR * 0.05)
        px.g = this.clampByte(px.g * 0.95 + minG * 0.05)
        px.b = this.clampByte(px.b * 0.95 + minB * 0.05)
      }
    }
    return this.buffer.map(px => [px.r / 255, px.g / 255, px.b / 255] as RGB)
  }
}

export function valentineBlushFrame(elapsedMs: number): RGB[] {
  const { frameIndex } = frameClock(elapsedMs, VALENTINE_BLUSH_FRAME_MS)
  const t = (frameIndex * 5) % 256
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const offset = Math.floor(mod((index * 256) / ZONE_COUNT + t, 256))
    colors[index] = paletteRgb(VALENTINE_BLUSH_PALETTE, offset)
  }
  return colors
}

function verticalGradientColors(offset: number, table: ByteRgb[]): RGB[] {
  const gradientHeight = 40
  const segmentSize = gradientHeight / (table.length - 1)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const y = mod((index % GRID_ROWS) + offset, gradientHeight)
    let ci = Math.floor(y / segmentSize)
    if (ci >= table.length - 1) ci = table.length - 2
    const t = (y % segmentSize) / segmentSize
    const a = table[ci]
    const b = table[ci + 1]
    colors[index] = byteRgb(
      Math.floor(lerp(a[0], b[0], t)),
      Math.floor(lerp(a[1], b[1], t)),
      Math.floor(lerp(a[2], b[2], t)),
    )
  }
  return colors
}

export function winterFrame(elapsedMs: number): RGB[] {
  const { frameIndex } = frameClock(elapsedMs, WINTER_FRAME_MS)
  return verticalGradientColors((frameIndex + 1) % 40, WINTER_COLORS)
}

export function springFrame(elapsedMs: number): RGB[] {
  const { frameIndex } = frameClock(elapsedMs, SPRING_FRAME_MS)
  return verticalGradientColors(Math.floor((frameIndex + 1) / 2) % 40, SPRING_COLORS)
}

export function thanksgivingFrame(elapsedMs: number): RGB[] {
  const { frameMs } = frameClock(elapsedMs, THANKSGIVING_FRAME_MS)
  const tGlobal = mod(frameMs, 3000) / 3000
  const first = paletteColorBytes(THANKSGIVING_PALETTE, 0)
  const last = paletteColorBytes(THANKSGIVING_PALETTE, 255)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const pos = index % 4
    if (pos === 0 || pos === 3) {
      colors[index] = byteRgb(first[0], first[1], first[2])
    } else {
      let wavePos = tGlobal + index * 0.02
      wavePos = wavePos - Math.floor(wavePos)
      const waveIndex = Math.floor(wavePos * 255)
      let w = sin8(waveIndex) / 255
      w = w * w
      colors[index] = byteRgb(
        Math.floor(last[0] * w + 0.5),
        Math.floor(last[1] * w + 0.5),
        Math.floor(last[2] * w + 0.5),
      )
    }
  }
  return colors
}

export function thanksgivingSpreadFrame(elapsedMs: number): RGB[] {
  const { frameIndex } = frameClock(elapsedMs, THANKSGIVING_SPREAD_FRAME_MS)
  const centerX = (8 - 1) / 2
  const centerY = (6 - 1) / 2
  const breath = wave01((frameIndex % 110) / 110)
  const factor = 0.6 + 0.4 * breath
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / 6)
    const y = index % 6
    const dx = x - centerX
    const dy = y - centerY
    const dist = Math.sqrt(dx * dx + dy * dy)
    const ripple = mod(Math.floor(dist * 50 - frameIndex * 9), 256)
    const [r, g, b] = paletteColorBytes(THANKSGIVING_SPREAD_PALETTE, ripple)
    colors[index] = byteRgb(
      Math.min(255, Math.floor(r * factor)),
      Math.min(255, Math.floor(g * factor)),
      Math.min(255, Math.floor(b * factor)),
    )
  }
  return colors
}

export function grinchFrame(elapsedMs: number): RGB[] {
  const { frameIndex } = frameClock(elapsedMs, GRINCH_FRAME_MS)
  // The script advances once the 100 ms accumulator passes 100 ms; the first
  // frame has no delta, so the step lands every 5 frames from frame 5.
  const chaserPosition = Math.floor(frameIndex / 5) % ZONE_COUNT
  const headHue = 84 / 255
  const tailHue = 0
  const backgroundHue = 168 / 255
  const chaserLength = 4
  const spaceLength = 4
  const redStart = chaserPosition
  const greenStart = (chaserPosition + chaserLength + spaceLength) % ZONE_COUNT
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    let hue = backgroundHue
    for (let i = 0; i < chaserLength; i++) {
      const redPos = (redStart + i) % ZONE_COUNT
      const greenPos = (greenStart + i) % ZONE_COUNT
      if (index === redPos) hue = tailHue
      if (index === greenPos) hue = headHue
    }
    colors[index] = hsvToRgb(hue, 1, 1)
  }
  return colors
}

function blendRgb(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number, weight: number): ByteRgb {
  const w1 = 255 - weight
  return [
    Math.floor((r1 * w1 + r2 * weight) / 255),
    Math.floor((g1 * w1 + g2 * weight) / 255),
    Math.floor((b1 * w1 + b2 * weight) / 255),
  ]
}

export function superBowlFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Super Bowl LScript (50 ms frames, intensity 230, speed 100, direction 0).
  const { frameMs } = frameClock(elapsedMs, SUPER_BOWL_FRAME_MS)
  const wavePhase = triangle01(mod(frameMs, 3000) / 3000)
  const intensity = 230
  const [rF, gF, bF] = paletteColorBytes(SUPER_BOWL_PALETTE, 0)
  const [rR, gR, bR] = paletteColorBytes(SUPER_BOWL_PALETTE, 255)
  const maxDim = GRID_ROWS
  const forwardPos = (maxDim - 1) * wavePhase
  const reversePos = (maxDim - 1) * (1 - wavePhase)
  const scale = intensity / 255
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const coord = index % GRID_ROWS
    const distF = Math.max(0, 1 - Math.min(1, Math.abs(coord - forwardPos) / (maxDim / 2)))
    const distR = Math.max(0, 1 - Math.min(1, Math.abs(coord - reversePos) / (maxDim / 2)))
    const overlap = distF * distR
    colors[index] = byteRgb(
      Math.floor(Math.min(255, rF * distF + rR * distR + ((rF + rR) / 2) * overlap * 0.4) * scale),
      Math.floor(Math.min(255, gF * distF + gR * distR + ((gF + gR) / 2) * overlap * 0.4) * scale),
      Math.floor(Math.min(255, bF * distF + bR * distR + ((bF + bR) / 2) * overlap * 0.4) * scale),
    )
  }
  return colors
}

export function independenceLeapFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Independence-Leap LScript (80 ms frames, 5 s cycle).
  const { frameMs } = frameClock(elapsedMs, INDEPENDENCE_LEAP_FRAME_MS)
  const cycle = mod(frameMs, 5000) / 5000
  const phase = cycle * Math.PI * 2
  const deepBlue: ByteRgb = [0, 50, 180]
  const deepRed: ByteRgb = [140, 10, 10]
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    if (index >= GRID_ROWS * GRID_COLS) {
      const breathe = 0.4 + 0.6 * (Math.sin(phase) * 0.5 + 0.5)
      colors[index] = byteRgb(
        Math.floor(deepBlue[0] * breathe),
        Math.floor(deepBlue[1] * breathe),
        Math.floor(deepBlue[2] * breathe),
      )
    } else {
      const row = index % GRID_ROWS
      const col = Math.floor(index / GRID_ROWS)
      const t = mod(col / GRID_COLS + cycle, 1)
      const pulse = Math.abs(Math.sin((t + (row / GRID_ROWS) * 0.5) * Math.PI * 4))
      const brightness = 0.4 + 0.6 * pulse
      colors[index] = byteRgb(
        Math.floor(Math.floor(deepBlue[0] + (deepRed[0] - deepBlue[0]) * pulse) * brightness),
        Math.floor(Math.floor(deepBlue[1] + (deepRed[1] - deepBlue[1]) * pulse) * brightness),
        Math.floor(Math.floor(deepBlue[2] + (deepRed[2] - deepBlue[2]) * pulse) * brightness),
      )
    }
  }
  return colors
}

export function jumpFlashFrame(elapsedMs: number, speed: number, palette: [number, ByteRgb][]): RGB[] {
  // Shared by Easter-Jump, Summer, Bloom, New Year-Cheer and St. Patrick's Day (40 ms frames).
  const { frameMs } = frameClock(elapsedMs, JUMP_FLASH_FRAME_MS)
  const duration = Math.max(600, 4000 - Math.floor((speed * 2000) / 128))
  const now = mod(frameMs, duration) / duration
  const groupCount = Math.max(1, Math.floor((ZONE_COUNT + 1) / 2))
  const phases: number[] = new Array(groupCount + 1)
  const colorsA: ByteRgb[] = new Array(groupCount + 1)
  const colorsB: ByteRgb[] = new Array(groupCount + 1)
  const breathA: number[] = new Array(groupCount + 1)
  const breathB: number[] = new Array(groupCount + 1)
  for (let i = 1; i <= groupCount; i++) {
    const set = (i - 1) % 3
    const first = set * 102
    const second = first + 51
    colorsA[i] = paletteColorBytes(palette, first)
    colorsB[i] = paletteColorBytes(palette, second)
    phases[i] = (i * 0.12) % 1
    const a = mod(now + phases[i], 1)
    const b = mod(a + 0.5, 1)
    const wa = sin8(Math.floor(a * 255)) / 255
    const wb = sin8(Math.floor(b * 255)) / 255
    breathA[i] = wa * wa
    breathB[i] = wb * wb
  }
  const peakLimit = 0.90
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const group = Math.min(groupCount, Math.floor(index / 2) + 1)
    const even = index % 2 === 0
    const breath = even ? breathA[group] : breathB[group]
    const packed = even ? colorsA[group] : colorsB[group]
    const gain = Math.max(0, Math.min(peakLimit, 0.3 + 0.7 * breath))
    colors[index] = byteRgb(
      Math.floor(packed[0] * gain),
      Math.floor(packed[1] * gain),
      Math.floor(packed[2] * gain),
    )
  }
  return colors
}

export function candyFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Candy LScript (40 ms frames, defaults: speed 128, intensity 128, white fg).
  const { frameMs } = frameClock(elapsedMs, CANDY_FRAME_MS)
  const timeBase = (frameMs * 128) / 5000
  const scale = 128 / 4
  const center = (ZONE_COUNT - 1) / 2
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const offset = (index - center) * scale
    const waveIn = mod(offset - timeBase, 256)
    const waveOut = mod((center - index) * scale - timeBase, 256)
    const s1 = sin8(waveIn)
    const s2 = sin8(waveOut)
    const [pr, pg, pb] = paletteColorBytes(RED_GREEN_BLUE_PALETTE, Math.floor((index * 256) / ZONE_COUNT))
    const [r1, g1, b1] = blendRgb(255, 255, 255, pr, pg, pb, s1)
    const [r2, g2, b2] = blendRgb(255, 255, 255, pr, pg, pb, s2)
    const [rf, gf, bf] = blendRgb(r1, g1, b1, r2, g2, b2, 127)
    colors[index] = byteRgb(rf, gf, bf)
  }
  return colors
}

export function twilightFrame(): RGB[] {
  // Direct port of the AiDot Twilight LScript (1000 ms frames): top zones only.
  const colors: RGB[] = Array.from({ length: ZONE_COUNT }, () => [0, 0, 0] as RGB)
  colors[48] = byteRgb(255, 98, 0)
  colors[49] = byteRgb(255, 98, 0)
  return colors
}

export function skyFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Sky LScript (40 ms frames, wind 85, 18 s cycle).
  const { frameMs } = frameClock(elapsedMs, SKY_FRAME_MS)
  const windSpeed = (85 / 100) * 3.5
  const tw = (mod(frameMs, 18000) / 18000) * windSpeed
  const skyHue = 0.60
  const topCount = 2
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let i = 0; i < ZONE_COUNT; i++) {
    if (i < topCount) {
      const barPos = mod(i / topCount + tw * 0.45, 1)
      colors[i] = hsvToRgb(skyHue, 0.75, 0.70 + wave01(barPos) * 0.15)
    } else {
      const gridIndex = i - topCount
      const x = gridIndex % 8
      const y = Math.floor(gridIndex / 8)
      const nx = x / 7
      const ny = y / 5
      const pos1 = mod(nx + tw + ny * 0.18, 1)
      const pos2 = mod(nx * 0.65 - tw * 0.65 + ny * 0.32 + 0.23, 1)
      const cloud = triangle01(pos1) * 0.65 + wave01(pos2) * 0.35 + ny * 0.10
      if (cloud < 0.43) {
        colors[i] = hsvToRgb(skyHue, 0.88, 0.62)
      } else if (cloud > 0.64) {
        colors[i] = hsvToRgb(skyHue, 0.0, 0.95)
      } else {
        const k = (cloud - 0.43) / 0.21
        colors[i] = hsvToRgb(skyHue, (1 - k) * 0.88, (1 - k) * 0.62 + k * 0.95)
      }
    }
  }
  return colors
}

export function surroundFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Surround LScript (24 ms frames, speed 200).
  const { frameMs } = frameClock(elapsedMs, SURROUND_FRAME_MS)
  const t1Cycle = Math.floor((65536 * 1 * 5) / 200)
  const t2Cycle = Math.floor((65536 * 2 * 5) / 200)
  const t1 = mod(frameMs, t1Cycle) / t1Cycle
  const t2 = mod(frameMs, t2Cycle) / t2Cycle
  const legs = 10
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    let h = index / ZONE_COUNT + wave01(t1)
    h = h + mod(((index / ZONE_COUNT + t2) * legs) / 2, 0.5)
    let v = wave01(h + t2)
    v = v * v
    colors[index] = hsvToRgb(h, 1, clamp(v))
  }
  return colors
}

export function offsetFlowFrame(elapsedMs: number, palette: [number, ByteRgb][]): RGB[] {
  // Shared by Cotton and Aurae (60 ms frames, speed 56, intensity 98).
  const { frameIndex } = frameClock(elapsedMs, COTTON_FRAME_MS)
  const speed = Math.floor(1 + (56 / 255) * (10 - 1))
  const intensity = 98 / 255
  const density = 0.5 + intensity * intensity * 49.5
  const t = (frameIndex * speed) % 256
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const offset = mod(Math.floor(index * density + t), 256)
    colors[index] = paletteRgb(palette, offset)
  }
  return colors
}

export function flowShiftFrame(elapsedMs: number, palette: [number, ByteRgb][]): RGB[] {
  // Shared by Oblique, Current, Spin and Glimmer (60 ms frames, speed 94, intensity 47).
  const { frameMs } = frameClock(elapsedMs, FLOW_SHIFT_FRAME_MS)
  const speed = 5000 - Math.floor((94 * 4950) / 255)
  const density = Math.floor(1 + (47 / 255) * (50 - 1))
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const t = mod(Math.floor((frameMs * 1000) / speed + index * density), 256)
    colors[index] = paletteRgb(palette, t)
  }
  return colors
}

export function driftFrame(elapsedMs: number, palette: [number, ByteRgb][]): RGB[] {
  // Shared by Drift and Wick (40 ms frames).
  const { frameIndex, frameMs } = frameClock(elapsedMs, DRIFT_FRAME_MS)
  const offset = (frameIndex + 1) % 256
  const t = frameMs / 1000
  const wave1 = Math.sin(t * 0.2) * 64
  const wave2 = Math.sin(t * 0.3) * 64
  const wave3 = (Math.sin(t * 0.15) + 1) * 40
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const i = (index + offset) % ZONE_COUNT
    let idx = (Math.cos(((i * 15 + wave1) * Math.PI) / 128) + Math.sin(((i * 23 + wave2) * Math.PI) / 128)) * 127
    idx = Math.max(0, Math.min(255, idx + 128))
    const lum = idx > wave3 ? idx - wave3 : 0
    const [r, g, b] = paletteColorBytes(palette, Math.floor(idx))
    colors[index] = byteRgb(
      Math.floor((r * lum) / 255 + 0.5),
      Math.floor((g * lum) / 255 + 0.5),
      Math.floor((b * lum) / 255 + 0.5),
    )
  }
  return colors
}

export function luminaFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Lumina LScript (24 ms frames, speed 255, mode 0).
  const { frameMs } = frameClock(elapsedMs, LUMINA_FRAME_MS)
  const duration = 30000 - Math.floor((255 * 23000) / 255)
  const baseZ = Math.floor((mod(frameMs, duration) / duration) * 255)
  const step = LUMINA_PALETTE.length / ZONE_COUNT
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const z = mod(baseZ + Math.floor(step * index) * 255, 256)
    colors[index] = paletteRgb(LUMINA_PALETTE, z)
  }
  return colors
}

function surgeStripeColor(position: number): RGB {
  const stripeWidth = 15
  const borderWidth = 2
  const colorCount = SURGE_PALETTE.length
  const totalSegment = stripeWidth + borderWidth
  const normalizedPos = mod(position, colorCount * totalSegment)
  const segmentIndex = Math.floor(normalizedPos / totalSegment)
  const posInSegment = normalizedPos % totalSegment
  if (posInSegment >= stripeWidth) return [1, 1, 1]
  const colorZ = Math.floor(((segmentIndex % colorCount) * 255) / Math.max(1, colorCount - 1))
  const base = paletteColorBytes(SURGE_PALETTE, colorZ)
  const posInStripe = posInSegment / stripeWidth
  const edgeWidth = 0.2
  let brightness: number
  if (posInStripe < edgeWidth) {
    brightness = 0.3 + (posInStripe / edgeWidth) * 0.7
  } else if (posInStripe > 1 - edgeWidth) {
    const t = (posInStripe - (1 - edgeWidth)) / edgeWidth
    brightness = 1.0 - t * 0.7
  } else {
    const centerPos = (posInStripe - edgeWidth) / (1 - 2 * edgeWidth)
    brightness = 0.9 + 0.3 * Math.sin(centerPos * Math.PI)
  }
  brightness = Math.max(0.2, Math.min(1.3, brightness))
  return byteRgb(
    Math.min(255, Math.floor(base[0] * brightness)),
    Math.min(255, Math.floor(base[1] * brightness)),
    Math.min(255, Math.floor(base[2] * brightness)),
  )
}

export function surgeFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Surge LScript (100 ms frames, speed 128).
  const { frameIndex } = frameClock(elapsedMs, SURGE_FRAME_MS)
  const totalWidth = (15 + 2) * SURGE_PALETTE.length
  const offset = mod(-(frameIndex + 1), totalWidth)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const y = index % GRID_ROWS
    const x = Math.floor(index / GRID_ROWS)
    colors[index] = surgeStripeColor(x + y - offset)
  }
  return colors
}

export function diagonalStripeFrame(elapsedMs: number, palette: [number, ByteRgb][]): RGB[] {
  // Shared by Spiral and Glowtide (40 ms frames, speed 128).
  const { frameIndex } = frameClock(elapsedMs, SPIRAL_FRAME_MS)
  const stripeWidth = 4
  const colorCount = palette.length
  const stripeColors: RGB[] = []
  for (let i = 0; i < colorCount; i++) {
    const z = Math.floor((i * 255) / (colorCount - 1))
    stripeColors.push(paletteRgb(palette, z))
  }
  const speedStep = 0.05 + (128 / 128) * 0.15
  const total = colorCount * stripeWidth
  const offset = mod(-(frameIndex + 1) * speedStep, total)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const y = index % GRID_ROWS
    const x = Math.floor(index / GRID_ROWS)
    const value = mod(x - y - offset, total)
    const colorIndex = mod(Math.floor(value / stripeWidth), colorCount)
    colors[index] = stripeColors[colorIndex] ?? [0, 0, 0]
  }
  return colors
}

export function flickFrame(elapsedMs: number): RGB[] {
  // Direct port of the AiDot Flick LScript (50 ms frames, fade 64).
  const { frameMs } = frameClock(elapsedMs, FLICK_FRAME_MS)
  const t = mod((frameMs * 8) / (256 - 64), 256)
  const colors: RGB[] = new Array(ZONE_COUNT)
  for (let index = 0; index < ZONE_COUNT; index++) {
    const x = Math.floor(index / GRID_ROWS)
    const y = index % GRID_ROWS
    const v1 = sin8(mod(x * 30 + t, 256))
    const v2 = sin8(mod(y * 30 + t, 256))
    const dx = Math.abs(x + v2 / 32 - GRID_COLS / 2)
    const dy = Math.abs(y + v1 / 32 - GRID_ROWS / 2)
    if (Math.abs(dx - dy) < 1.5 || Math.abs(GRID_COLS - dx - dy) < 1.5) {
      colors[index] = paletteRgb(FLICK_PALETTE, v1)
    } else {
      colors[index] = [0, 0, 0]
    }
  }
  return colors
}

export class PairFlameSim {
  private readonly w = GRID_COLS
  private readonly h = GRID_ROWS
  private readonly intensity: number
  private readonly boost: number
  private readonly ignition: number
  private readonly maxcool: number
  private readonly duration: number
  private readonly transitionDuration: number
  private readonly totalPixelsHeight: number
  private readonly displaySmoothingPercent: number
  private readonly heat: Uint32Array
  private readonly colorTable: RGB[]
  private lastIt = 0
  private transitionStart = 0
  private blendPts = 0
  private blend = 0

  constructor(c1: ByteRgb, c2: ByteRgb) {
    // Shared by the 13 two-colour pair presets: intensity 2, speed 25, offset 5, 30 ms frames.
    this.intensity = 50
    this.boost = Math.floor(this.intensity / 8)
    this.totalPixelsHeight = this.h + 5
    this.ignition = Math.max(3, Math.floor(this.totalPixelsHeight / 10) & 0xFF)
    this.maxcool = Math.floor((((20 + (255 - this.intensity) / 3) * 16) / this.totalPixelsHeight) + 2)
    const rawSpeed = 25 * 1.8
    const normalizedSpeed = Math.floor(21 + ((rawSpeed - 1) / 50) * (100 - 21))
    this.duration = Math.max(1, 256 - normalizedSpeed)
    this.transitionDuration = Math.max(24, this.duration)
    this.displaySmoothingPercent = 40 + Math.floor(((50 - 25) * (100 - 40)) / (50 - 1))
    this.heat = new Uint32Array(this.w * this.totalPixelsHeight + 1)
    this.colorTable = new Array(241)
    const gradient = (first: number, last: number, origin: number, span: number, a: ByteRgb, b: ByteRgb) => {
      const dr = b[0] - a[0]
      const dg = b[1] - a[1]
      const db = b[2] - a[2]
      for (let i = first; i <= last; i++) {
        const s = (i - origin) / span
        this.colorTable[i] = [
          Math.floor(a[0] + dr * s) / 255,
          Math.floor(a[1] + dg * s) / 255,
          Math.floor(a[2] + db * s) / 255,
        ]
      }
    }
    const base: ByteRgb = [Math.floor((c2[0] + 1) / 2), Math.floor((c2[1] + 1) / 2), Math.floor((c2[2] + 1) / 2)]
    gradient(0, 24, 0, 25, [0, 0, 0], c1)
    gradient(25, 129, 25, 105, c1, base)
    gradient(130, 240, 130, 110, base, c2)
  }

  private displayBlend(pts: number) {
    if (pts !== this.blendPts) {
      const elapsed = Math.min(Math.max(0, pts - this.transitionStart), this.transitionDuration)
      this.blend = Math.floor((elapsed * 256) / this.transitionDuration)
      this.blendPts = pts
    }
    return this.blend
  }

  private displayTemperature(packed: number, blend: number) {
    const from = packed & 0xFFFF
    const to = (packed >>> 8) & 0xFF00
    return Math.floor((from * (256 - blend) + to * blend) / 256)
  }

  tick(ptsMs: number): RGB[] {
    const it = Math.floor(ptsMs / this.duration)
    const changing = it !== this.lastIt
    const cooling = changing ? this.maxcool : 4
    for (let x = 1; x <= this.w; x++) {
      const column = (x - 1) * this.totalPixelsHeight
      for (let i = 0; i < this.totalPixelsHeight; i++) {
        const cool = randInt(1, cooling) - 1
        let minTemp = 0
        if (i < this.ignition) minTemp = Math.floor((this.ignition - i) / 4) + 190
        const index = column + i + 1
        const packed = this.heat[index]
        const temp = Math.max((packed >>> 24) - cool, minTemp)
        this.heat[index] = ((packed & 0xFFFFFF) | (temp << 24)) >>> 0
      }
      if (changing) {
        for (let k = this.totalPixelsHeight; k >= 3; k--) {
          const index = column + k
          const prev1 = this.heat[index - 1] >>> 24
          const prev2 = this.heat[index - 2] >>> 24
          const temp = Math.floor((prev1 + (prev2 << 1)) / 3)
          this.heat[index] = ((this.heat[index] & 0xFFFFFF) | (temp << 24)) >>> 0
        }
        if (randInt(0, 255) <= this.intensity) {
          const y = randInt(1, this.ignition)
          const bst = Math.floor(((17 + this.boost) * (this.ignition - y / 2)) / this.ignition)
          const spark = randInt(96 + 2 * bst, 207 + bst)
          if (y <= this.totalPixelsHeight) {
            const index = column + y
            const packed = this.heat[index]
            const temp = Math.min((packed >>> 24) + spark, 255)
            this.heat[index] = ((packed & 0xFFFFFF) | (temp << 24)) >>> 0
          }
        }
      }
    }
    if (this.displaySmoothingPercent > 0 && changing) {
      const weight = this.displayBlend(ptsMs)
      for (let bottom = this.totalPixelsHeight; bottom <= this.w * this.totalPixelsHeight; bottom += this.totalPixelsHeight) {
        for (let index = bottom - this.h + 1; index <= bottom; index++) {
          const packed = this.heat[index]
          const target = (packed & 0xFF000000) >>> 0
          this.heat[index] = (target | (target >>> 8) | this.displayTemperature(packed, weight)) >>> 0
        }
      }
      this.transitionStart = ptsMs
      this.blend = 0
    }
    this.lastIt = it
    return this.render(ptsMs)
  }

  private render(ptsMs: number): RGB[] {
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      const y = index % this.h
      const heatIndex = (Math.floor(index / this.h) + 1) * this.totalPixelsHeight - y
      const packed = heatIndex >= 1 && heatIndex < this.heat.length ? this.heat[heatIndex] : 0
      let temp = (packed >>> 24) * 256
      if (this.displaySmoothingPercent > 0) {
        const smoothed = this.displayTemperature(packed, this.displayBlend(ptsMs))
        temp = temp + Math.floor(((smoothed - temp) * this.displaySmoothingPercent) / 100)
      }
      const weight = Math.floor((Math.max(0, 2 * (y + 1) - this.h) * 256) / this.h)
      const baseTemp = 185 * 256 + Math.floor(((temp - 128 * 256) * 90) / 128)
      temp = temp + Math.floor(((baseTemp - temp) * weight) / 256)
      let z = Math.min(Math.floor(temp / 256), 240)
      if (y === this.h - 1) z = Math.max(z, 130)
      colors[index] = this.colorTable[z] ?? [0, 0, 0]
    }
    return colors
  }
}

export class MeteorShowerSim {
  private readonly brightness: number[][] = Array.from({ length: GRID_COLS * GRID_ROWS }, () => [0, 0, 0])
  private readonly meteors: { col: number; color: ByteRgb; len: number; speed: number; pos: number }[] = []
  private readonly decay = 0.85
  private readonly normalMax = 8
  private readonly burstMax = 24
  private readonly normalSpawnChance = 0.18
  private readonly burstSpawnChance = 0.72
  private burstMode = false

  private spawnMeteor() {
    const maxMeteors = this.burstMode ? this.burstMax : this.normalMax
    if (this.meteors.length >= maxMeteors) return
    const col = randInt(0, GRID_COLS - 1)
    const color = METEOR_SHOWER_COLORS[randInt(1, METEOR_SHOWER_COLORS.length) - 1]
    const len = randInt(3, 5)
    const speed = randInt(1, 2)
    this.meteors.push({ col, color, len, speed, pos: -len })
  }

  tick(ptsMs: number): RGB[] {
    // Direct port of the AiDot Meteor Shower LScript (33 ms frames, 7 s burst cycle).
    const phase = mod(ptsMs, 7000) / 7000
    this.burstMode = phase >= 4 / 7
    for (const cell of this.brightness) {
      cell[0] *= this.decay
      cell[1] *= this.decay
      cell[2] *= this.decay
    }
    let i = 0
    while (i < this.meteors.length) {
      const m = this.meteors[i]
      m.pos += m.speed * 0.25
      for (let j = 0; j < m.len; j++) {
        const row = Math.floor(m.pos - j)
        if (row >= 0 && row < GRID_ROWS) {
          const index = m.col * GRID_ROWS + row
          const fade = 1 - j / m.len
          this.brightness[index][0] += m.color[0] * fade / 255
          this.brightness[index][1] += m.color[1] * fade / 255
          this.brightness[index][2] += m.color[2] * fade / 255
        }
      }
      if (m.pos - m.len > GRID_ROWS) {
        this.meteors[i] = this.meteors[this.meteors.length - 1]
        this.meteors.pop()
      } else {
        i += 1
      }
    }
    const maxMeteors = this.burstMode ? this.burstMax : this.normalMax
    const spawnChance = this.burstMode ? this.burstSpawnChance : this.normalSpawnChance
    if (Math.random() < spawnChance && this.meteors.length < maxMeteors) this.spawnMeteor()
    const colors: RGB[] = Array.from({ length: ZONE_COUNT }, () => [0, 0, 0] as RGB)
    for (let index = 0; index < SIDE_ZONE_COUNT; index++) {
      const cell = this.brightness[index]
      colors[index] = [
        Math.floor(Math.min(255, cell[0] * 255)) / 255,
        Math.floor(Math.min(255, cell[1] * 255)) / 255,
        Math.floor(Math.min(255, cell[2] * 255)) / 255,
      ]
    }
    return colors
  }
}

export class CoalsSim {
  private data: { flag: number; r: number; g: number; b: number }[]
  private fadeUpAmount: number
  private fadeDownAmount: number
  private intensity: number
  private readonly palette: [number, ByteRgb][]
  private firstTick = true

  constructor(speed = 128, brightness = 127, intensity = 200, palette: [number, ByteRgb][] = COALS_PALETTE) {
    // AiDot Coals defaults: brightness 127, speed 128, intensity 200.
    // Twinkle uses the same script with its own multicolor palette.
    this.fadeUpAmount = brightness > 28 ? (8 + speed) >> 2 : 68 - brightness
    this.fadeDownAmount = brightness > 28 ? (8 + speed) >> 3 : 68 - brightness
    this.intensity = intensity
    this.palette = palette
    this.data = Array.from({ length: ZONE_COUNT }, () => ({ flag: 0, r: 0, g: 0, b: 0 }))
  }

  tick(): RGB[] {
    // onFrame: spawn up to 5 embers in each of 2 passes.
    const passes = Math.floor(ZONE_COUNT / 50) + 1
    for (let i = 0; i < passes; i++) {
      if (randInt(0, 255) > this.intensity) continue
      for (let j = 0; j < 5; j++) {
        const index = randInt(0, ZONE_COUNT - 1)
        const cell = this.data[index]
        // Lua leaves data[0] nil until the first onRender pass.
        if (!(this.firstTick && index === 0) && cell.flag === 0 && cell.r === 0 && cell.g === 0 && cell.b === 0) {
          const [r, g, b] = paletteColorBytes(this.palette, randInt(0, 255))
          cell.flag = 1
          cell.r = r
          cell.g = g
          cell.b = b
        }
      }
    }

    // onRender: brighten then fade each ember, as in the script.
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      const cell = this.data[index]
      let flag = cell.flag
      let r = cell.r
      let g = cell.g
      let b = cell.b
      const preR = r
      const preG = g
      const preB = b
      if (flag > 0) {
        if (flag === 1) {
          flag = 2
        } else {
          const nonzeroscale = this.fadeDownAmount !== 0 ? 1 : 0
          if (r !== 0) r += ((r * this.fadeUpAmount) >> 8) + nonzeroscale
          if (g !== 0) g += ((g * this.fadeUpAmount) >> 8) + nonzeroscale
          if (b !== 0) b += ((b * this.fadeUpAmount) >> 8) + nonzeroscale
          r = Math.min(r, 255)
          g = Math.min(g, 255)
          b = Math.min(b, 255)
          if (r === 255 || g === 255 || b === 255) flag = 0
          if (preR === r && preG === g && preB === b) {
            r = Math.min(r + r, 255)
            g = Math.min(g + g, 255)
            b = Math.min(b + b, 255)
          }
        }
      } else if (r > 0 || g > 0 || b > 0) {
        const scaleFixed = (255 - this.fadeDownAmount) + 1
        r = (r * scaleFixed) >> 8
        g = (g * scaleFixed) >> 8
        b = (b * scaleFixed) >> 8
      }
      cell.flag = flag
      cell.r = r
      cell.g = g
      cell.b = b
      colors[index] = [r / 255, g / 255, b / 255]
    }
    this.firstTick = false
    return colors
  }
}

export class CampfireSim {
  private readonly w = GRID_COLS
  private readonly h = GRID_ROWS
  private readonly offset: number
  private readonly totalPixelsHeight: number
  private readonly ignition: number
  private readonly maxcool: number
  private readonly duration: number
  private readonly intensity: number
  private readonly boost: number
  private readonly originalIntensity: number
  private readonly heat: number[][]
  private readonly colorTable: RGB[]
  private lastIt = 0

  constructor(speed = 10, originalIntensity = 3, offset = 5, palette: [number, ByteRgb][] = CAMPFIRE_PALETTE) {
    // Campfire (intensity 3, speed 10, offset 5) and Icefire (intensity 1,
    // speed 14, offset 4) use the same AiDot script with different palettes.
    this.originalIntensity = originalIntensity
    const normalizedSpeed = Math.floor(100 + (speed / 255) * (200 - 100))
    this.intensity = originalIntensity === 1 ? 50 : originalIntensity === 2 ? 80 : 180
    this.offset = offset
    this.totalPixelsHeight = this.h + this.offset
    this.boost = Math.floor(this.intensity / 8)
    this.ignition = Math.max(3, Math.floor(this.totalPixelsHeight / 10) & 0xFF)
    this.maxcool = Math.floor((((20 + (255 - this.intensity) / 3) * 16) / this.totalPixelsHeight) + 2)
    this.duration = Math.max(1, 256 - normalizedSpeed)
    this.heat = Array.from({ length: this.w + 1 }, () => new Array(this.totalPixelsHeight + 1).fill(0))
    const first = palette[0][1]
    this.colorTable = Array.from({ length: 256 }, (_, i) => {
      const rgb: ByteRgb = i < 25
        ? [
            Math.floor(first[0] * i / 25),
            Math.floor(first[1] * i / 25),
            Math.floor(first[2] * i / 25),
          ]
        : paletteColorBytes(palette, i)
      return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255] as RGB
    })
  }

  tick(ptsMs: number): RGB[] {
    const it = Math.floor(ptsMs / this.duration)
    const changing = it !== this.lastIt
    for (let x = 1; x <= this.w; x++) {
      for (let i = 0; i < this.totalPixelsHeight; i++) {
        const cool = (changing ? randInt(1, this.maxcool) : randInt(1, 4)) - 1
        let minTemp = 0
        if (i < this.ignition) minTemp = Math.floor((this.ignition - i) / 4) + 190
        const temp = Math.max(this.heat[x][i + 1] - cool, 0) & 0xFF
        this.heat[x][i + 1] = Math.max(temp, minTemp)
      }
      if (changing) {
        for (let k = this.totalPixelsHeight; k >= 3; k--) {
          this.heat[x][k] = Math.floor((this.heat[x][k - 1] + (this.heat[x][k - 2] << 1)) / 3)
        }
        if (randInt(0, 255) <= this.intensity) {
          const y = randInt(1, this.ignition)
          const bst = Math.floor((17 + this.boost) * (this.ignition - y / 2) / this.ignition)
          this.heat[x][y] = Math.min(this.heat[x][y] + randInt(96 + 2 * bst, 207 + bst), 255)
        }
      }
    }
    if (this.originalIntensity === 1 && changing && this.w > 1) {
      for (let y = 1; y <= this.totalPixelsHeight; y++) {
        const row: number[] = new Array(this.w + 1).fill(0)
        for (let x = 1; x <= this.w; x++) {
          const left = x > 1 ? this.heat[x - 1][y] : this.heat[x][y]
          const right = x < this.w ? this.heat[x + 1][y] : this.heat[x][y]
          let avg = Math.floor((this.heat[x][y] * 2 + left + right) / 4)
          const maxDiff = 30
          if (x > 1) {
            const diff = Math.abs(avg - this.heat[x - 1][y])
            if (diff > maxDiff) avg = this.heat[x - 1][y] + (avg > this.heat[x - 1][y] ? maxDiff : -maxDiff)
          }
          row[x] = avg
        }
        for (let x = 1; x <= this.w; x++) this.heat[x][y] = row[x]
      }
    }
    this.lastIt = it
    return this.render()
  }

  private render(): RGB[] {
    const colors: RGB[] = new Array(ZONE_COUNT)
    for (let index = 0; index < ZONE_COUNT; index++) {
      const x = Math.floor(index / this.h) + 1
      const y = this.h - (index % this.h) + this.offset
      const cell = this.heat[x] ? this.heat[x][y] : 0
      const z = Math.min(cell || 0, 240)
      colors[index] = this.colorTable[z]
    }
    return colors
  }
}

function scaleRgb(a: RGB, k: number): RGB {
  return [clamp(a[0] * k), clamp(a[1] * k), clamp(a[2] * k)]
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const hue = fract(h) * 6
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs((hue % 2) - 1))
  const m = l - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (hue < 1) { r = c; g = x }
  else if (hue < 2) { r = x; g = c }
  else if (hue < 3) { g = c; b = x }
  else if (hue < 4) { g = x; b = c }
  else if (hue < 5) { r = x; b = c }
  else { r = c; b = x }
  return [clamp(r + m), clamp(g + m), clamp(b + m)]
}

function hashString(text: string) {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0
  return Math.abs(hash)
}

function hash1(n: number, seed: number) {
  return fract(Math.sin(n * 127.1 + seed * 311.7) * 43758.5453)
}

function noise1(x: number, seed: number) {
  const i = Math.floor(x)
  const f = x - i
  const u = f * f * (3 - 2 * f)
  return lerp(hash1(i, seed), hash1(i + 1, seed), u)
}

function fbm1(x: number, seed: number) {
  return 0.55 * noise1(x, seed) + 0.28 * noise1(x * 2.07 + 3.1, seed + 1.7) + 0.17 * noise1(x * 4.1 - 1.3, seed + 3.3)
}

function seededRandom(seed: number) {
  let state = (seed >>> 0) || 1
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function rgbwToHex(rgbw: number[]) {
  const [r = 0, g = 0, b = 0] = rgbw
  return '#' + [r, g, b].map(c => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')
}

function kelvinToRgb(kelvin: number): RGB {
  const t = Math.max(1000, Math.min(6500, kelvin)) / 100
  let r: number, g: number, b: number
  if (t <= 66) {
    r = 255
    g = 99.47 * Math.log(t) - 161.12
    b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04
  } else {
    r = 329.7 * Math.pow(t - 60, -0.1332)
    g = 288.12 * Math.pow(t - 60, -0.0755)
    b = 255
  }
  return [clamp(r / 255), clamp(g / 255), clamp(b / 255)]
}

const NAMED_COLORS: [RegExp, RGB][] = [
  [/\bred\b/, [1, 0.06, 0.04]],
  [/\borange\b/, [1, 0.34, 0.04]],
  [/\bamber\b|\bgold\b/, [1, 0.63, 0.1]],
  [/\byellow\b/, [1, 0.88, 0.15]],
  [/\blime\b/, [0.55, 1, 0.15]],
  [/\bgreen\b/, [0.1, 0.85, 0.22]],
  [/\bcyan\b|\bteal\b|\baqua\b/, [0.08, 0.85, 1]],
  [/\bblue\b/, [0.1, 0.32, 1]],
  [/\bpurple\b|\bviolet\b/, [0.48, 0.15, 1]],
  [/\bpink\b|\bmagenta\b|\brose\b/, [1, 0.2, 0.62]],
  [/\bwhite\b/, [1, 1, 1]],
]

function extractNamedColors(lower: string) {
  const found: { index: number; rgb: RGB }[] = []
  for (const [pattern, rgb] of NAMED_COLORS) {
    const match = pattern.exec(lower)
    if (match) found.push({ index: match.index, rgb })
  }
  found.sort((a, b) => a.index - b.index)
  return found.map(item => item.rgb)
}

type EffectStyle =
  | 'firefly' | 'rainbow' | 'thunder' | 'sparkle'
  | 'flow' | 'gradient' | 'festival' | 'breathe'
  | 'flame' | 'coals' | 'ember' | 'lava' | 'ash'
  | 'candle' | 'wick' | 'kindle' | 'hearth' | 'flick'

interface Dot {
  phase: number
  height: number
  wobble: number
  wobbleSpeed: number
  drift: number
  width: number
  twinkleSpeed: number
  color: number
}

interface EffectInfo {
  style: EffectStyle
  palette: RGB[]
  seed: number
  speed: number
  dots: Dot[]
}

function buildPalette(lower: string, colors: RGB[], seed: number): RGB[] {
  if (colors.length >= 2) {
    return colors.length >= 3 ? colors.slice(0, 3) : [colors[0], colors[1], [0.95, 0.97, 1]]
  }
  if (colors.length === 1) {
    return [colors[0], mixRgb(colors[0], [1, 1, 1], 0.4), [1, 0.96, 0.86]]
  }
  if (/icefire|blue fire|blue flame/.test(lower)) return [[0.03, 0.12, 0.75], [0.08, 0.58, 1], [0.78, 0.95, 1]]
  if (/fire|flame|ember|coal|lava|ash|hearth|wick|kindle|candle|campfire|flick/.test(lower)) {
    return [[0.42, 0.015, 0], [1, 0.25, 0.03], [1, 0.78, 0.3]]
  }
  if (/snow|winter|frost|ice/.test(lower)) return [[0.25, 0.55, 0.95], [0.65, 0.88, 1], [1, 1, 1]]
  if (/ocean|sea|wave|water|river|ripple|tide|rain/.test(lower)) return [[0.02, 0.22, 0.65], [0.05, 0.72, 0.95], [0.35, 0.95, 0.85]]
  if (/aurora|northern/.test(lower)) return [[0.08, 0.9, 0.5], [0.08, 0.75, 0.95], [0.55, 0.25, 0.95]]
  if (/sunset|sunrise|dawn|dusk|autumn|fall/.test(lower)) return [[1, 0.28, 0.04], [1, 0.42, 0.4], [0.55, 0.18, 0.75]]
  if (/christmas|xmas|holly/.test(lower)) return [[1, 0.05, 0.04], [0.1, 0.85, 0.22], [1, 1, 1]]
  if (/halloween|pumpkin/.test(lower)) return [[1, 0.32, 0.01], [0.45, 0.08, 0.72], [1, 0.75, 0.2]]
  if (/valentine|heart|love/.test(lower)) return [[1, 0.05, 0.28], [1, 0.4, 0.6], [1, 0.88, 0.92]]
  if (/easter|spring/.test(lower)) return [[1, 0.62, 0.8], [0.65, 0.95, 0.65], [0.68, 0.8, 1]]
  if (/patriot|4th|july|usa/.test(lower)) return [[1, 0.05, 0.05], [1, 1, 1], [0.08, 0.2, 0.95]]
  if (/forest|nature|garden|leaves/.test(lower)) return [[0.08, 0.65, 0.2], [0.55, 0.88, 0.15], [1, 0.85, 0.2]]
  if (/galaxy|nebula|space|cosmic/.test(lower)) return [[0.22, 0.08, 0.8], [0.55, 0.12, 0.9], [0.05, 0.6, 0.95]]
  if (/warmth|warm|relax|calm|cozy|soft|night|sleep|moon/.test(lower)) return [[1, 0.38, 0.1], [1, 0.62, 0.28], [1, 0.82, 0.55]]
  const hue = fract(seed * 0.61803398875)
  return [hslToRgb(hue, 0.9, 0.55), hslToRgb(hue + 0.18, 0.85, 0.55), hslToRgb(hue + 0.45, 0.85, 0.6)]
}

function makeDots(seed: number, count: number, kind: 'firefly' | 'sparkle' | 'ash'): Dot[] {
  const random = seededRandom(seed + count * 17)
  return Array.from({ length: count }, (_, i) => {
    // Spread the dots over the whole stick so they never bunch into one band.
    const spread = (i + 0.15 + random() * 0.7) / count
    const height = kind === 'firefly' ? 0.12 + spread * 0.76 : 0.08 + spread * 0.84
    return {
      phase: random() * Math.PI * 2,
      height,
      wobble: kind === 'firefly' ? 0.1 + random() * 0.16 : 0.03 + random() * 0.06,
      wobbleSpeed: kind === 'firefly' ? 0.35 + random() * 0.4 : 0.15 + random() * 0.25,
      drift: kind === 'ash' ? 0.018 + random() * 0.02 : kind === 'firefly' ? 0.006 + random() * 0.01 : 0.004 + random() * 0.012,
      width: kind === 'firefly' ? 0.017 + random() * 0.014 : kind === 'ash' ? 0.014 + random() * 0.012 : 0.012 + random() * 0.012,
      twinkleSpeed: kind === 'firefly' ? 0.9 + random() * 1.2 : kind === 'sparkle' ? 1.8 + random() * 2.5 : 0.4 + random() * 0.7,
      color: random(),
    }
  })
}

function describeEffect(name: string): EffectInfo {
  const lower = name.toLowerCase()
  const seed = hashString(lower) % 100000
  const colors = extractNamedColors(lower)
  const palette = buildPalette(lower, colors, seed)
  const base: Omit<EffectInfo, 'style'> = {
    palette,
    seed,
    speed: 0.8 + ((seed % 100) / 100) * 0.45,
    dots: [],
  }

  if (/firefly/.test(lower)) {
    return { ...base, style: 'firefly' }
  }
  if (/rainbow|prism|spectrum/.test(lower)) return { ...base, style: 'rainbow' }
  if (/thunder|lightning|storm/.test(lower)) return { ...base, style: 'thunder', speed: base.speed * 0.8 }
  if (/\bcoals?\b/.test(lower)) return { ...base, style: 'coals', speed: base.speed * 0.65 }
  if (/\bash\b/.test(lower)) return { ...base, style: 'ash', dots: makeDots(seed, 8, 'ash') }
  if (/lava|magma/.test(lower)) return { ...base, style: 'lava', speed: base.speed * 0.5 }
  if (/candle/.test(lower)) return { ...base, style: 'candle', speed: base.speed * 0.75 }
  if (/\bwick\b/.test(lower)) return { ...base, style: 'wick', speed: base.speed * 0.6 }
  if (/kindle/.test(lower)) return { ...base, style: 'kindle', speed: base.speed * 0.85 }
  if (/hearth|fireplace|bonfire/.test(lower)) return { ...base, style: 'hearth', speed: base.speed * 0.85 }
  if (/flick/.test(lower)) return { ...base, style: 'flick', speed: base.speed * 1.4 }
  if (/ember/.test(lower)) return { ...base, style: 'ember', speed: base.speed * 0.8 }
  if (/icefire|blue fire|blue flame/.test(lower)) {
    return { ...base, style: 'flame', palette: [[0.03, 0.12, 0.75], [0.08, 0.58, 1], [0.78, 0.95, 1]] }
  }
  if (/campfire|flame|fire|blaze|torch|inferno/.test(lower) || colors.length >= 2) {
    return { ...base, style: 'flame' }
  }
  if (/christmas|xmas|holly|festive|festival|holiday/.test(lower)) {
    return { ...base, style: 'festival', palette: colors.length ? palette : [[1, 0.05, 0.04], [0.1, 0.85, 0.22], [1, 1, 1]] }
  }
  if (/halloween|pumpkin|spooky/.test(lower)) {
    return { ...base, style: 'festival', palette: colors.length ? palette : [[1, 0.32, 0.01], [0.45, 0.08, 0.72], [1, 0.75, 0.2]] }
  }
  if (/valentine|heart|love/.test(lower)) {
    return { ...base, style: 'festival', palette: colors.length ? palette : [[1, 0.05, 0.28], [1, 0.4, 0.6], [1, 0.88, 0.92]] }
  }
  if (/easter|spring/.test(lower)) {
    return { ...base, style: 'festival', palette: colors.length ? palette : [[1, 0.62, 0.8], [0.65, 0.95, 0.65], [0.68, 0.8, 1]] }
  }
  if (/patriot|4th|july|usa/.test(lower)) {
    return { ...base, style: 'festival', palette: colors.length ? palette : [[1, 0.05, 0.05], [1, 1, 1], [0.08, 0.2, 0.95]] }
  }
  if (/snow|winter|frost|ice/.test(lower)) {
    return { ...base, style: 'sparkle', palette: colors.length ? palette : [[0.25, 0.55, 0.95], [0.65, 0.88, 1], [1, 1, 1]], dots: makeDots(seed, 11, 'ash') }
  }
  if (/ocean|sea|wave|water|river|ripple|tide|rain/.test(lower)) {
    return { ...base, style: 'flow', palette: colors.length ? palette : [[0.02, 0.22, 0.65], [0.05, 0.72, 0.95], [0.35, 0.95, 0.85]] }
  }
  if (/aurora|northern/.test(lower)) {
    return { ...base, style: 'flow', palette: colors.length ? palette : [[0.08, 0.9, 0.5], [0.08, 0.75, 0.95], [0.55, 0.25, 0.95]] }
  }
  if (/sunset|sunrise|dawn|dusk|autumn|fall/.test(lower)) {
    return { ...base, style: 'gradient', palette: colors.length ? palette : [[1, 0.28, 0.04], [1, 0.42, 0.4], [0.55, 0.18, 0.75]] }
  }
  if (/star|twinkle|sparkle|glitter|fairy/.test(lower)) {
    return { ...base, style: 'sparkle', dots: makeDots(seed, 12, 'sparkle') }
  }
  if (/galaxy|nebula|space|cosmic/.test(lower)) {
    return { ...base, style: 'flow', palette: colors.length ? palette : [[0.22, 0.08, 0.8], [0.55, 0.12, 0.9], [0.05, 0.6, 0.95]] }
  }
  if (/forest|nature|garden|leaves/.test(lower)) {
    return { ...base, style: 'flow', palette: colors.length ? palette : [[0.08, 0.65, 0.2], [0.55, 0.88, 0.15], [1, 0.85, 0.2]] }
  }
  if (/warmth|warm|relax|calm|cozy|soft|night|sleep|moon|comfort/.test(lower)) {
    return { ...base, style: 'breathe', speed: base.speed * 0.55 }
  }
  if (/pulse|breathe|breath/.test(lower)) return { ...base, style: 'breathe', speed: base.speed * 0.7 }
  return { ...base, style: 'flow' }
}

function flameRamp(heat: number, palette: RGB[]): RGB {
  const h = clamp(heat)
  const p0 = palette[0] ?? [0.42, 0.015, 0]
  const p1 = palette[1] ?? [1, 0.25, 0.03]
  const p2 = palette[2] ?? [1, 0.78, 0.3]
  let color: RGB
  if (h < 0.3) color = mixRgb(scaleRgb(p0, 0.18), p0, h / 0.3)
  else if (h < 0.68) color = mixRgb(p0, p1, (h - 0.3) / 0.38)
  else color = mixRgb(p1, p2, (h - 0.68) / 0.32)
  const whiteHot = smoothstep(0.86, 1.0, h) * 0.38
  return mixRgb(color, [1, 0.96, 0.82], whiteHot)
}

function flameZone(style: EffectStyle, t: number, time: number, info: EffectInfo): RGB {
  const sp = info.speed
  const seed = (info.seed % 97) + 1
  const pal = info.palette
  const upward = t * 18 - time * 3.4 * sp
  const n = fbm1(upward + seed * 0.13, seed)
  const n2 = fbm1(t * 30 - time * 5.2 * sp + seed * 0.31, seed + 11)
  const sway = 0.5 + 0.5 * Math.sin(t * 22 - time * 4.6 * sp + seed + Math.sin(t * 7 + time * 0.9) * 1.4)
  const baseGlow = (1 - smoothstep(0.02, 0.30, t)) * (0.55 + 0.25 * Math.sin(time * 2.4 * sp + seed + t * 14))

  if (style === 'coals') {
    const pulse = 0.55 + 0.45 * Math.sin(time * 0.9 * sp + seed + t * 12)
    const glow = (1 - smoothstep(0.16, 0.58, t)) * (0.35 + 0.45 * n) * pulse
    const hotSpot = Math.pow(Math.max(0, noise1(t * 20 - time * 1.6 * sp + seed, seed + 4) - 0.46), 2) * 3.2
    const heat = clamp(glow * 0.8 + hotSpot * (1 - smoothstep(0.28, 0.64, t)))
    return flameRamp(heat * 0.95, pal)
  }

  if (style === 'lava') {
    const flow = fbm1(t * 9 - time * 1.0 * sp + seed * 0.2, seed)
    const crust = smoothstep(0.32, 0.68, flow)
    const crack = Math.pow(Math.max(0, noise1(t * 22 - time * 1.8 * sp + seed, seed + 9) - 0.34), 2) * 2.2
    const envelope = smoothstep(0.02, 0.14, t) * (1 - smoothstep(0.84, 1.0, t))
    const heat = clamp((0.12 + crust * 0.42 + crack) * envelope + baseGlow * 0.18)
    return flameRamp(heat, pal)
  }

  if (style === 'candle') {
    const center = 0.29 + 0.04 * Math.sin(time * 1.6 + seed) + 0.014 * Math.sin(time * 4.1 + seed * 0.5)
    const width = 0.12 + 0.02 * Math.sin(time * 2.3 + seed)
    const tongue = Math.exp(-Math.pow((t - center) / width, 2))
    const core = Math.exp(-Math.pow((t - (center - 0.03)) / (width * 0.48), 2))
    const flicker = 0.72 + 0.28 * Math.sin(time * 5.2 * sp + seed) * Math.sin(time * 2.7 + t * 18)
    const heat = clamp((tongue * 0.72 + core * 0.4) * flicker * (0.82 + n * 0.25) + baseGlow * 0.12)
    return flameRamp(heat, pal)
  }

  if (style === 'wick') {
    const center = 0.13 + 0.015 * Math.sin(time * 1.3 + seed)
    const ember = Math.exp(-Math.pow((t - center) / 0.055, 2))
    const flicker = 0.55 + 0.45 * Math.pow(0.5 + 0.5 * Math.sin(time * 3.4 + seed + t * 5), 2)
    return flameRamp(clamp(ember * flicker * 0.95), pal)
  }

  if (style === 'flick') {
    const envelope = smoothstep(0.02, 0.14, t) * (1 - smoothstep(0.72, 1.0, t))
    const shimmer = 0.5 + 0.5 * Math.sin(t * 30 - time * 6.2 * sp + seed) * Math.sin(t * 14 + time * 2.1)
    const heat = clamp((0.22 + n * 0.34 + n2 * 0.16 + shimmer * 0.34) * envelope + baseGlow * 0.32)
    return flameRamp(heat, pal)
  }

  if (style === 'kindle') {
    const height = 0.48 + 0.12 * Math.sin(time * 0.8 * sp + seed)
    const envelope = smoothstep(0.02, 0.14, t) * (1 - smoothstep(height, height + 0.22, t))
    const heat = clamp((n * 0.75 + sway * 0.4) * envelope + baseGlow * 0.35)
    return flameRamp(heat, pal)
  }

  if (style === 'hearth') {
    const envelope = smoothstep(0.02, 0.12, t) * (1 - smoothstep(0.72, 1.0, t))
    const heat = clamp((0.36 + n * 0.4 + n2 * 0.16 + sway * 0.22) * envelope + baseGlow * 0.42)
    return flameRamp(heat, pal)
  }

  if (style === 'ember') {
    const envelope = smoothstep(0.02, 0.14, t) * (1 - smoothstep(0.58, 0.98, t))
    const heat = clamp((0.22 + n * 0.58 + sway * 0.2) * envelope + baseGlow * 0.34)
    return flameRamp(heat * 0.88, pal)
  }

  // Generic campfire / flame: irregular tongues rise up the full stick.
  const nA = fbm1(t * 15 - time * 2.9 * sp + seed * 0.13, seed)
  const nB = noise1(t * 33 - time * 4.8 * sp + seed * 0.31, seed + 11)
  const nC = noise1(t * 49 - time * 6.2 * sp + seed * 0.7, seed + 23)
  const envelope = smoothstep(0.012, 0.06, t) * (1 - smoothstep(0.86, 1.0, t))
  const heatRaw = clamp((nA * 0.56 + nB * 0.28 + nC * 0.16 + sway * 0.12 - 0.06) * envelope + baseGlow * 0.44)
  const topEmber = smoothstep(0.5, 1.0, t) * (0.07 + 0.09 * n)
  const heat = smoothstep(0.04, 0.86, heatRaw) + topEmber
  return flameRamp(heat, pal)
}

function dotContribution(dots: Dot[], kind: 'firefly' | 'sparkle' | 'ash', t: number, time: number) {
  const result: { color: number; amount: number }[] = []
  for (const dot of dots) {
    let center: number
    let twinkle: number
    let width = dot.width
    if (kind === 'firefly') {
      center = dot.height + Math.sin(time * dot.wobbleSpeed + dot.phase) * dot.wobble
      const glow = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(time * dot.twinkleSpeed + dot.phase))
      twinkle = glow * glow
      width = dot.width * (0.85 + 0.25 * Math.sin(time * 1.3 + dot.phase))
    } else if (kind === 'ash') {
      center = fract(dot.height + time * dot.drift + dot.phase * 0.02)
      center = 0.06 + center * 0.88
      twinkle = 0.4 + 0.4 * Math.sin(time * dot.twinkleSpeed + dot.phase)
    } else {
      center = dot.height + Math.sin(time * dot.wobbleSpeed + dot.phase) * dot.wobble
      center = clamp(center, 0.04, 0.96)
      twinkle = Math.pow(Math.max(0, Math.sin(time * dot.twinkleSpeed + dot.phase)), 4)
    }
    const d = (t - center) / width
    if (Math.abs(d) > 3) continue
    const gauss = Math.exp(-d * d)
    const amount = gauss * twinkle
    if (amount > 0.01) result.push({ color: dot.color, amount })
  }
  return result
}

function renderEffectZones(info: EffectInfo, time: number, write: (i: number, r: number, g: number, b: number) => void) {
  const { style, palette, seed, speed } = info
  const seedF = (seed % 97) + 1
  const [p0, p1, p2] = [palette[0] ?? [1, 1, 1], palette[1] ?? palette[0] ?? [1, 1, 1], palette[2] ?? [1, 1, 1]] as [RGB, RGB, RGB]

  for (let i = 0; i < ZONE_COUNT; i++) {
    const t = (i + 0.5) / ZONE_COUNT
    let color: RGB = [0, 0, 0]

    if (style === 'flame' || style === 'coals' || style === 'ember' || style === 'lava' || style === 'candle' || style === 'wick' || style === 'kindle' || style === 'hearth' || style === 'flick') {
      color = flameZone(style, t, time, info)
    } else if (style === 'firefly') {
      // Firefly is rendered from its AiDot script on the 8 x 6 side grid.
      color = [0, 0, 0]
    } else if (style === 'ash') {
      color = scaleRgb(flameZone('ember', t, time, info), 0.68)
      for (const hit of dotContribution(info.dots, 'ash', t, time)) {
        const dotColor: RGB = hit.color > 0.55 ? [0.86, 0.82, 0.76] : [1, 0.55, 0.24]
        color = mixRgb(color, dotColor, clamp(hit.amount * 0.9))
      }

    } else if (style === 'rainbow') {
      const hue = fract(t * 0.92 + time * 0.09 * speed + seed * 0.01)
      const light = 0.52 + 0.07 * Math.sin(t * 7 - time * 1.4 + seed)
      color = hslToRgb(hue, 0.95, light)
    } else if (style === 'gradient') {
      const shift = 0.035 * Math.sin(time * 0.55 + seed)
      const pos = clamp(t + shift)
      let c: RGB
      if (pos < 0.5) c = mixRgb(p0, p1, smoothstep(0.0, 1.0, pos * 2))
      else c = mixRgb(p1, p2, smoothstep(0.0, 1.0, (pos - 0.5) * 2))
      const bright = 0.78 + 0.16 * Math.sin(t * 8 - time * 1.2 * speed + seed)
      color = scaleRgb(c, bright)
    } else if (style === 'flow') {
      const phase = t * 1.35 - time * 0.26 * speed + seed * 0.02
      const mixA = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2)
      const mixB = 0.5 + 0.5 * Math.sin(phase * Math.PI * 3.3 - time * 0.45 + seed)
      let c = mixRgb(p0, p1, smoothstep(0.12, 0.88, mixA))
      c = mixRgb(c, p2, smoothstep(0.35, 0.95, mixB) * 0.65)
      const band = 0.62 + 0.36 * Math.sin(t * 7.5 - time * 1.7 * speed + seed + Math.sin(t * 3.1 + time * 0.5) * 1.3)
      color = scaleRgb(c, band)
    } else if (style === 'festival') {
      const band = 0.5 + 0.5 * Math.sin((t * 4.2 - time * 0.22 * speed + seed * 0.01) * Math.PI * 2)
      const wave = 0.5 + 0.5 * Math.sin((t * 9 + time * 0.35) * Math.PI * 2 + seed)
      let c = mixRgb(p0, p1, smoothstep(0.18, 0.82, band))
      c = mixRgb(c, p2, smoothstep(0.35, 0.95, wave) * 0.35)
      color = scaleRgb(c, 0.66 + 0.34 * band)
    } else if (style === 'sparkle') {
      const baseColor = mixRgb(p0, p1, t)
      const base = 0.1 + 0.07 * Math.sin(t * 5 - time * 0.9 + seed)
      color = scaleRgb(baseColor, base)
      for (const hit of dotContribution(info.dots, 'ash', t, time)) {
        const c = hit.color > 0.5 ? p2 : hit.color > 0.25 ? p1 : p0
        color = mixRgb(color, c, clamp(hit.amount * 1.1))
      }
    } else if (style === 'thunder') {
      const base = 0.08 + 0.06 * fbm1(t * 4 - time * 0.4 + seedF, seedF)
      color = mixRgb([0.02, 0.04, 0.16], [0.12, 0.2, 0.55], base * 4)
      color = scaleRgb(color, 0.55 + 0.25 * Math.sin(t * 9 - time * 0.9 + seed))
      const bolt = Math.pow(Math.max(0, Math.sin(time * 1.05 + seedF) * Math.sin(time * 2.7 + seedF * 0.3)), 14)
      if (bolt > 0.02) {
        const center = 0.25 + 0.55 * fract(time * 0.37 + seedF * 0.01)
        const strike = Math.exp(-Math.pow((t - center) / 0.18, 2))
        color = mixRgb(color, [0.82, 0.92, 1], clamp(bolt * strike * 1.3))
      }
    } else if (style === 'breathe') {
      const breath = 0.55 + 0.35 * Math.sin(time * 1.1 * speed + seed)
      const spot = 0.65 + 0.35 * Math.sin(t * 3.2 + time * 0.28 + seed)
      const c = mixRgb(p0, p1, smoothstep(0.2, 0.9, t))
      color = scaleRgb(c, (0.28 + 0.5 * breath) * (0.65 + 0.35 * spot))
    }

    write(i, color[0], color[1], color[2])
  }
}

function staticRgb(state: Props): RGB {
  if (state.mode === 'color') {
    const [r = 0, g = 0, b = 0, w = 0] = state.rgbw
    if (!r && !g && !b && !w) return [1, 1, 1]
    const white = clamp(w / 255)
    return [clamp(r / 255 + white), clamp(g / 255 + white), clamp(b / 255 + white)]
  }
  // Real frosted bulbs look softer than the raw colour-temperature curve.
  return mixRgb(kelvinToRgb(state.cct), [1, 0.985, 0.95], 0.38)
}

function makeGlowTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  const ctx = canvas.getContext('2d')!
  const grad = ctx.createRadialGradient(128, 128, 0, 128, 128, 128)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.24, 'rgba(255,255,255,0.52)')
  grad.addColorStop(0.55, 'rgba(255,255,255,0.14)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 256, 256)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function makeBackdropTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const ctx = canvas.getContext('2d')!
  const grad = ctx.createRadialGradient(256, 230, 20, 256, 256, 420)
  grad.addColorStop(0, '#1c2432')
  grad.addColorStop(0.45, '#101620')
  grad.addColorStop(0.8, '#080b11')
  grad.addColorStop(1, '#040609')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 512, 512)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function stateLabel(props: Props) {
  if (!props.online) return 'Offline'
  if (!props.on) return 'Off'
  if (props.mode === 'effect' && props.effect) return `Effect · ${props.effect}`
  if (props.mode === 'color') return `Colour · ${rgbwToHex(props.rgbw)}`
  return `White · ${props.cct} K`
}

export default function LightPreview3D(props: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const stateRef = useRef(props)
  stateRef.current = props
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' })
    } catch {
      setFailed(true)
      return
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.08
    const canvas = renderer.domElement
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    canvas.style.display = 'block'
    canvas.style.touchAction = 'pan-y'
    host.appendChild(canvas)

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x05080d)
    scene.fog = new THREE.Fog(0x05080d, 7, 14)

    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50)
    camera.position.set(0, 0.16, 5.0)
    camera.lookAt(0, 0.02, 0)

    // ── Studio backdrop, floor and lights ────────────────────────────────────
    const backdropTexture = makeBackdropTexture()
    const backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 11),
      new THREE.MeshBasicMaterial({ map: backdropTexture, toneMapped: false }),
    )
    backdrop.position.set(0, 0.3, -2.6)
    scene.add(backdrop)

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 10),
      new THREE.MeshStandardMaterial({ color: 0x0e131c, roughness: 0.52, metalness: 0.18 }),
    )
    floor.rotation.x = -Math.PI / 2
    floor.position.set(0, -1.15, 0.4)
    scene.add(floor)

    scene.add(new THREE.HemisphereLight(0xa9c1df, 0x070a10, 0.85))
    const keyLight = new THREE.DirectionalLight(0xd4e2f4, 1.25)
    keyLight.position.set(-2.4, 3.2, 4.2)
    scene.add(keyLight)
    const rimLight = new THREE.DirectionalLight(0x6a8cba, 0.7)
    rimLight.position.set(2.8, 1.4, -2)
    scene.add(rimLight)

    // ── Linkind Smart Light Stick (T19) body ─────────────────────────────────
    // Real size: 57 mm wide × 131 mm tall, with a frosted cylinder, 50 zones,
    // and an E26 screw base. Units here: 57 mm = 1.0.
    const bulbGroup = new THREE.Group()
    bulbGroup.position.y = -0.69
    scene.add(bulbGroup)

    const zoneBytes = new Uint8Array(ZONE_COUNT * 4)
    const zoneTexture = new THREE.DataTexture(zoneBytes, 1, ZONE_COUNT, THREE.RGBAFormat)
    zoneTexture.colorSpace = THREE.SRGBColorSpace
    zoneTexture.magFilter = THREE.LinearFilter
    zoneTexture.minFilter = THREE.LinearFilter
    zoneTexture.generateMipmaps = false
    zoneTexture.flipY = false
    zoneTexture.needsUpdate = true

    const gridBytes = new Uint8Array(GRID_TEX_COLS * GRID_TEX_ROWS * 4)
    const gridTexture = new THREE.DataTexture(gridBytes, GRID_TEX_COLS, GRID_TEX_ROWS, THREE.RGBAFormat)
    gridTexture.colorSpace = THREE.SRGBColorSpace
    gridTexture.magFilter = THREE.LinearFilter
    gridTexture.minFilter = THREE.LinearFilter
    gridTexture.generateMipmaps = false
    gridTexture.flipY = false
    gridTexture.wrapS = THREE.RepeatWrapping
    gridTexture.wrapT = THREE.ClampToEdgeWrapping
    gridTexture.needsUpdate = true

    const offDiffuserColor = new THREE.Color(0xd7dbe0)
    const onDiffuserColor = new THREE.Color(0x000000)
    // Lambert keeps the frosted plastic matte: no shiny spot when lit.
    const diffuserMaterial = new THREE.MeshLambertMaterial({
      color: offDiffuserColor.clone(),
      emissive: new THREE.Color(0xffffff),
      emissiveMap: zoneTexture,
      emissiveIntensity: 0,
      toneMapped: false,
    })
    function useEmissiveMap(texture: THREE.Texture) {
      if (diffuserMaterial.emissiveMap === texture) return
      diffuserMaterial.emissiveMap = texture
      // Three.js does not re-upload an emissiveMap uniform until the material updates.
      diffuserMaterial.needsUpdate = true
    }

    const diffuserProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.43, 0.0),
      new THREE.Vector2(0.482, 0.025),
      new THREE.Vector2(0.5, 0.095),
      new THREE.Vector2(0.5, SIDE_HEIGHT),
      new THREE.Vector2(0.49, 1.755),
      new THREE.Vector2(0.452, 1.815),
      new THREE.Vector2(0.375, 1.847),
      new THREE.Vector2(0.22, 1.86),
      new THREE.Vector2(0.0, 1.865),
    ]
    const diffuserGeometry = new THREE.LatheGeometry(diffuserProfile, 64)
    // Side zones 0..47 cover the straight frosted cylinder up to SIDE_HEIGHT.
    // The rounded top above it is covered by the two top zones.
    const diffuserPositions = diffuserGeometry.attributes.position
    const diffuserUvs = diffuserGeometry.attributes.uv
    for (let i = 0; i < diffuserPositions.count; i++) {
      diffuserUvs.setY(i, clamp(diffuserPositions.getY(i) / SIDE_HEIGHT))
    }
    diffuserUvs.needsUpdate = true
    const diffuser = new THREE.Mesh(diffuserGeometry, diffuserMaterial)
    bulbGroup.add(diffuser)

    // Top zones 48 and 49: two halves of the rounded top of the diffuser.
    const topBytes = new Uint8Array(TOP_TEX_WIDTH * 4)
    const topTexture = new THREE.DataTexture(topBytes, TOP_TEX_WIDTH, 1, THREE.RGBAFormat)
    topTexture.colorSpace = THREE.SRGBColorSpace
    topTexture.magFilter = THREE.LinearFilter
    topTexture.minFilter = THREE.LinearFilter
    topTexture.generateMipmaps = false
    topTexture.flipY = false
    topTexture.wrapS = THREE.RepeatWrapping
    topTexture.wrapT = THREE.ClampToEdgeWrapping
    topTexture.needsUpdate = true
    const topMaterial = new THREE.MeshLambertMaterial({
      color: offDiffuserColor.clone(),
      emissive: new THREE.Color(0xffffff),
      emissiveMap: topTexture,
      emissiveIntensity: 0,
      toneMapped: false,
    })
    const topProfile = [
      new THREE.Vector2(0.502, SIDE_HEIGHT + 0.001),
      new THREE.Vector2(0.492, 1.756),
      new THREE.Vector2(0.454, 1.816),
      new THREE.Vector2(0.377, 1.848),
      new THREE.Vector2(0.222, 1.861),
      new THREE.Vector2(0.0, 1.8662),
    ]
    const topGeometry = new THREE.LatheGeometry(topProfile, 64)
    const topCap = new THREE.Mesh(topGeometry, topMaterial)
    topCap.visible = false
    bulbGroup.add(topCap)

    // Thin white neck ring where the diffuser meets the E26 base.
    const neckMaterial = new THREE.MeshStandardMaterial({ color: 0xcfd4da, roughness: 0.5, metalness: 0.05 })
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.265, 0.25, 0.05, 40), neckMaterial)
    neck.position.y = -0.018
    bulbGroup.add(neck)

    // E26 screw base, with thread ridges and dark insulator.
    const screwMaterial = new THREE.MeshStandardMaterial({ color: 0xa9afb8, roughness: 0.38, metalness: 0.55 })
    const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.235, 0.215, 0.35, 40), screwMaterial)
    screw.position.y = -0.215
    bulbGroup.add(screw)
    for (let i = 0; i < 5; i++) {
      const y = -0.065 - i * 0.066
      const radius = 0.238 - i * 0.0038
      const ridge = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.015, 8, 44), screwMaterial)
      ridge.rotation.x = Math.PI / 2
      ridge.position.y = y
      bulbGroup.add(ridge)
    }
    const insulator = new THREE.Mesh(
      new THREE.CylinderGeometry(0.175, 0.15, 0.075, 28),
      new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.55, metalness: 0.1 }),
    )
    insulator.position.y = -0.425
    bulbGroup.add(insulator)
    const contact = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.04, 0.025, 18), screwMaterial)
    contact.position.y = -0.47
    bulbGroup.add(contact)

    // Soft glow for the colour pool and halo.
    const averageColor = new THREE.Color(0xffffff)
    const glowTexture = makeGlowTexture()
    const glowMaterial = new THREE.SpriteMaterial({
      map: glowTexture,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
    const glow = new THREE.Sprite(glowMaterial)
    glow.position.set(0, 0.08, -0.55)
    glow.scale.set(4.6, 4.0, 1)
    glow.renderOrder = 1
    scene.add(glow)

    const floorGlowMaterial = new THREE.MeshBasicMaterial({
      map: glowTexture,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
    const floorGlow = new THREE.Mesh(new THREE.PlaneGeometry(5.0, 3.0), floorGlowMaterial)
    floorGlow.rotation.x = -Math.PI / 2
    floorGlow.position.set(0, -1.144, 0.35)
    floorGlow.renderOrder = 2
    scene.add(floorGlow)

    // Soft glow around the single lit zone from the AiDot Firefly script.
    const fireflyGlowMaterial = new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })
    const fireflyGlow = new THREE.Sprite(fireflyGlowMaterial)
    fireflyGlow.scale.set(0.46, 0.46, 1)
    fireflyGlow.renderOrder = 6
    fireflyGlow.visible = false
    bulbGroup.add(fireflyGlow)

    // ── Animation ────────────────────────────────────────────────────────────
    const currentStatic: RGB = [1, 1, 1]
    let smoothLevel = 0
    let onFade = 0
    let fireflyAmount = 0
    let effectStartTime = 0
    let fireflyFrameCurrent: ReturnType<typeof fireflyFrame> | null = null
    let effectScriptKind: ScriptEffectKind | null = null
    let coalsSim: CoalsSim | null = null
    let campfireSim: CampfireSim | null = null
    let lavaSim: LavaSim | null = null
    let lightningSim: LightningSim | null = null
    let gentleSim: GentleSim | null = null
    let meteorSim: MeteorSim | null = null
    let meteorShowerSim: MeteorShowerSim | null = null
    let stackerSim: StackerSim | null = null
    let brillianceSim: BrillianceSim | null = null
    let emberGlowSim: EmberGlowSim | null = null
    let pumpkinSim: HalloweenPumpkinSim | null = null
    let christmasDanceSim: ChristmasDanceSim | null = null
    let valentineVelvetSim: ValentineVelvetSim | null = null
    let valentineBerrySim: ValentineBerrySim | null = null
    let pairFlameSim: PairFlameSim | null = null
    let scriptMs = 0
    let scriptAccumulator = 0
    let scriptColors: RGB[] | null = null
    let theta = 0
    let targetTheta = 0
    let dragging = false
    let lastPointerX = 0
    let lastTime = 0
    let raf = 0
    let effectInfo = describeEffect('')
    let effectName = ''
    let uploadedZones = false

    function resize() {
      const width = Math.max(1, host!.clientWidth)
      const height = Math.max(1, host!.clientHeight)
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(host)

    function onPointerDown(event: PointerEvent) {
      dragging = true
      lastPointerX = event.clientX
      try { canvas.setPointerCapture(event.pointerId) } catch { /* pointer capture is optional */ }
    }
    function onPointerMove(event: PointerEvent) {
      if (!dragging) return
      const dx = event.clientX - lastPointerX
      lastPointerX = event.clientX
      targetTheta = clamp(targetTheta + dx * 0.008, -0.62, 0.62)
    }
    function onPointerUp(event: PointerEvent) {
      dragging = false
      try { canvas.releasePointerCapture(event.pointerId) } catch { /* pointer capture is optional */ }
    }
    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerUp)

    function animate() {
      raf = requestAnimationFrame(animate)
      const time = performance.now() / 1000
      const dt = Math.min(0.05, Math.max(0.001, time - (lastTime || time)))
      lastTime = time

      const state = stateRef.current
      const isOn = state.on
      const brightness = Math.max(0.01, Math.min(1, state.brightness / 100))
      const targetLevel = isOn ? Math.pow(brightness, 0.85) : 0
      smoothLevel += (targetLevel - smoothLevel) * (1 - Math.exp(-dt * 8))
      onFade += ((isOn ? 1 : 0) - onFade) * (1 - Math.exp(-dt * 10))
      if (smoothLevel < 0.0025 && !isOn) smoothLevel = 0
      if (onFade < 0.002 && !isOn) onFade = 0

      const effectActive = isOn && state.mode === 'effect' && !!state.effect
      if (effectActive && state.effect !== effectName) {
        effectName = state.effect
        effectInfo = describeEffect(effectName)
        effectStartTime = time
        effectScriptKind = scriptEffectKindFor(effectName)
        coalsSim = effectScriptKind === 'coals'
          ? new CoalsSim()
          : effectScriptKind === 'twinkle'
            ? new CoalsSim(128, 127, 200, TWINKLE_PALETTE)
            : effectScriptKind === 'spark'
              ? new CoalsSim(128, 127, 200, SPARK_PALETTE)
              : null
        campfireSim = effectScriptKind === 'campfire'
          ? new CampfireSim()
          : effectScriptKind === 'icefire'
            ? new CampfireSim(14, 1, 4, ICEFIRE_PALETTE)
            : null
        lavaSim = effectScriptKind === 'lava' ? new LavaSim() : null
        lightningSim = effectScriptKind === 'lightning' ? new LightningSim() : null
        gentleSim = effectScriptKind === 'gentle' ? new GentleSim() : null
        meteorSim = effectScriptKind === 'meteor' ? new MeteorSim() : null
        meteorShowerSim = effectScriptKind === 'meteor-shower' ? new MeteorShowerSim() : null
        stackerSim = effectScriptKind === 'stacker' ? new StackerSim() : null
        brillianceSim = effectScriptKind === 'brilliance' ? new BrillianceSim() : null
        emberGlowSim = effectScriptKind === 'ember-glow' ? new EmberGlowSim() : null
        pumpkinSim = effectScriptKind === 'halloween-pumpkin' ? new HalloweenPumpkinSim() : null
        christmasDanceSim = effectScriptKind === 'christmas-dance' ? new ChristmasDanceSim() : null
        valentineVelvetSim = effectScriptKind === 'valentine-velvet' ? new ValentineVelvetSim() : null
        valentineBerrySim = effectScriptKind === 'valentine-berry' ? new ValentineBerrySim() : null
        const pairColors = effectScriptKind ? PAIR_FLAME_PALETTES[effectScriptKind] : undefined
        pairFlameSim = pairColors ? new PairFlameSim(pairColors[0], pairColors[1]) : null
        scriptMs = 0
        scriptAccumulator = 0
        scriptColors = null
      }

      const fireflyActive = effectActive && effectScriptKind === 'firefly'
      let sumR = 0
      let sumG = 0
      let sumB = 0

      if (effectActive && effectScriptKind) {
        const elapsedMs = Math.max(0, (time - effectStartTime) * 1000)
        let colors: RGB[] | null = null

        if (effectScriptKind === 'firefly') {
          const frameMs = Math.floor(elapsedMs / FIREFLY_FRAME_MS) * FIREFLY_FRAME_MS
          const frame = fireflyFrame(frameMs)
          fireflyFrameCurrent = frame
          colors = Array.from({ length: ZONE_COUNT }, () => [0, 0, 0] as RGB)
          colors[frame.x * GRID_ROWS + frame.y] = frame.color
        } else if (effectScriptKind === 'heart' || effectScriptKind === 'smile') {
          fireflyFrameCurrent = null
          colors = pixelArtFrame(effectScriptKind, elapsedMs)
        } else if (effectScriptKind === 'rainbow-spin') {
          fireflyFrameCurrent = null
          colors = rainbowSpinFrame(elapsedMs)
        } else if (effectScriptKind === 'autumn') {
          fireflyFrameCurrent = null
          colors = autumnFrame(elapsedMs)
        } else if (effectScriptKind === 'halo') {
          fireflyFrameCurrent = null
          colors = haloFrame(elapsedMs)
        } else if (effectScriptKind === 'aurora') {
          fireflyFrameCurrent = null
          colors = auroraFrame(elapsedMs)
        } else if (effectScriptKind === 'sunset') {
          fireflyFrameCurrent = null
          colors = sunsetFrame(elapsedMs)
        } else if (effectScriptKind === 'warm') {
          fireflyFrameCurrent = null
          colors = warmFrame(elapsedMs)
        } else if (effectScriptKind === 'golden') {
          fireflyFrameCurrent = null
          colors = goldenFrame(elapsedMs)
        } else if (effectScriptKind === 'seawave') {
          fireflyFrameCurrent = null
          colors = seawaveFrame(elapsedMs)
        } else if (effectScriptKind === 'oxygen') {
          fireflyFrameCurrent = null
          colors = oxygenFrame(elapsedMs)
        } else if (effectScriptKind === 'fading') {
          fireflyFrameCurrent = null
          colors = fadingFrame(elapsedMs)
        } else if (effectScriptKind === 'breath') {
          fireflyFrameCurrent = null
          colors = breathFrame(elapsedMs)
        } else if (effectScriptKind === 'ivory') {
          fireflyFrameCurrent = null
          colors = ivoryFrame(elapsedMs)
        } else if (effectScriptKind === 'slant') {
          fireflyFrameCurrent = null
          colors = slantFrame(elapsedMs)
        } else if (effectScriptKind === 'glowfall') {
          fireflyFrameCurrent = null
          colors = glowfallFrame(elapsedMs)
        } else if (effectScriptKind === 'static') {
          fireflyFrameCurrent = null
          colors = staticFrame()
        } else if (effectScriptKind === 'hover') {
          fireflyFrameCurrent = null
          colors = hoverFrame(elapsedMs)
        } else if (effectScriptKind === 'afterglow') {
          fireflyFrameCurrent = null
          colors = afterglowFrame(elapsedMs)
        } else if (effectScriptKind === 'swirl') {
          fireflyFrameCurrent = null
          colors = swirlFrame(elapsedMs)
        } else if (effectScriptKind === 'party') {
          fireflyFrameCurrent = null
          colors = partyFrame(elapsedMs)
        } else if (effectScriptKind === 'drop') {
          fireflyFrameCurrent = null
          colors = dropFrame(elapsedMs)
        } else if (effectScriptKind === 'serenity') {
          fireflyFrameCurrent = null
          colors = serenityFrame(elapsedMs)
        } else if (effectScriptKind === 'smooth') {
          fireflyFrameCurrent = null
          colors = smoothFrame(elapsedMs)
        } else if (effectScriptKind === 'radiance') {
          fireflyFrameCurrent = null
          colors = radianceFrame(elapsedMs)
        } else if (effectScriptKind === 'flare') {
          fireflyFrameCurrent = null
          colors = flareFrame(elapsedMs)
        } else if (effectScriptKind === 'x-shape') {
          fireflyFrameCurrent = null
          colors = xShapeFrame(elapsedMs)
        } else if (effectScriptKind === 'cross') {
          fireflyFrameCurrent = null
          colors = crossFrame(elapsedMs)
        } else if (effectScriptKind === 'heartbeat') {
          fireflyFrameCurrent = null
          colors = heartbeatFrame(elapsedMs)
        } else if (effectScriptKind === 'spaceship') {
          fireflyFrameCurrent = null
          colors = spaceshipFrame(elapsedMs)
        } else if (effectScriptKind === 'jump') {
          fireflyFrameCurrent = null
          colors = jumpFrame(elapsedMs)
        } else if (effectScriptKind === 'ripple') {
          fireflyFrameCurrent = null
          colors = rippleFrame(elapsedMs)
        } else if (effectScriptKind === 'vibe') {
          fireflyFrameCurrent = null
          colors = vibeFrame(elapsedMs)
        } else if (effectScriptKind === 'honey') {
          fireflyFrameCurrent = null
          colors = honeyFrame(elapsedMs)
        } else if (effectScriptKind === 'shimmer') {
          fireflyFrameCurrent = null
          colors = shimmerFrame(elapsedMs)
        } else if (effectScriptKind === 'halloween-coral') {
          fireflyFrameCurrent = null
          colors = halloweenCoralFrame(elapsedMs)
        } else if (effectScriptKind === 'halloween-venom') {
          fireflyFrameCurrent = null
          colors = halloweenVenomFrame(elapsedMs)
        } else if (effectScriptKind === 'halloween-eye') {
          fireflyFrameCurrent = null
          colors = halloweenEyeFrame()
        } else if (effectScriptKind === 'halloween-demon') {
          fireflyFrameCurrent = null
          colors = halloweenDemonFrame(elapsedMs)
        } else if (effectScriptKind === 'halloween-eyes') {
          fireflyFrameCurrent = null
          colors = halloweenEyesFrame(elapsedMs)
        } else if (effectScriptKind === 'halloween-drift') {
          fireflyFrameCurrent = null
          colors = halloweenDriftFrame(elapsedMs)
        } else if (effectScriptKind === 'halloween-spiral') {
          fireflyFrameCurrent = null
          colors = halloweenSpiralFrame(elapsedMs)
        } else if (effectScriptKind === 'halloween-circle') {
          fireflyFrameCurrent = null
          colors = halloweenCircleFrame(elapsedMs)
        } else if (effectScriptKind === 'halloween-stagger' || effectScriptKind === 'christmas-sweep') {
          fireflyFrameCurrent = null
          colors = sweepFrame(elapsedMs)
        } else if (effectScriptKind === 'halloween-magic') {
          fireflyFrameCurrent = null
          colors = halloweenMagicFrame(elapsedMs)
        } else if (effectScriptKind === 'christmas-glowmerry') {
          fireflyFrameCurrent = null
          colors = christmasGlowmerryFrame(elapsedMs)
        } else if (effectScriptKind === 'christmas-blink') {
          fireflyFrameCurrent = null
          colors = christmasBlinkFrame(elapsedMs)
        } else if (effectScriptKind === 'christmas-cane') {
          fireflyFrameCurrent = null
          colors = christmasCaneFrame(elapsedMs)
        } else if (effectScriptKind === 'christmas-honey') {
          fireflyFrameCurrent = null
          colors = christmasHoneyFrame(elapsedMs)
        } else if (effectScriptKind === 'christmas-surge') {
          fireflyFrameCurrent = null
          colors = christmasSurgeFrame(elapsedMs)
        } else if (effectScriptKind === 'christmas-jump') {
          fireflyFrameCurrent = null
          colors = christmasJumpFrame(elapsedMs)
        } else if (effectScriptKind === 'valentine-sweet') {
          fireflyFrameCurrent = null
          colors = valentineSweetFrame(elapsedMs)
        } else if (effectScriptKind === 'valentine-blush') {
          fireflyFrameCurrent = null
          colors = valentineBlushFrame(elapsedMs)
        } else if (effectScriptKind === 'winter') {
          fireflyFrameCurrent = null
          colors = winterFrame(elapsedMs)
        } else if (effectScriptKind === 'spring') {
          fireflyFrameCurrent = null
          colors = springFrame(elapsedMs)
        } else if (effectScriptKind === 'thanksgiving') {
          fireflyFrameCurrent = null
          colors = thanksgivingFrame(elapsedMs)
        } else if (effectScriptKind === 'thanksgiving-spread') {
          fireflyFrameCurrent = null
          colors = thanksgivingSpreadFrame(elapsedMs)
        } else if (effectScriptKind === 'grinch') {
          fireflyFrameCurrent = null
          colors = grinchFrame(elapsedMs)
        } else if (effectScriptKind === 'super-bowl') {
          fireflyFrameCurrent = null
          colors = superBowlFrame(elapsedMs)
        } else if (effectScriptKind === 'independence-leap') {
          fireflyFrameCurrent = null
          colors = independenceLeapFrame(elapsedMs)
        } else if (effectScriptKind === 'easter-jump') {
          fireflyFrameCurrent = null
          colors = jumpFlashFrame(elapsedMs, 73, EASTER_JUMP_PALETTE)
        } else if (effectScriptKind === 'summer') {
          fireflyFrameCurrent = null
          colors = jumpFlashFrame(elapsedMs, 44, SUMMER_PALETTE)
        } else if (effectScriptKind === 'bloom') {
          fireflyFrameCurrent = null
          colors = jumpFlashFrame(elapsedMs, 60, BLOOM_PALETTE)
        } else if (effectScriptKind === 'new-year-cheer') {
          fireflyFrameCurrent = null
          colors = jumpFlashFrame(elapsedMs, 128, RED_PRESET_PALETTE)
        } else if (effectScriptKind === 'st-patricks-day') {
          fireflyFrameCurrent = null
          colors = jumpFlashFrame(elapsedMs, 128, ST_PATRICKS_PALETTE)
        } else if (effectScriptKind === 'candy') {
          fireflyFrameCurrent = null
          colors = candyFrame(elapsedMs)
        } else if (effectScriptKind === 'twilight') {
          fireflyFrameCurrent = null
          colors = twilightFrame()
        } else if (effectScriptKind === 'sky') {
          fireflyFrameCurrent = null
          colors = skyFrame(elapsedMs)
        } else if (effectScriptKind === 'surround') {
          fireflyFrameCurrent = null
          colors = surroundFrame(elapsedMs)
        } else if (effectScriptKind === 'cotton') {
          fireflyFrameCurrent = null
          colors = offsetFlowFrame(elapsedMs, COTTON_PALETTE)
        } else if (effectScriptKind === 'aurae') {
          fireflyFrameCurrent = null
          colors = offsetFlowFrame(elapsedMs, AURAE_PALETTE)
        } else if (effectScriptKind === 'oblique') {
          fireflyFrameCurrent = null
          colors = flowShiftFrame(elapsedMs, OBLIQUE_PALETTE)
        } else if (effectScriptKind === 'current') {
          fireflyFrameCurrent = null
          colors = flowShiftFrame(elapsedMs, CURRENT_PALETTE)
        } else if (effectScriptKind === 'spin') {
          fireflyFrameCurrent = null
          colors = flowShiftFrame(elapsedMs, SPIN_PALETTE)
        } else if (effectScriptKind === 'glimmer') {
          fireflyFrameCurrent = null
          colors = flowShiftFrame(elapsedMs, GLIMMER_PALETTE)
        } else if (effectScriptKind === 'drift') {
          fireflyFrameCurrent = null
          colors = driftFrame(elapsedMs, DRIFT_PALETTE)
        } else if (effectScriptKind === 'wip') {
          fireflyFrameCurrent = null
          colors = wipFrame(elapsedMs)
        } else if (effectScriptKind === 'lumina') {
          fireflyFrameCurrent = null
          colors = luminaFrame(elapsedMs)
        } else if (effectScriptKind === 'surge') {
          fireflyFrameCurrent = null
          colors = surgeFrame(elapsedMs)
        } else if (effectScriptKind === 'spiral') {
          fireflyFrameCurrent = null
          colors = diagonalStripeFrame(elapsedMs, SPIRAL_PALETTE)
        } else if (effectScriptKind === 'cherry') {
          fireflyFrameCurrent = null
          colors = cherryFrame(elapsedMs)
        } else if (effectScriptKind === 'glowtide') {
          fireflyFrameCurrent = null
          colors = diagonalStripeFrame(elapsedMs, GLOWTIDE_PALETTE)
        } else if (effectScriptKind === 'flick') {
          fireflyFrameCurrent = null
          colors = flickFrame(elapsedMs)
        } else if (effectScriptKind === 'kindle') {
          fireflyFrameCurrent = null
          colors = kindleFrame(elapsedMs)
        } else if (effectScriptKind === 'wick') {
          fireflyFrameCurrent = null
          colors = driftFrame(elapsedMs, WICK_PALETTE)
        } else if (effectScriptKind === 'color-preset') {
          fireflyFrameCurrent = null
          colors = colorPresetFrame(effectName)
        } else {
          fireflyFrameCurrent = null
          if (pairFlameSim) {
            if (!scriptColors) {
              scriptMs = 0
              scriptColors = pairFlameSim.tick(0)
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              let steps = 0
              while (scriptAccumulator >= PAIR_FRAME_MS && steps < 4) {
                scriptAccumulator -= PAIR_FRAME_MS
                scriptMs += PAIR_FRAME_MS
                scriptColors = pairFlameSim.tick(scriptMs)
                steps++
              }
              if (steps === 4) scriptAccumulator = 0
            }
          } else if (effectScriptKind === 'halloween-pumpkin' && pumpkinSim) {
            if (!scriptColors) {
              scriptColors = pumpkinSim.tick()
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              while (scriptAccumulator >= HALLOWEEN_PUMPKIN_FRAME_MS) {
                scriptAccumulator -= HALLOWEEN_PUMPKIN_FRAME_MS
                scriptColors = pumpkinSim.tick()
              }
            }
          } else if (effectScriptKind === 'christmas-dance' && christmasDanceSim) {
            if (!scriptColors) {
              scriptColors = christmasDanceSim.tick()
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              while (scriptAccumulator >= CHRISTMAS_DANCE_FRAME_MS) {
                scriptAccumulator -= CHRISTMAS_DANCE_FRAME_MS
                scriptColors = christmasDanceSim.tick()
              }
            }
          } else if (effectScriptKind === 'valentine-velvet' && valentineVelvetSim) {
            if (!scriptColors) {
              scriptColors = valentineVelvetSim.tick()
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              while (scriptAccumulator >= VALENTINE_VELVET_FRAME_MS) {
                scriptAccumulator -= VALENTINE_VELVET_FRAME_MS
                scriptColors = valentineVelvetSim.tick()
              }
            }
          } else if (effectScriptKind === 'valentine-berry' && valentineBerrySim) {
            if (!scriptColors) {
              scriptColors = valentineBerrySim.tick()
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              while (scriptAccumulator >= VALENTINE_BERRY_FRAME_MS) {
                scriptAccumulator -= VALENTINE_BERRY_FRAME_MS
                scriptColors = valentineBerrySim.tick()
              }
            }
          } else if (effectScriptKind === 'stacker' && stackerSim) {
            if (!scriptColors) {
              scriptMs = 0
              scriptColors = stackerSim.tick(0)
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              let steps = 0
              while (scriptAccumulator >= STACKER_FRAME_MS && steps < 4) {
                scriptAccumulator -= STACKER_FRAME_MS
                scriptMs += STACKER_FRAME_MS
                scriptColors = stackerSim.tick(scriptMs)
                steps++
              }
              if (steps === 4) scriptAccumulator = 0
            }
          } else if (effectScriptKind === 'brilliance' && brillianceSim) {
            if (!scriptColors) {
              scriptColors = brillianceSim.tick()
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              while (scriptAccumulator >= BRILLIANCE_FRAME_MS) {
                scriptAccumulator -= BRILLIANCE_FRAME_MS
                scriptColors = brillianceSim.tick()
              }
            }
          } else if (effectScriptKind === 'ember-glow' && emberGlowSim) {
            if (!scriptColors) {
              scriptColors = emberGlowSim.tick()
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              while (scriptAccumulator >= EMBER_GLOW_FRAME_MS) {
                scriptAccumulator -= EMBER_GLOW_FRAME_MS
                scriptColors = emberGlowSim.tick()
              }
            }
          } else if ((effectScriptKind === 'coals' || effectScriptKind === 'twinkle' || effectScriptKind === 'spark') && coalsSim) {
            if (!scriptColors) {
              scriptColors = coalsSim.tick()
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              while (scriptAccumulator >= COALS_FRAME_MS) {
                scriptAccumulator -= COALS_FRAME_MS
                scriptColors = coalsSim.tick()
              }
            }
          } else if ((effectScriptKind === 'campfire' || effectScriptKind === 'icefire') && campfireSim) {
            if (!scriptColors) {
              scriptMs = 0
              scriptColors = campfireSim.tick(0)
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              let steps = 0
              while (scriptAccumulator >= CAMPFIRE_FRAME_MS && steps < 4) {
                scriptAccumulator -= CAMPFIRE_FRAME_MS
                scriptMs += CAMPFIRE_FRAME_MS
                scriptColors = campfireSim.tick(scriptMs)
                steps++
              }
              if (steps === 4) scriptAccumulator = 0
            }
          } else if (effectScriptKind === 'lava' && lavaSim) {
            if (!scriptColors) {
              scriptMs = 0
              scriptColors = lavaSim.tick(0)
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              let steps = 0
              while (scriptAccumulator >= LAVA_FRAME_MS && steps < 4) {
                scriptAccumulator -= LAVA_FRAME_MS
                scriptMs += LAVA_FRAME_MS
                scriptColors = lavaSim.tick(scriptMs)
                steps++
              }
              if (steps === 4) scriptAccumulator = 0
            }
          } else if (effectScriptKind === 'lightning' && lightningSim) {
            if (!scriptColors) {
              scriptMs = 0
              scriptColors = lightningSim.tick(0)
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              let steps = 0
              while (scriptAccumulator >= LIGHTNING_FRAME_MS && steps < 4) {
                scriptAccumulator -= LIGHTNING_FRAME_MS
                scriptMs += LIGHTNING_FRAME_MS
                scriptColors = lightningSim.tick(scriptMs)
                steps++
              }
              if (steps === 4) scriptAccumulator = 0
            }
          } else if (effectScriptKind === 'gentle' && gentleSim) {
            if (!scriptColors) {
              scriptMs = 0
              scriptColors = gentleSim.tick(0)
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              let steps = 0
              while (scriptAccumulator >= GENTLE_FRAME_MS && steps < 4) {
                scriptAccumulator -= GENTLE_FRAME_MS
                scriptMs += GENTLE_FRAME_MS
                scriptColors = gentleSim.tick(scriptMs)
                steps++
              }
              if (steps === 4) scriptAccumulator = 0
            }
          } else if (effectScriptKind === 'meteor' && meteorSim) {
            if (!scriptColors) {
              scriptMs = 0
              scriptColors = meteorSim.tick()
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              let steps = 0
              while (scriptAccumulator >= METEOR_FRAME_MS && steps < 4) {
                scriptAccumulator -= METEOR_FRAME_MS
                scriptMs += METEOR_FRAME_MS
                scriptColors = meteorSim.tick()
                steps++
              }
              if (steps === 4) scriptAccumulator = 0
            }
          } else if (effectScriptKind === 'meteor-shower' && meteorShowerSim) {
            if (!scriptColors) {
              scriptMs = 0
              scriptColors = meteorShowerSim.tick(0)
              scriptAccumulator = 0
            } else {
              scriptAccumulator += dt * 1000
              let steps = 0
              while (scriptAccumulator >= METEOR_SHOWER_FRAME_MS && steps < 4) {
                scriptAccumulator -= METEOR_SHOWER_FRAME_MS
                scriptMs += METEOR_SHOWER_FRAME_MS
                scriptColors = meteorShowerSim.tick(scriptMs)
                steps++
              }
              if (steps === 4) scriptAccumulator = 0
            }
          }
          colors = scriptColors
        }

        if (colors) {
          gridBytes.fill(0)
          for (let index = 0; index < ZONE_COUNT; index++) {
            const color = colors[index] ?? [0, 0, 0] as RGB
            sumR += color[0]
            sumG += color[1]
            sumB += color[2]
            if (index < SIDE_ZONE_COUNT) {
              const x = Math.floor(index / GRID_ROWS)
              const y = index % GRID_ROWS
              // DataTexture row 0 is the bottom of the cylinder; script y=0 is the top.
              const row = GRID_ROWS - 1 - y
              const cr = Math.round(clamp(color[0]) * 255)
              const cg = Math.round(clamp(color[1]) * 255)
              const cb = Math.round(clamp(color[2]) * 255)
              for (let sy = 0; sy < GRID_TEX_SCALE; sy++) {
                const lineOffset = ((row * GRID_TEX_SCALE + sy) * GRID_TEX_COLS + x * GRID_TEX_SCALE) * 4
                for (let sx = 0; sx < GRID_TEX_SCALE; sx++) {
                  const offset = lineOffset + sx * 4
                  gridBytes[offset] = cr
                  gridBytes[offset + 1] = cg
                  gridBytes[offset + 2] = cb
                  gridBytes[offset + 3] = 255
                }
              }
            }
          }
          gridTexture.needsUpdate = true
          const topColors = [colors[48] ?? [0, 0, 0] as RGB, colors[49] ?? [0, 0, 0] as RGB]
          const half = TOP_TEX_WIDTH / 2
          for (let pixel = 0; pixel < 2; pixel++) {
            const color = topColors[pixel]
            const tr = Math.round(clamp(color[0]) * 255)
            const tg = Math.round(clamp(color[1]) * 255)
            const tb = Math.round(clamp(color[2]) * 255)
            for (let i = 0; i < half; i++) {
              const offset = (pixel * half + i) * 4
              topBytes[offset] = tr
              topBytes[offset + 1] = tg
              topBytes[offset + 2] = tb
              topBytes[offset + 3] = 255
            }
          }
          topTexture.needsUpdate = true
          topCap.visible = true
          useEmissiveMap(gridTexture)
          uploadedZones = true
        }
      } else if (effectActive) {
        fireflyFrameCurrent = null
        topCap.visible = false
        renderEffectZones(effectInfo, time, (index, r, g, b) => {
          const offset = index * 4
          zoneBytes[offset] = Math.round(clamp(r) * 255)
          zoneBytes[offset + 1] = Math.round(clamp(g) * 255)
          zoneBytes[offset + 2] = Math.round(clamp(b) * 255)
          zoneBytes[offset + 3] = 255
          sumR += r
          sumG += g
          sumB += b
        })
        useEmissiveMap(zoneTexture)
        zoneTexture.needsUpdate = true
        uploadedZones = true
      } else if (isOn) {
        topCap.visible = false
        useEmissiveMap(zoneTexture)
        const target = staticRgb(state)
        const ease = 1 - Math.exp(-dt * 8)
        currentStatic[0] += (target[0] - currentStatic[0]) * ease
        currentStatic[1] += (target[1] - currentStatic[1]) * ease
        currentStatic[2] += (target[2] - currentStatic[2]) * ease
        const r = currentStatic[0]
        const g = currentStatic[1]
        const b = currentStatic[2]
        for (let i = 0; i < ZONE_COUNT; i++) {
          const offset = i * 4
          zoneBytes[offset] = Math.round(r * 255)
          zoneBytes[offset + 1] = Math.round(g * 255)
          zoneBytes[offset + 2] = Math.round(b * 255)
          zoneBytes[offset + 3] = 255
        }
        zoneTexture.needsUpdate = true
        uploadedZones = true
        sumR = r * ZONE_COUNT
        sumG = g * ZONE_COUNT
        sumB = b * ZONE_COUNT
      } else {
        effectName = ''
        fireflyFrameCurrent = null
        effectScriptKind = null
        coalsSim = null
        campfireSim = null
        lavaSim = null
        lightningSim = null
        gentleSim = null
        meteorSim = null
        meteorShowerSim = null
        stackerSim = null
        brillianceSim = null
        emberGlowSim = null
        pumpkinSim = null
        christmasDanceSim = null
        valentineVelvetSim = null
        valentineBerrySim = null
        pairFlameSim = null
        scriptColors = null
        topCap.visible = false
      }

      const avgR = clamp(sumR / ZONE_COUNT)
      const avgG = clamp(sumG / ZONE_COUNT)
      const avgB = clamp(sumB / ZONE_COUNT)
      const maxAvg = Math.max(avgR, avgG, avgB)
      averageColor.setRGB(avgR, avgG, avgB, THREE.SRGBColorSpace)

      // Firefly glow: sits on the exact zone lit by the AiDot script.
      fireflyAmount += ((fireflyActive ? 1 : 0) - fireflyAmount) * (1 - Math.exp(-dt * 8))
      if (fireflyActive && fireflyAmount > 0.015 && fireflyFrameCurrent) {
        const frame = fireflyFrameCurrent
        const phi = (Math.PI * 2 * (frame.x + 0.5)) / GRID_COLS
        const zoneY = SIDE_HEIGHT * (1 - (frame.y + 0.5) / GRID_ROWS)
        fireflyGlow.position.set(Math.sin(phi) * 0.502, zoneY, Math.cos(phi) * 0.502)
        const front = 0.5 + 0.5 * Math.cos(phi - theta)
        const fade = fireflyAmount * (0.2 + 0.8 * smoothLevel)
        fireflyGlowMaterial.color.setRGB(frame.color[0], frame.color[1], frame.color[2], THREE.SRGBColorSpace)
        fireflyGlowMaterial.opacity = clamp(fade * (0.14 + 0.48 * front))
        const size = 0.44 + 0.14 * (1 - front)
        fireflyGlow.scale.set(size, size, 1)
        fireflyGlow.visible = true
      } else {
        fireflyGlow.visible = false
      }

      // Diffuser: frosted white when off, glowing zones when on.
      diffuserMaterial.emissiveIntensity = smoothLevel
      diffuserMaterial.color.copy(offDiffuserColor).lerp(onDiffuserColor, onFade)
      topMaterial.emissiveIntensity = smoothLevel
      topMaterial.color.copy(offDiffuserColor).lerp(onDiffuserColor, onFade)

      // Soft light from the stick onto the backdrop and floor.
      glowMaterial.color.copy(averageColor)
      glowMaterial.opacity = smoothLevel * (fireflyActive ? Math.min(0.3, maxAvg * 6) : Math.min(0.58, 0.10 + maxAvg * 0.48))
      floorGlowMaterial.color.copy(averageColor)
      floorGlowMaterial.opacity = smoothLevel * (fireflyActive ? Math.min(0.4, maxAvg * 8) : Math.min(0.7, 0.10 + maxAvg * 0.62))

      if (!uploadedZones && !isOn) {
        for (let i = 0; i < zoneBytes.length; i++) zoneBytes[i] = 0
        zoneTexture.needsUpdate = true
      }

      // Slow camera drift plus drag-to-turn.
      if (!dragging) targetTheta = Math.sin(time * 0.22) * 0.10
      theta += (targetTheta - theta) * (1 - Math.exp(-dt * 4))
      camera.position.set(Math.sin(theta) * 5.0, 0.16 + Math.sin(time * 0.35) * 0.03, Math.cos(theta) * 5.0)
      camera.lookAt(0, 0.02, 0)

      renderer.render(scene, camera)
    }
    animate()

    function disposeMaterial(material: THREE.Material) {
      const extra = material as THREE.Material & {
        map?: THREE.Texture | null
        emissiveMap?: THREE.Texture | null
      }
      extra.map?.dispose()
      extra.emissiveMap?.dispose()
      material.dispose()
    }

    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerUp)
      scene.traverse(object => {
        const renderable = object as unknown as {
          geometry?: THREE.BufferGeometry
          material?: THREE.Material | THREE.Material[]
        }
        renderable.geometry?.dispose()
        if (Array.isArray(renderable.material)) renderable.material.forEach(disposeMaterial)
        else if (renderable.material) disposeMaterial(renderable.material)
      })
      backdropTexture.dispose()
      glowTexture.dispose()
      zoneTexture.dispose()
      gridTexture.dispose()
      topTexture.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      if (canvas.parentElement === host) host.removeChild(canvas)
    }
  }, [])

  if (failed) {
    return (
      <div className="relative flex h-64 w-full items-center justify-center border-b border-border bg-[#05080d] px-4 text-center text-xs text-muted-foreground sm:h-80">
        3D preview is not supported in this browser.
      </div>
    )
  }

  return (
    <div className="relative h-64 w-full overflow-hidden border-b border-border bg-[#05080d] select-none sm:h-80">
      <div ref={hostRef} className="absolute inset-0 cursor-grab active:cursor-grabbing" />
      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5 rounded-full border border-white/10 bg-black/40 px-2.5 py-1 text-[10px] font-medium uppercase tracking-widest text-white/65 backdrop-blur-sm">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        Light Stick · 3D preview
      </div>
      <div className="pointer-events-none absolute right-3 top-3 rounded-full border border-white/10 bg-black/45 px-2.5 py-1 text-[11px] font-medium text-white/85 backdrop-blur-sm">
        {stateLabel(props)}
      </div>
      <div className="pointer-events-none absolute bottom-2.5 left-3 text-[10px] text-white/35">
        Linkind T19 · 50 zones
      </div>
      <div className="pointer-events-none absolute bottom-2.5 right-3 text-[10px] text-white/35">
        Drag to turn
      </div>
    </div>
  )
}
