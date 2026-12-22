const fs = require('node:fs')
const path = require('node:path')
const { deflateSync } = require('node:zlib')

function uint(n) {
  const buf = Buffer.alloc(4)
  buf.writeUInt32BE(n >>> 0)
  return buf
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data])
  let crc = -1
  for (const byte of body) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return Buffer.concat([uint(data.length), body, uint(~crc)])
}

const points = [[70,270],[158,270],[222,110],[290,400],[352,270],[442,270]]
const segments = points.slice(1).map(([x,y], i) => {
  const [a,b] = points[i]
  const dx = x-a, dy = y-b
  return (u,v) => {
    const t = Math.max(0, Math.min(1, ((u-a)*dx + (v-b)*dy)/(dx*dx + dy*dy)))
    return (u-a-t*dx)**2 + (v-b-t*dy)**2 <= 22**2
  }
})

function sample(x,y) {
  if (Math.max(0, Math.abs(x-256)-140)**2 + Math.max(0, Math.abs(y-256)-140)**2 > 116**2) return
  if (segments.some(hit => hit(x,y))) return [255,254,250]
  if ((x-386)**2 + (y-130)**2 <= 36**2) return [242,154,117]
  return [173,72,40]
}

function generate(size, file) {
  const stride = 1 + size*4
  const pixels = Buffer.alloc(stride*size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const rgb = [0,0,0]
      let count = 0
      for (let i = 0; i < 16; i++) {
        const color = sample((x+(i%4+.5)/4)*512/size, (y+((i>>2)+.5)/4)*512/size)
        if (!color) continue
        count++
        for (let c = 0; c < 3; c++) rgb[c] += color[c]
      }
      if (count) pixels.set([...rgb.map(n => Math.round(n/count)), Math.round(count*255/16)], y*stride+1+x*4)
    }
  }
  const header = Buffer.concat([uint(size), uint(size), Buffer.from([8,6,0,0,0])])
  fs.writeFileSync(path.join(__dirname, '..', file), Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))
  ]))
}
generate(512, 'build/icon.png')
generate(256, 'assets/icon-256.png')
generate(32, 'assets/tray-icon.png')
