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

type EffectKind = 'flame' | 'rainbow' | 'flow' | 'sparkle' | 'pulse'

function clampByte(value: number) {
  return Math.max(0, Math.min(255, Math.round(Number.isFinite(value) ? value : 0)))
}

function rgbwToHex(rgbw: number[]) {
  const [r = 0, g = 0, b = 0] = rgbw
  return '#' + [r, g, b].map(c => clampByte(c).toString(16).padStart(2, '0')).join('')
}

function kelvinToHex(kelvin: number) {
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
  return '#' + [r, g, b].map(c => clampByte(c).toString(16).padStart(2, '0')).join('')
}

function hashString(text: string) {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0
  return Math.abs(hash)
}

function effectKind(name: string): EffectKind {
  if (!name) return 'pulse'
  if (/rainbow|prism|spectrum/i.test(name)) return 'rainbow'
  if (/firefly/i.test(name)) return 'sparkle'
  if (/twinkle|star|sparkle|glitter|fairy/i.test(name)) return 'sparkle'
  if (/flame|fire|campfire|candle|bonfire|lava|ember|coal|hearth|wick|flick|kindle|blaze|torch|inferno/i.test(name)) return 'flame'
  if (/aurora|wave|ripple|current|flow|drift|glow|tide|fall|seawave|surge|stream|sweep|sunset|sunrise|dawn|autumn|serenity|twilight/i.test(name)) return 'flow'
  return 'pulse'
}

function effectBaseHue(name: string) {
  if (/firefly/i.test(name)) return 0.15
  if (/sunset|sunrise|dawn|autumn|gold|amber|warm|hearth|orange/i.test(name)) return 0.07
  if (/aurora|seawave|ocean|cyan|ice|winter|sky|moon|cool/i.test(name)) return 0.52
  if (/christmas|grinch|holly|spring|green/i.test(name)) return 0.33
  if (/valentine|heart|pink|berry|blush/i.test(name)) return 0.92
  if (/halloween|pumpkin|venom|demon|magic/i.test(name)) return 0.79
  if (/purple|violet|lavender/i.test(name)) return 0.75
  if (/blue/i.test(name)) return 0.6
  if (/red/i.test(name)) return 0.99
  if (/yellow/i.test(name)) return 0.14
  return (hashString(name) * 0.61803398875) % 1
}

function makeGlowTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  const ctx = canvas.getContext('2d')!
  const grad = ctx.createRadialGradient(128, 128, 0, 128, 128, 128)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.22, 'rgba(255,255,255,0.56)')
  grad.addColorStop(0.5, 'rgba(255,255,255,0.16)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 256, 256)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function makeWallTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#1f2b3b'
  ctx.fillRect(0, 0, 512, 512)
  // Horizontal house siding with a thin shadow under each board.
  for (let y = 0; y < 512; y += 58) {
    ctx.fillStyle = 'rgba(0,0,0,0.30)'
    ctx.fillRect(0, y, 512, 3)
    ctx.fillStyle = 'rgba(255,255,255,0.035)'
    ctx.fillRect(0, y + 3, 512, 2)
  }
  // Subtle wood grain.
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = `rgba(255,255,255,${Math.random() * 0.022})`
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 1, 4 + Math.random() * 14)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(2, 2)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

