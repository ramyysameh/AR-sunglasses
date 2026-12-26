// The engine pins AR_bridge to the bridge of the shopper's nose, so the height of
// that tag decides where the lenses land. Two kinds of frame come with the tag at a
// place that is on the frame but does not rest there: ski goggles tagged at the
// nose cut-out in their bottom edge (drawn on the forehead), and frames tagged on a
// bar along their top (drawn low, eyes at the upper rim).
//
// Heights are measured from the middle of the lenses. Over 298 live models the tag
// sat between -8% and +34% of the lens height, except those frames: -36%, -34% and
// -16% for goggles, +42% and +44% for top bars. The limits are in the gaps, so
// a tag that is only unusual is kept exactly as it was placed.
const LOWEST = -0.12
const HIGHEST = 0.38

// The usual height, as a share of the frame width: the median of the same models
// (7.5 mm on a 145 mm front).
const USUAL = 7.5 / 145

// Where to look for the lenses, as shares of the frame width: between the bridge
// and the hinges, and far enough back to follow a wrapped front.
const LENS_INNER_X = 0.1
const LENS_OUTER_X = 0.42
const LENS_DEPTH = 0.35

function lensHeight(positions, width) {
  let front = -Infinity
  for (let i = 2; i < positions.length; i += 3) front = Math.max(front, positions[i])
  let bottom = Infinity
  let top = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    const x = Math.abs(positions[i])
    if (x < LENS_INNER_X * width || x > LENS_OUTER_X * width) continue
    if (positions[i + 2] < front - LENS_DEPTH * width) continue
    bottom = Math.min(bottom, positions[i + 1])
    top = Math.max(top, positions[i + 1])
  }
  return { bottom, top }
}

/** The tagged bridge, at the usual height if the tag cannot be where the frame rests. */
export function plausibleBridge(bridge, positions, width) {
  const { bottom, top } = lensHeight(positions, width)
  if (!(top > bottom)) return bridge
  const middle = (bottom + top) / 2
  const share = (bridge.y - middle) / (top - bottom)
  if (share >= LOWEST && share <= HIGHEST) return bridge
  return { ...bridge, y: middle + USUAL * width }
}
