/**
 * Lets a see-through temple arm be drawn before the head, like a solid one.
 *
 * The near arm shows in front of the head only because it is drawn BEFORE the
 * depth-only head shell (templeHinge's TEMPLE_ON_TOP_ORDER). renderOrder cannot
 * deliver that for glass: three.js draws every opaque object first, then every
 * transmissive one, then every transparent one, and renderOrder only sorts
 * WITHIN those three passes. The shell is opaque, so a crystal arm was always
 * drawn after it, whatever its number, and ended wherever the head began.
 *
 * So the arm's own copy of the material moves to the opaque pass and brings its
 * blending with it. three.js turns blending off for `transparent: false` only
 * together with NormalBlending; the same formula spelled out as CustomBlending
 * is left on, and the shader keeps its alpha.
 */
import * as THREE from 'three'

/** How a converted material was authored, by identity: a clone loses its shader hook. */
const AUTHORED = new WeakMap()

/** True for a material this module has already moved to the opaque pass. */
export function isSeeThroughArm(material) {
  return AUTHORED.has(material)
}

/**
 * Clones a material for one arm, ready to be drawn before the head.
 * A solid material comes back as a plain clone.
 */
export function cloneArmMaterial(material) {
  const made = material.clone()
  const authored = AUTHORED.get(material) ?? {
    through: Number(material.transmission) || 0,
    map: material.transmissionMap ?? null,
    alpha: material.transparent === true,
    // three.js draws a see-through DoubleSide mesh twice, far wall then near
    // one. The opaque pass draws it once, so the shader has to count both.
    walls: material.side === THREE.DoubleSide,
  }
  if (!(authored.through > 0) && !authored.alpha) return made

  AUTHORED.set(made, authored)
  made.transparent = false
  // The merchant's alpha materials arrive with this off, which is right for the
  // transparent pass and wrong here: the frame front draws later and would paint
  // over the arm in front of it.
  made.depthWrite = true
  made.blending = THREE.CustomBlending
  made.blendEquation = THREE.AddEquation
  made.blendSrc = THREE.SrcAlphaFactor
  made.blendDst = THREE.OneMinusSrcAlphaFactor
  made.blendSrcAlpha = THREE.OneFactor
  made.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
  if (authored.through > 0) applyGlass(made, authored)
  else if (authored.walls) applyTint(made)
  return made
}

/** A tinted arm, alpha only: light has to get through the far wall and the near one. */
function applyTint(material) {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
  float bothWalls = (1.0 - diffuseColor.a) * (1.0 - diffuseColor.a);
  diffuseColor.a = 1.0 - bothWalls;
#include <opaque_fragment>`)
  }
  material.customProgramCacheKey = () => 'armTint'
}

/**
 * Replaces glTF transmission, which forces the later pass, with the same result
 * drawn as a blend.
 *
 * three.js mixes glass with a picture of the solid objects behind it. The video
 * is a separate element under the canvas, so nearly everywhere that picture is
 * empty, and three.js clears it to half-opaque white. The front of the same
 * frame is still drawn that way, so the arm repeats the sum, backdrop included:
 * leaving it out made arms visibly clearer than the front they are hinged to.
 */
function applyGlass(material, { through, map, alpha, walls }) {
  const { thickness = 0, attenuationColor, attenuationDistance = Infinity } = material
  material.transmission = 0
  material.transmissionMap = null
  if (!alpha) {
    // The front's glass is written as it is, not multiplied by its opacity.
    material.blendSrc = THREE.OneFactor
    // Read by lensSeeThrough, whose fade has to scale the colour as well.
    material.defines = { ...material.defines, PREMULTIPLIED_ARM: '' }
  }

  const tinted = thickness > 0 && Number.isFinite(attenuationDistance) && attenuationDistance > 0
  const uniforms = {
    uArmThrough: { value: through },
    uArmTint: { value: tinted ? attenuationColor.clone() : new THREE.Color(1, 1, 1) },
    uArmDepth: { value: tinted ? thickness / attenuationDistance : 0 },
  }
  if (map) {
    uniforms.uArmThroughMap = { value: map }
    uniforms.uArmThroughUv = { value: map.matrix }
  }
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    if (map) {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform mat3 uArmThroughUv;\nvarying vec2 vArmThroughUv;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vArmThroughUv = (uArmThroughUv * vec3(uv, 1.0)).xy;')
    }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform mat4 modelMatrix;
uniform float uArmThrough;
uniform vec3 uArmTint;
uniform float uArmDepth;${map ? '\nuniform sampler2D uArmThroughMap;\nvarying vec2 vArmThroughUv;' : ''}`)
      .replace('#include <transmission_fragment>', `
  float armThrough = uArmThrough${map ? ' * texture2D(uArmThroughMap, vArmThroughUv).r' : ''};
  vec3 armPass = material.diffuseContribution * pow(max(uArmTint, vec3(1e-4)), vec3(uArmDepth * length(modelMatrix[0].xyz)));
  float armPassMean = (armPass.r + armPass.g + armPass.b) / 3.0;
  vec3 armKept = 1.0 - EnvironmentBRDF(geometryNormal, geometryViewDir, material.specularColorBlended, material.specularF90, material.roughness);
  vec4 backdrop = vec4(0.5);${walls ? `
  // The far wall is what the near one shows.
  backdrop = vec4(mix(totalDiffuse, armKept * armPass * backdrop.rgb, armThrough), 1.0 - armThrough * (1.0 - backdrop.a) * armPassMean); // bothWalls` : ''}
  float armCover = 1.0 - armThrough * (1.0 - backdrop.a) * armPassMean;
  totalDiffuse = mix(totalDiffuse, armKept * armPass * backdrop.rgb, armThrough);`)
      // An opaque glTF material ignores the alpha its colour texture may carry.
      .replace('#include <opaque_fragment>', `
  diffuseColor.a = ${alpha ? 'diffuseColor.a * armCover' : 'armCover'};
#include <opaque_fragment>`)
  }
  material.customProgramCacheKey = () => `armGlass${map ? 'Map' : ''}${alpha ? 'Alpha' : ''}${walls ? 'Walls' : ''}`
}