const FLAME_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const FLAME_FRAG = `
uniform float uTime;
uniform float uIntensity;
uniform float uSeed;
varying vec2 vUv;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.55;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(3.1, 1.7);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = vUv;
  float y = uv.y;
  float n = fbm(vec2(uv.x * 3.1 + uSeed, y * 2.1 - uTime * 1.85));
  float n2 = fbm(vec2(uv.x * 2.2 - uSeed, y * 1.5 - uTime * 2.65));
  float center = 0.5 + (n2 - 0.5) * 0.30 * y;
  float width = mix(0.36, 0.07, y) + (n - 0.5) * 0.18 * (1.0 - y * 0.5);
  float d = abs(uv.x - center);
  float shape = 1.0 - smoothstep(width * 0.15, width, d);
  float vertical = smoothstep(0.0, 0.08, y) * (1.0 - smoothstep(0.68, 1.0, y));
  float cut = smoothstep(0.22, 0.68, n + (1.0 - y) * 0.38);
  float alpha = shape * vertical * cut * uIntensity;

  vec3 edge = vec3(0.72, 0.07, 0.01);
  vec3 mid = vec3(1.0, 0.32, 0.02);
  vec3 core = vec3(1.0, 0.82, 0.35);
  vec3 col = mix(edge, mid, smoothstep(0.0, 0.55, shape));
  col = mix(col, core, smoothstep(0.55, 1.0, shape) * (1.0 - y * 0.9));
  col = mix(vec3(0.08, 0.18, 1.0), col, smoothstep(0.0, 0.10, y));
  gl_FragColor = vec4(col, clamp(alpha * 1.15, 0.0, 0.96));
}
`

