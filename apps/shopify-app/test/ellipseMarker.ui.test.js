// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import EllipseMarker, { dragEllipse, defaultEllipse } from '../app/components/EllipseMarker.jsx'

global.React = React

afterEach(cleanup)

const VALUE = { cx: 200, cy: 150, rx: 50, ry: 40, rot: 0 }

function setup(value = VALUE) {
  const onInput = vi.fn()
  const view = render(React.createElement(EllipseMarker, { imageUrl: 'https://x/photo.jpg', width: 400, height: 300, value, onInput }))
  const handle = (name) => view.container.querySelector(`[data-handle="${name}"]`)
  return { onInput, handle, svg: view.container.querySelector('svg') }
}

describe('EllipseMarker', () => {
  it('drawing: photo underneath, ellipse on top, plain SVG', () => {
    const { svg, handle } = setup()
    expect(svg.getAttribute('viewBox')).toBe('0 0 400 300')
    expect(svg.querySelector('image').getAttribute('href')).toBe('https://x/photo.jpg')
    const ellipse = svg.querySelector('ellipse')
    expect(ellipse.getAttribute('rx')).toBe('50')
    for (const name of ['move', 'rx', 'ry', 'corner', 'rotate']) expect(handle(name)).not.toBeNull()
  })

  it('dragging the move handle calls onInput with a moved centre', () => {
    const { onInput, handle } = setup()
    const move = handle('move')
    fireEvent.pointerDown(move, { clientX: 200, clientY: 150, pointerId: 1, button: 0 })
    fireEvent.pointerMove(move, { clientX: 230, clientY: 160, pointerId: 1 })
    fireEvent.pointerUp(move, { clientX: 230, clientY: 160, pointerId: 1 })
    expect(onInput).toHaveBeenCalled()
    const last = onInput.mock.calls.at(-1)[0]
    expect(last.cx).not.toBe(VALUE.cx)
    expect(last).toMatchObject({ cx: 230, cy: 160, rx: 50, ry: 40, rot: 0 })
  })

  it('a move after pointer-up does nothing', () => {
    const { onInput, handle } = setup()
    const move = handle('move')
    fireEvent.pointerDown(move, { clientX: 200, clientY: 150, pointerId: 1 })
    fireEvent.pointerUp(move, { clientX: 200, clientY: 150, pointerId: 1 })
    onInput.mockClear()
    fireEvent.pointerMove(move, { clientX: 260, clientY: 150, pointerId: 1 })
    expect(onInput).not.toHaveBeenCalled()
  })

  it('with no saved mark it starts from a centred default', () => {
    const { svg } = setup(null)
    const ellipse = svg.querySelector('ellipse')
    expect(ellipse.getAttribute('cx')).toBe('200')
    expect(ellipse.getAttribute('cy')).toBe('150')
  })
})

describe('dragEllipse', () => {
  const at = (x, y) => ({ x, y })
  const bounds = { width: 400, height: 300 }

  it('move keeps the centre on the photo', () => {
    expect(dragEllipse(VALUE, 'move', at(200, 150), at(1000, -50), bounds)).toMatchObject({ cx: 400, cy: 0 })
  })

  it('rx / ry / corner resize in the ellipse’s own frame', () => {
    expect(dragEllipse(VALUE, 'rx', at(250, 150), at(280, 170), bounds)).toMatchObject({ rx: 80, ry: 40 })
    expect(dragEllipse(VALUE, 'ry', at(200, 110), at(210, 90), bounds)).toMatchObject({ rx: 50, ry: 60 })
    expect(dragEllipse(VALUE, 'corner', at(250, 190), at(270, 220), bounds)).toMatchObject({ rx: 70, ry: 70 })
    const turned = { ...VALUE, rot: 90 }
    // turned 90° clockwise: the ellipse's x axis points down the photo
    expect(dragEllipse(turned, 'rx', at(200, 200), at(200, 260), bounds)).toMatchObject({ rx: 110, ry: 40 })
  })

  it('never lets a radius reach zero', () => {
    const out = dragEllipse(VALUE, 'rx', at(250, 150), at(200, 150), bounds)
    expect(out.rx).toBeGreaterThan(0)
  })

  it('rotate follows the pointer around the centre', () => {
    expect(dragEllipse(VALUE, 'rotate', at(200, 80), at(300, 150), bounds).rot).toBeCloseTo(90)
    expect(dragEllipse(VALUE, 'rotate', at(200, 80), at(100, 150), bounds).rot).toBeCloseTo(-90)
  })

  it('defaultEllipse sits in the middle of the photo', () => {
    expect(defaultEllipse(400, 300)).toEqual({ cx: 200, cy: 150, rx: 50, ry: 50, rot: 0 })
  })
})
