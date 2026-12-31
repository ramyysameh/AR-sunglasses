import sharp from 'sharp'

// Only isolated front views on a light studio background qualify. Product
// imports can arrive in any order, including worn and side views.
export async function frontLensProfile(bytes) {
  const {data, info:{width:w,height:h}} = await sharp(bytes,{limitInputPixels:40000000})
    .rotate().resize(320,320,{fit:'contain',background:'#fff'}).flatten({background:'#fff'}).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true})
  const rgb = (x,y) => data.subarray((y*w+x)*3,(y*w+x)*3+3)
  const dark = (x,y) => Math.min(...rgb(x,y)) < 195
  let left=w, right=0, top=h, bottom=0
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    if(!dark(x,y)) continue
    left=Math.min(left,x)
    right=Math.max(right,x)
    top=Math.min(top,y)
    bottom=Math.max(bottom,y)
  }
  const width=right-left
  if(width<120 || left<2 || right>=w-2 || (bottom-top)/width<0.22 || (bottom-top)/width>0.56) return null
  const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)]
  const sides=[]
  for(const fraction of [0.26,0.74]){
    const x=Math.round(left+width*fraction)
    let start=top,end=bottom
    while(start<end && !dark(x,start)) start++
    while(end>start && !dark(x,end)) end--
    if(end-start<width*0.21) return null
    const samples=[0.2,0.5,0.8].map(t=>{
      const y=Math.round(start+(end-start)*t)
      const pixels=[]
      for(let i=-4;i<=4;i++) for(let j=-4;j<=4;j++) pixels.push(rgb(x+i,y+j))
      return [0,1,2].map(c=>median(pixels.map(p=>p[c])))
    })
    sides.push({start,end,samples})
  }
  const [a,b]=sides
  if(Math.max(Math.abs(a.start-b.start),Math.abs(a.end-b.end))>width*0.045) return null
  const colors=a.samples.map((row,i)=>row.map((value,c)=>(value+b.samples[i][c])/2))
  if(a.samples.some((row,i)=>row.some((v,c)=>Math.abs(v-b.samples[i][c])>26))) return null
  // Leave clear lenses and ambiguous near-white backgrounds alone.
  if(colors[1].every(v=>v>195)) return null
  return colors
}

export async function generatedAppearance(refs, read) {
  for (const ref of refs ?? []) {
    try {
      const bytes=await read(ref)
      const colors=bytes && await frontLensProfile(bytes)
      if(colors) return {source:'openai',colors}
    } catch {
      // A missing or unreadable reference must never block saving the model.
    }
  }
  return {source:'openai'}
}