const glassBase = new THREE.Color(0xa9c4df)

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
    renderer.toneMappingExposure = 1.2
    const canvas = renderer.domElement
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    canvas.style.display = 'block'
    canvas.style.touchAction = 'pan-y'
    host.appendChild(canvas)

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x05080e)
    scene.fog = new THREE.Fog(0x05080e, 6.5, 13)

    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50)
    camera.position.set(0, 0.18, 4.15)
    camera.lookAt(0, -0.02, 0)

    // ── Room / wall ──────────────────────────────────────────────────────────
    const hemi = new THREE.HemisphereLight(0xa8c0de, 0x080b10, 0.85)
    scene.add(hemi)
    const fill = new THREE.DirectionalLight(0xc2d4ec, 1.2)
    fill.position.set(-2.5, 3.2, 4)
    scene.add(fill)
    const rim = new THREE.DirectionalLight(0x6d8cb8, 0.7)
    rim.position.set(3, 1.5, -2)
    scene.add(rim)

    const wallTexture = makeWallTexture()
    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(12, 8),
      new THREE.MeshStandardMaterial({ map: wallTexture, roughness: 0.94, metalness: 0.02 }),
    )
    wall.position.set(0, 0.2, -0.9)
    scene.add(wall)

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(12, 8),
      new THREE.MeshStandardMaterial({ color: 0x0d1118, roughness: 0.82, metalness: 0.05 }),
    )
    floor.rotation.x = -Math.PI / 2
    floor.position.set(0, -1.45, 0.5)
    scene.add(floor)

    // ── Lantern fixture ──────────────────────────────────────────────────────
    const metal = new THREE.MeshStandardMaterial({ color: 0x37424f, roughness: 0.38, metalness: 0.64 })
    const metalDark = new THREE.MeshStandardMaterial({ color: 0x242c37, roughness: 0.45, metalness: 0.6 })
    const fixture = new THREE.Group()
    scene.add(fixture)

    // Wall backplate.
    const backplate = new THREE.Mesh(new THREE.BoxGeometry(0.94, 1.66, 0.12), metal)
    backplate.position.set(0, 0.02, -0.82)
    fixture.add(backplate)
    const plateTop = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.08, 16), metalDark)
    plateTop.rotation.x = Math.PI / 2
    plateTop.position.set(0, 0.86, -0.81)
    fixture.add(plateTop)
    const plateBottom = plateTop.clone()
    plateBottom.position.set(0, -0.82, -0.81)
    fixture.add(plateBottom)

    // Wall arm.
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.11, 0.66), metal)
    arm.position.set(0, 0.80, -0.49)
    fixture.add(arm)
    const armBrace = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.08, 0.08), metalDark)
    armBrace.position.set(0, 0.68, -0.76)
    fixture.add(armBrace)

    // Roof and base.
    const roof = new THREE.Mesh(new THREE.ConeGeometry(0.67, 0.38, 4), metal)
    roof.rotation.y = Math.PI / 4
    roof.position.set(0, 0.77, 0)
    fixture.add(roof)
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.11, 0.9), metal)
    base.position.set(0, -0.69, 0)
    fixture.add(base)
    const finial = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.18, 8), metalDark)
    finial.rotation.x = Math.PI
    finial.position.set(0, -0.83, 0)
    fixture.add(finial)

    // Corner posts and glass panes.
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.055, 1.22, 0.055), metalDark)
        post.position.set(sx * 0.40, -0.06, sz * 0.40)
        fixture.add(post)
      }
    }
    const glass = new THREE.MeshStandardMaterial({
      color: 0xb7d2ea,
      transparent: true,
      opacity: 0.10,
      roughness: 0.08,
      metalness: 0.15,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
    const paneGeometry = new THREE.PlaneGeometry(0.75, 1.16)
    const frontPane = new THREE.Mesh(paneGeometry, glass)
    frontPane.position.set(0, -0.06, 0.405)
    fixture.add(frontPane)
    const backPane = new THREE.Mesh(paneGeometry, glass)
    backPane.position.set(0, -0.06, -0.405)
    backPane.rotation.y = Math.PI
    fixture.add(backPane)
    const leftPane = new THREE.Mesh(paneGeometry, glass)
    leftPane.position.set(-0.405, -0.06, 0)
    leftPane.rotation.y = Math.PI / 2
    fixture.add(leftPane)
    const rightPane = new THREE.Mesh(paneGeometry, glass)
    rightPane.position.set(0.405, -0.06, 0)
    rightPane.rotation.y = -Math.PI / 2
    fixture.add(rightPane)

    // Socket and bulb.
    const socket = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.125, 0.20, 16), metalDark)
    socket.position.set(0, 0.36, 0.01)
    fixture.add(socket)
    const bulbMaterial = new THREE.MeshStandardMaterial({
      color: 0x27303b,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.22,
      metalness: 0.05,
    })
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.18, 32, 24), bulbMaterial)
    bulb.position.set(0, 0.02, 0.0)
    fixture.add(bulb)

    // Point light inside the lantern.
    const bulbLight = new THREE.PointLight(0xffffff, 0, 9, 2)
    bulbLight.position.set(0, 0.05, 0.12)
    scene.add(bulbLight)

    // Glow around the lantern and on the wall.
    const glowTexture = makeGlowTexture()
    const glowMaterial = new THREE.SpriteMaterial({
      map: glowTexture,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    })
    const glow = new THREE.Sprite(glowMaterial)
    glow.position.set(0, 0.02, 0.14)
    glow.scale.set(3, 3, 1)
    glow.renderOrder = 4
    scene.add(glow)

    const wallGlowMaterial = new THREE.SpriteMaterial({
      map: glowTexture,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
    })
    const wallGlow = new THREE.Sprite(wallGlowMaterial)
    wallGlow.position.set(0, 0.05, -0.72)
    wallGlow.scale.set(4.6, 4.6, 1)
    wallGlow.renderOrder = 2
    scene.add(wallGlow)

    // Flame shader for flame-like presets.
    const flameMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0 },
        uSeed: { value: 0 },
      },
      vertexShader: FLAME_VERT,
      fragmentShader: FLAME_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
    })
    const flamePlane = new THREE.Mesh(new THREE.PlaneGeometry(0.64, 1.02), flameMaterial)
    flamePlane.position.set(0, -0.03, 0.22)
    flamePlane.visible = false
    flamePlane.renderOrder = 8
    scene.add(flamePlane)

    // Sparkle/flow particles for non-flame effects.
    const POINT_COUNT = 74
    const pointPositions = new Float32Array(POINT_COUNT * 3)
    const pointColors = new Float32Array(POINT_COUNT * 3)
    const pointSeeds = Array.from({ length: POINT_COUNT }, () => ({
      phase: Math.random() * Math.PI * 2,
      speed: 0.35 + Math.random() * 0.85,
      radius: 0.22 + Math.random() * 0.78,
      height: Math.random(),
      size: Math.random(),
    }))
    const pointsGeometry = new THREE.BufferGeometry()
    pointsGeometry.setAttribute('position', new THREE.BufferAttribute(pointPositions, 3))
    pointsGeometry.setAttribute('color', new THREE.BufferAttribute(pointColors, 3))
    const pointsMaterial = new THREE.PointsMaterial({
      map: glowTexture,
      size: 0.16,
      transparent: true,
      opacity: 0,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    })
    const particles = new THREE.Points(pointsGeometry, pointsMaterial)
    particles.visible = false
    particles.renderOrder = 5
    scene.add(particles)

    // ── Animation ────────────────────────────────────────────────────────────
    const targetColor = new THREE.Color(0xffffff)
    const currentColor = new THREE.Color(0xffffff)
    const scratchColor = new THREE.Color()
    const whiteColor = new THREE.Color(0xffffff)
    let smoothLevel = 0
    let flameAmount = 0
    let particleAmount = 0
    let theta = 0
    let targetTheta = 0
    let dragging = false
    let lastPointerX = 0
    let lastTime = 0
    let raf = 0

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
      targetTheta = Math.max(-0.62, Math.min(0.62, targetTheta + dx * 0.008))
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
      const brightness = Math.max(0.02, Math.min(1, state.brightness / 100))
      const effectOn = isOn && state.mode === 'effect' && !!state.effect
      const kind = effectOn ? effectKind(state.effect) : null
      const seed = effectOn ? hashString(state.effect) : 0
      const baseHue = effectOn ? effectBaseHue(state.effect) : 0

      let level = isOn ? Math.pow(brightness, 0.85) : 0
      let pulse = 1
      let flameFlicker = 1

      if (!isOn) {
        targetColor.setHex(0x8b95a5)
      } else if (effectOn && kind === 'flame') {
        flameFlicker = 0.82 + 0.18 * Math.sin(time * 11.3 + seed) * Math.sin(time * 7.7 + seed * 0.3) + 0.06 * Math.sin(time * 23.1)
        targetColor.setHSL(0.065 + 0.012 * Math.sin(time * 5.1 + seed), 0.96, 0.55)
        level *= 0.88 + 0.12 * flameFlicker
      } else if (effectOn && kind === 'rainbow') {
        targetColor.setHSL((time * 0.09 + baseHue) % 1, 0.86, 0.58)
      } else if (effectOn && kind === 'flow') {
        const hue = (baseHue + 0.06 * Math.sin(time * 0.55) + 0.025 * Math.sin(time * 0.23 + 1.7) + 1) % 1
        targetColor.setHSL(hue, 0.8, 0.57)
        pulse = 0.9 + 0.1 * Math.sin(time * 1.15)
      } else if (effectOn && kind === 'sparkle') {
        const hue = (baseHue + 0.035 * Math.sin(time * 0.7)) % 1
        targetColor.setHSL(hue, 0.82, 0.62)
        pulse = 0.86 + 0.14 * Math.sin(time * 3.2)
      } else if (effectOn) {
        const hue = (baseHue + 0.045 * Math.sin(time * 0.6)) % 1
        targetColor.setHSL(hue, 0.82, 0.56)
        pulse = 0.72 + 0.28 * Math.sin(time * 2.4)
      } else if (state.mode === 'color') {
        const [r = 0, g = 0, b = 0, w = 0] = state.rgbw
        if (!r && !g && !b && !w) {
          targetColor.copy(whiteColor)
        } else {
          const white = clampByte(w) / 255
          const red = Math.min(1, clampByte(r) / 255 + white)
          const green = Math.min(1, clampByte(g) / 255 + white)
          const blue = Math.min(1, clampByte(b) / 255 + white)
          targetColor.setRGB(red, green, blue, THREE.SRGBColorSpace)
        }
      } else {
        targetColor.setStyle(kelvinToHex(state.cct))
      }

      const ease = 1 - Math.exp(-dt * 9)
      smoothLevel += (level - smoothLevel) * ease
      currentColor.lerp(targetColor, 1 - Math.exp(-dt * 8))

      // Bulb. Flame effects keep the bulb dimmer so the flame shape shows.
      const isFlame = effectOn && kind === 'flame'
      bulbMaterial.emissive.copy(currentColor)
      bulbMaterial.emissiveIntensity = isOn ? 0.04 + smoothLevel * (isFlame ? 0.42 : 1.05) : 0
      bulbMaterial.color.copy(currentColor).lerp(whiteColor, isFlame ? 0.05 : 0.22)
      if (!isOn) bulbMaterial.color.setHex(0x27303b)

      // Glass picks up a little of the light.
      glass.opacity = 0.075 + smoothLevel * 0.055
      glass.color.copy(glassBase).lerp(currentColor, smoothLevel * 0.35)

      // Glow and point light.
      const glowPulse = effectOn ? (kind === 'flame' ? flameFlicker : pulse) : 1
      glowMaterial.color.copy(currentColor)
      glowMaterial.opacity = Math.min(0.62, smoothLevel * 0.48 * glowPulse)
      const glowScale = 1.45 + smoothLevel * 1.35
      glow.scale.set(glowScale, glowScale, 1)

      wallGlowMaterial.color.copy(currentColor)
      wallGlowMaterial.opacity = Math.min(0.42, smoothLevel * 0.22 * glowPulse)
      const wallScale = 3.7 + smoothLevel * 1.6
      wallGlow.scale.set(wallScale, wallScale, 1)

      bulbLight.color.copy(currentColor)
      bulbLight.intensity = smoothLevel * 15 * glowPulse

      // Flame plane.
      const flameTarget = isOn && effectOn && kind === 'flame' ? 1 : 0
      flameAmount += (flameTarget - flameAmount) * (1 - Math.exp(-dt * 12))
      flameMaterial.uniforms.uTime.value = time
      flameMaterial.uniforms.uIntensity.value = smoothLevel * flameAmount
      flameMaterial.uniforms.uSeed.value = (seed % 97) / 10
      flamePlane.visible = flameAmount > 0.01
      if (flamePlane.visible) flamePlane.quaternion.copy(camera.quaternion)

      // Particles for non-flame effects.
      const particleTarget = isOn && effectOn && kind !== 'flame' ? 1 : 0
      particleAmount += (particleTarget - particleAmount) * (1 - Math.exp(-dt * 10))
      particles.visible = particleAmount > 0.01
      if (particles.visible) {
        pointsMaterial.opacity = particleAmount * 0.92
        const pointSeed = (seed % 1000) / 1000
        for (let i = 0; i < POINT_COUNT; i++) {
          const p = pointSeeds[i]
          let x: number
          let y: number
          let z: number
          let hue: number
          let value = 0.7

          if (kind === 'rainbow') {
            const angle = p.phase + time * 0.45 * p.speed
            const radius = 0.14 + p.radius * 0.19
            x = Math.cos(angle) * radius
            z = Math.sin(angle) * radius
            y = -0.52 + ((p.height + time * 0.055 * p.speed) % 1) * 1.0
            hue = (time * 0.11 + p.height * 0.8 + pointSeed) % 1
            value = 0.72 + 0.28 * Math.sin(time * 3.1 + p.phase)
          } else if (kind === 'flow') {
            x = Math.sin(p.phase + time * 0.65 * p.speed + p.height * 4) * (0.09 + p.radius * 0.20)
            z = Math.cos(p.phase * 1.3 + time * 0.5 * p.speed) * (0.08 + p.radius * 0.18)
            y = -0.52 + p.height * 1.0
            hue = (baseHue + p.height * 0.16 + Math.sin(time * 0.6 + p.phase) * 0.08 + 1) % 1
            value = 0.55 + 0.4 * Math.sin(time * 2.0 + p.phase + p.height * 5)
          } else if (kind === 'sparkle') {
            x = Math.cos(p.phase + time * 0.16 * p.speed) * p.radius * 0.24
            z = Math.sin(p.phase + time * 0.16 * p.speed) * p.radius * 0.21
            y = -0.5 + ((p.height + time * 0.035 * p.speed) % 1) * 0.98
            hue = (baseHue + (p.size > 0.5 ? 0.06 : -0.03) + 1) % 1
            value = Math.pow(Math.max(0, Math.sin(time * (1.5 + p.speed * 2.2) + p.phase)), 2)
          } else {
            const angle = p.phase + time * 0.42 * p.speed
            const radius = 0.11 + p.radius * 0.18 * (0.7 + 0.3 * Math.sin(time * 1.3 + p.phase))
            x = Math.cos(angle) * radius
            z = Math.sin(angle) * radius
            y = -0.42 + (p.height - 0.5) * 0.68 + Math.sin(time * 1.1 + p.phase) * 0.07
            hue = (baseHue + 0.05 * Math.sin(time * 0.6 + p.height * 2) + 1) % 1
            value = 0.42 + 0.42 * Math.sin(time * 2.2 + p.phase)
          }

          x = Math.max(-0.34, Math.min(0.34, x))
          z = Math.max(-0.34, Math.min(0.34, z))
          y = Math.max(-0.54, Math.min(0.48, y))
          pointPositions[i * 3] = x
          pointPositions[i * 3 + 1] = y
          pointPositions[i * 3 + 2] = z

          scratchColor.setHSL(hue, 0.9, 0.62 + 0.18 * Math.sin(time * 2 + p.phase))
          const brightnessFactor = Math.max(0.12, value) * (0.35 + 0.65 * smoothLevel)
          pointColors[i * 3] = scratchColor.r * brightnessFactor
          pointColors[i * 3 + 1] = scratchColor.g * brightnessFactor
          pointColors[i * 3 + 2] = scratchColor.b * brightnessFactor
        }
        pointsGeometry.attributes.position.needsUpdate = true
        pointsGeometry.attributes.color.needsUpdate = true
      }

      // Gentle camera drift, plus drag-to-turn.
      if (!dragging) targetTheta = Math.sin(time * 0.22) * 0.11
      theta += (targetTheta - theta) * (1 - Math.exp(-dt * 4))
      camera.position.set(Math.sin(theta) * 4.15, 0.18 + Math.sin(time * 0.35) * 0.03, Math.cos(theta) * 4.15)
      camera.lookAt(0, -0.02, 0)
      if (flamePlane.visible) flamePlane.quaternion.copy(camera.quaternion)

      renderer.render(scene, camera)
    }
    animate()

    function disposeMaterial(material: THREE.Material) {
      const extra = material as THREE.Material & {
        map?: THREE.Texture | null
        uniforms?: Record<string, { value: unknown }>
      }
      extra.map?.dispose()
      if (extra.uniforms) {
        Object.values(extra.uniforms).forEach(uniform => {
          const value = uniform.value as { isTexture?: boolean; dispose?: () => void } | undefined
          if (value?.isTexture) value.dispose?.()
        })
      }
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
      wallTexture.dispose()
      glowTexture.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      if (canvas.parentElement === host) host.removeChild(canvas)
    }
  }, [])

  if (failed) {
    return (
      <div className="relative flex h-52 w-full items-center justify-center border-b border-border bg-[#05080e] px-4 text-center text-xs text-muted-foreground sm:h-60">
        3D preview is not supported in this browser.
      </div>
    )
  }

  return (
    <div className="relative h-52 w-full overflow-hidden border-b border-border bg-[#05080e] select-none sm:h-60">
      <div ref={hostRef} className="absolute inset-0 cursor-grab active:cursor-grabbing" />
      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5 rounded-full border border-white/10 bg-black/40 px-2.5 py-1 text-[10px] font-medium uppercase tracking-widest text-white/65 backdrop-blur-sm">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        3D preview
      </div>
      <div className="pointer-events-none absolute right-3 top-3 rounded-full border border-white/10 bg-black/45 px-2.5 py-1 text-[11px] font-medium text-white/85 backdrop-blur-sm">
        {stateLabel(props)}
      </div>
      <div className="pointer-events-none absolute bottom-2.5 right-3 text-[10px] text-white/35">
        Drag to turn
      </div>
    </div>
  )
}
