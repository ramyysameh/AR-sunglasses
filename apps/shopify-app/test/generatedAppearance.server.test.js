import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { generatedAppearance, frontLensProfile } from '../app/generatedAppearance.server.js'

describe('generated eyewear photo calibration', () => {
  it('ignores missing and side views and measures a symmetrical studio pair', async () => {
    const bytes = await sharp({create:{width:320,height:320,channels:3,background:'#eee'}})
      .composite([{input:Buffer.from('<svg width="320" height="320"><g fill="#604030"><rect x="20" y="100" width="115" height="105"/><rect x="185" y="100" width="115" height="105"/></g></svg>')}])
      .png().toBuffer()
    const blank = await sharp({create:{width:320,height:320,channels:3,background:'#fff'}}).png().toBuffer()
    expect(await frontLensProfile(blank)).toBeNull()
    expect(await generatedAppearance([null,blank,bytes], async ref=>ref)).toEqual({
      source:'openai', colors:Array(3).fill([96,64,48]),
    })
  })
  it('keeps the original lens when photos expire', async () => {
    expect(await generatedAppearance([], async () => null)).toEqual({source:'openai'})
  })
})
