/**
 * Builds the reflection environment, PMREM-prefiltered so it can be used as an
 * envMap.
 *
 * Two of them. STUDIO is the default, because eyewear is shot in a studio and
 * what makes a frame read as glossy is a soft band travelling along the bevel as
 * the head turns -- a single sun disc gives a dot instead. SKY is the original
 * outdoor one, kept and reachable with ?env=sky.
 *
 * Applied to LENS materials only (see lensReflection.js). scene.environment is
 * deliberately never assigned — that would light the frame too and bring back
 * the glare removed in 2e12c0f.
 */
import * as THREE from 'three'
import { createSkyPixels } from './skyTexture.js'
import { createStudioPixels } from './studioTexture.js'

// Also determines PMREM cube-face resolution: fromEquirectangular sizes the
// cubemap at width/4, so 128 gives 32px faces. Lowering this for memory blurs
// the sun glint away — the thing the whole feature exists to render.
const WIDTH = 128
const HEIGHT = 64

export function createLensEnvironment(renderer, options = {}) {
  // options is spread FIRST so the mandated resolution wins: a caller passing
  // width/height must not silently resize the source or the PMREM cube faces.
  const build = options.environment === 'sky' ? createSkyPixels : createStudioPixels
  const pixels = build({ ...options, width: WIDTH, height: HEIGHT })

  const source = new THREE.DataTexture(pixels, WIDTH, HEIGHT, THREE.RGBAFormat, THREE.FloatType)
  source.mapping = THREE.EquirectangularReflectionMapping
  // REQUIRED: DataTexture defaults to NoColorSpace and PMREM expects linear
  // radiance, which is what createSkyPixels emits.
  source.colorSpace = THREE.LinearSRGBColorSpace
  source.needsUpdate = true

  const generator = new THREE.PMREMGenerator(renderer)
  generator.compileEquirectangularShader()
  const target = generator.fromEquirectangular(source)

  return {
    texture: target.texture,
    /**
     * Draws it again, into the same texture. The browser can take the graphics
     * memory away and give it back empty; three.js restores what it was given,
     * but not what was drawn on the GPU, as this was.
     */
    redraw() {
      generator.fromEquirectangular(source, target)
    },
    dispose() {
      source.dispose()
      target.dispose()
      generator.dispose()
    },
  }
}
