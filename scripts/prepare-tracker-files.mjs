/**
 * Makes the two files that keep the try-on's first visit light, in
 * public/tracker/<version>/ (see src/tracking/trackerFiles.js):
 *   face_tracker.task              Google's face_landmarker.task without its
 *                                  expression model, which we never switch on
 *   vision_wasm_internal.wasm.br   the tracker program at full Brotli strength,
 *                                  which hosts do not spend the time on
 *
 * Run after upgrading @mediapipe/tasks-vision, with the downloaded model:
 *   node scripts/prepare-tracker-files.mjs <version> <face_landmarker.task>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { brotliCompressSync, constants } from 'node:zlib'

const UNUSED = 'face_blendshapes.tflite'

/** Drops the unused last file from the .task zip. All other bytes stay where they are, which keeps MediaPipe's alignment. */
function withoutUnused(zip) {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  const count = zip.readUInt16LE(end + 10)
  const entries = []
  let at = zip.readUInt32LE(end + 16)
  for (let i = 0; i < count; i += 1) {
    const nameLength = zip.readUInt16LE(at + 28)
    const length = 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
    entries.push({ name: zip.toString('utf8', at + 46, at + 46 + nameLength), start: zip.readUInt32LE(at + 42), record: zip.subarray(at, at + length) })
    at += length
  }
  const last = entries.pop()
  if (last?.name !== UNUSED || entries.some(({ start }) => start > last.start)) throw new Error(`${UNUSED} is not the last file any more`)
  const directory = Buffer.concat(entries.map(({ record }) => record))
  const tail = Buffer.from(zip.subarray(end))
  tail.writeUInt16LE(entries.length, 8)
  tail.writeUInt16LE(entries.length, 10)
  tail.writeUInt32LE(directory.length, 12)
  tail.writeUInt32LE(last.start, 16)
  return Buffer.concat([zip.subarray(0, last.start), directory, tail])
}

const [version, model] = process.argv.slice(2)
const folder = new URL(`../public/tracker/${version}/`, import.meta.url)
writeFileSync(new URL('face_tracker.task', folder), withoutUnused(readFileSync(model)))
const wasm = readFileSync(new URL('vision_wasm_internal.wasm', folder))
writeFileSync(new URL('vision_wasm_internal.wasm.br', folder), brotliCompressSync(wasm, {
  params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: wasm.length },
}))
