/* eslint-disable react/prop-types -- small presentational component, props documented below */
import { useRef } from 'react'

/**
 * Marks a piece on a photo: an ellipse over the image that the merchant drags
 * into place. Plain SVG with pointer events (React props on SVG elements are
 * dispatched normally; no Polaris s-* events are involved).
 *
 * Ellipse = { cx, cy, rx, ry, rot } in the photo's own pixels (width × height,
 * the stored photo's size), rot in degrees clockwise -- what
 * engravePreview.server.js lays the engraving onto.
 *
 * Handles: the centre dot moves it, the right / top dots set rx / ry, the
 * corner dot sets both, the dot above the top turns it.
 */

const MIN_RADIUS = 4
const DEG = 180 / Math.PI

const round1 = (v) => Math.round(v * 10) / 10
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/** Where the mark starts when the photo has none yet: centred, a third of the short side across. */
export function defaultEllipse(width, height) {
  const r = Math.round(Math.min(width, height) / 6)
  return { cx: Math.round(width / 2), cy: Math.round(height / 2), rx: r, ry: r, rot: 0 }
}

/**
 * The ellipse after dragging `handle` from `from` to `to` (photo pixels),
 * starting from `start`. Pure, so the maths is testable without a DOM.
 */
export function dragEllipse(start, handle, from, to, { width, height }) {
  const next = { ...start, rot: start.rot ?? 0 }
  if (handle === 'move') {
    next.cx = round1(clamp(start.cx + (to.x - from.x), 0, width))
    next.cy = round1(clamp(start.cy + (to.y - from.y), 0, height))
    return next
  }
  const dx = to.x - start.cx
  const dy = to.y - start.cy
  if (handle === 'rotate') {
    let rot = Math.atan2(dy, dx) * DEG + 90
    if (rot > 180) rot -= 360
    if (rot <= -180) rot += 360
    next.rot = round1(rot)
    return next
  }
  // Pointer in the ellipse's own (unturned) frame.
  const t = next.rot / DEG
  const lx = dx * Math.cos(t) + dy * Math.sin(t)
  const ly = -dx * Math.sin(t) + dy * Math.cos(t)
  if (handle === 'rx' || handle === 'corner') next.rx = round1(Math.max(MIN_RADIUS, Math.abs(lx)))
  if (handle === 'ry' || handle === 'corner') next.ry = round1(Math.max(MIN_RADIUS, Math.abs(ly)))
  return next
}

// Client (screen) pixels -> photo pixels. The SVG keeps the photo's aspect, so
// one scale serves both axes; with no layout (tests) it is 1:1.
function toPhoto(svg, event, width) {
  const rect = svg?.getBoundingClientRect?.()
  const k = rect && rect.width > 0 ? width / rect.width : 1
  return { x: (event.clientX - (rect?.left ?? 0)) * k, y: (event.clientY - (rect?.top ?? 0)) * k }
}

export default function EllipseMarker({ imageUrl, width, height, value, onInput, label = 'Mark the piece on the photo' }) {
  const svgRef = useRef(null)
  const dragRef = useRef(null)
  const e = value && Number.isFinite(value.cx) ? { rot: 0, ...value } : defaultEllipse(width, height)
  const handleR = Math.max(6, Math.min(width, height) / 60)
  const stroke = Math.max(2, Math.min(width, height) / 300)

  const begin = (handle) => (event) => {
    event.preventDefault()
    event.stopPropagation()
    dragRef.current = { handle, from: toPhoto(svgRef.current, event, width), start: e, pointerId: event.pointerId }
    svgRef.current?.setPointerCapture?.(event.pointerId)
  }
  const move = (event) => {
    const drag = dragRef.current
    if (!drag) return
    event.preventDefault()
    const to = toPhoto(svgRef.current, event, width)
    onInput?.(dragEllipse(drag.start, drag.handle, drag.from, to, { width, height }))
  }
  const end = (event) => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    svgRef.current?.releasePointerCapture?.(event.pointerId ?? drag.pointerId)
  }

  // Handle positions: the ellipse's own frame, turned by rot about the centre.
  const t = e.rot / DEG
  const at = (lx, ly) => ({ x: e.cx + lx * Math.cos(t) - ly * Math.sin(t), y: e.cy + lx * Math.sin(t) + ly * Math.cos(t) })
  const handles = [
    { name: 'move', p: { x: e.cx, y: e.cy }, cursor: 'move', fill: '#ffffff' },
    { name: 'rx', p: at(e.rx, 0), cursor: 'ew-resize', fill: '#ffd24d' },
    { name: 'ry', p: at(0, -e.ry), cursor: 'ns-resize', fill: '#ffd24d' },
    { name: 'corner', p: at(e.rx, e.ry), cursor: 'nwse-resize', fill: '#ffd24d' },
    { name: 'rotate', p: at(0, -e.ry - handleR * 4), cursor: 'grab', fill: '#7fd3ff' },
  ]
  const top = at(0, -e.ry)
  const knob = handles[4].p

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
      style={{ width: '100%', height: 'auto', display: 'block', touchAction: 'none', userSelect: 'none' }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <image href={imageUrl} x="0" y="0" width={width} height={height} preserveAspectRatio="none" />
      <ellipse
        cx={e.cx}
        cy={e.cy}
        rx={e.rx}
        ry={e.ry}
        transform={`rotate(${e.rot} ${e.cx} ${e.cy})`}
        fill="rgba(255, 210, 77, 0.15)"
        stroke="#ffd24d"
        strokeWidth={stroke}
        pointerEvents="none"
      />
      <line x1={top.x} y1={top.y} x2={knob.x} y2={knob.y} stroke="#7fd3ff" strokeWidth={stroke} pointerEvents="none" />
      {handles.map((h) => (
        <circle
          key={h.name}
          data-handle={h.name}
          cx={h.p.x}
          cy={h.p.y}
          r={handleR}
          fill={h.fill}
          stroke="#1a1a1a"
          strokeWidth={stroke / 2}
          style={{ cursor: h.cursor }}
          onPointerDown={begin(h.name)}
        />
      ))}
    </svg>
  )
}
