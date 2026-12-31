import * as THREE from 'three'

// A contrast estimate, not a laboratory transmission measurement. Derive
// both channels from the same photo so a second generation has the same tint.
export function lensStops(colors) {
  if (!Array.isArray(colors) || colors.length !== 3 || !colors.every(row =>
    Array.isArray(row) && row.length === 3 && row.every(v => Number.isFinite(v) && v >= 0 && v <= 255))) return null
  return colors.map(([r,g,b]) => {
    const brightness = (0.2126*r + 0.7152*g + 0.0722*b) / 240
    const pass = Math.min(0.85, Math.min(r,g,b)/240, brightness ** 1.65)
    const tint = [r,g,b].map(v => Math.max(0, (v - 238*pass) / (255*(1-pass))))
    return new THREE.Vector4(tint[0], tint[1], tint[2], 1-pass)
  })
}

// Photo targets are display RGB. Compose after tone mapping, before Three's
// premultiplication. Keep the actual specular response and angle-dependent rim.
export function applyGeneratedLens(material, colors) {
  if (!material.userData.lensShading) return
  const stops = lensStops(colors)
  if (!stops) return
  material.opacity = 1
  if (material.userData.photoLight) return
  const light = { value: new THREE.Vector3(1,1,1) }
  material.userData.photoLight = light
  const prior = material.onBeforeCompile
  const key = material.customProgramCacheKey.bind(material)
  material.customProgramCacheKey = () => key() + '|photoLens'
  material.onBeforeCompile = (shader, renderer) => {
    prior.call(material, shader, renderer)
    shader.uniforms.photoStops = { value: stops }
    shader.uniforms.photoLight = light
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec4 photoStops[3];\nuniform vec3 photoLight;')
      .replace('#include <colorspace_fragment>', `
        #include <colorspace_fragment>
        float heightRatio = clamp((vLensY - uLensBottom)/uLensHeight,0.0,1.0);
        float band = (1.0-heightRatio-0.2)/0.3;
        vec4 target = band < 1.0 ? mix(photoStops[0],photoStops[1],band) :
          mix(photoStops[1],photoStops[2],band-1.0);
        float viewCos = abs(dot(normalize(normal),normalize(vViewPosition)));
        float rim = pow(1.0-clamp(viewCos,0.0,1.0),5.0);
        vec3 sheen = min(vec3(0.22),reflectedLight.indirectSpecular * 1.5);
        gl_FragColor.rgb = clamp(target.rgb * photoLight + sheen,0.0,1.0);
        gl_FragColor.a = opacity * mix(clamp(target.a,0.1,0.98),1.0,rim*uLensFresnel);
      `)
  }
}

