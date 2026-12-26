/** Byte-mode QR encoder for the Blasto QR login payload. Returns a square module matrix. */
const ECC_M = [
  null,
  { ecc: 10, g1: 1, d1: 16, g2: 0, d2: 0 },
  { ecc: 16, g1: 1, d1: 28, g2: 0, d2: 0 },
  { ecc: 26, g1: 1, d1: 44, g2: 0, d2: 0 },
  { ecc: 18, g1: 2, d1: 32, g2: 0, d2: 0 },
  { ecc: 24, g1: 2, d1: 43, g2: 0, d2: 0 },
  { ecc: 16, g1: 4, d1: 27, g2: 0, d2: 0 },
  { ecc: 18, g1: 4, d1: 31, g2: 0, d2: 0 },
  { ecc: 22, g1: 2, d1: 38, g2: 2, d2: 39 },
  { ecc: 22, g1: 3, d1: 36, g2: 2, d2: 37 },
  { ecc: 26, g1: 4, d1: 43, g2: 1, d2: 44 }
]
const dataCount = info => info.g1 * info.d1 + info.g2 * info.d2
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]]

const exp = new Uint8Array(512)
const log = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  exp[i] = x
  log[x] = i
  x <<= 1
  if (x & 0x100) x ^= 0x11d
}
for (let i = 255; i < 512; i++) exp[i] = exp[i - 255]

function mul(a, b) {
  return a && b ? exp[log[a] + log[b]] : 0
}

function generator(degree) {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const next = Array(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= mul(poly[j], exp[i])
    }
    poly = next
  }
  return poly
}

function remainder(data, degree) {
  const gen = generator(degree)
  const ecc = Array(degree).fill(0)
  for (const value of data) {
    const factor = value ^ ecc.shift()
    ecc.push(0)
    if (!factor) continue
    for (let i = 0; i < degree; i++) ecc[i] ^= mul(gen[i + 1], factor)
  }
  return ecc
}

function bitsPush(bits, value, length) {
  for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1)
}

function chooseVersion(length) {
  for (let version = 1; version <= 10; version++) {
    const info = ECC_M[version]
    const capacity = dataCount(info)
    const countBits = version < 10 ? 8 : 16
    if (4 + countBits + length * 8 + 4 <= capacity * 8) return version
  }
}

function encodeData(bytes, version) {
  const info = ECC_M[version]
  const capacity = dataCount(info)
  const bits = []
  bitsPush(bits, 0b0100, 4)
  bitsPush(bits, bytes.length, version < 10 ? 8 : 16)
  for (const value of bytes) bitsPush(bits, value, 8)
  const max = capacity * 8
  bitsPush(bits, 0, Math.min(4, max - bits.length))
  while (bits.length % 8) bits.push(0)
  const data = []
  for (let i = 0; i < bits.length; i += 8) {
    data.push(bits.slice(i, i + 8).reduce((sum, bit) => (sum << 1) | bit, 0))
  }
  for (let pad = 0; data.length < capacity; pad++) data.push(pad % 2 ? 0x11 : 0xec)
  const blocks = []
  let offset = 0
  for (const [count, size] of [[info.g1, info.d1], [info.g2, info.d2]]) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + size)
      offset += size
      blocks.push({ data: block, ecc: remainder(block, info.ecc) })
    }
  }
  const out = []
  const maxData = Math.max(info.d1, info.d2)
  for (let i = 0; i < maxData; i++) {
    for (const block of blocks) if (i < block.data.length) out.push(block.data[i])
  }
  for (let i = 0; i < info.ecc; i++) for (const block of blocks) out.push(block.ecc[i])
  return out
}

function sizeOf(version) {
  return 21 + (version - 1) * 4
}

function reserve(version) {
  const size = sizeOf(version)
  const modules = Array.from({ length: size }, () => Array(size).fill(null))
  const set = (x, y, value) => { if (x >= 0 && y >= 0 && x < size && y < size) modules[y][x] = value }
  const finder = (x, y) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const xx = x + dx, yy = y + dy
        const on = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6 &&
          (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4))
        set(xx, yy, on)
      }
    }
  }
  finder(0, 0)
  finder(size - 7, 0)
  finder(0, size - 7)
  for (let i = 8; i < size - 8; i++) {
    modules[6][i] = i % 2 === 0
    modules[i][6] = i % 2 === 0
  }
  for (const y of ALIGN[version]) {
    for (const x of ALIGN[version]) {
      // Only the three corners with a finder pattern stay free. The others replace timing modules.
      if ((x === 6 && y === 6) || (x === 6 && y === size - 7) || (x === size - 7 && y === 6)) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }
  modules[size - 8][8] = true
  for (let i = 0; i < 9; i++) {
    if (modules[8][i] === null) modules[8][i] = false
    if (modules[i][8] === null) modules[i][8] = false
  }
  for (let i = 0; i < 8; i++) {
    if (modules[8][size - 1 - i] === null) modules[8][size - 1 - i] = false
    if (modules[size - 1 - i][8] === null) modules[size - 1 - i][8] = false
  }
  if (version >= 7) drawVersion(modules, version)
  return modules
}

function versionBits(version) {
  let bits = version << 12
  for (let i = 17; i >= 12; i--) {
    if ((bits >>> i) & 1) bits ^= 0x1f25 << (i - 12)
  }
  return (version << 12) | bits
}

function drawVersion(modules, version) {
  const size = modules.length
  const bits = versionBits(version)
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) === 1
    const row = Math.floor(i / 3)
    const col = i % 3
    modules[size - 11 + col][row] = bit
    modules[row][size - 11 + col] = bit
  }
}

function place(modules, data) {
  const size = modules.length
  const bits = []
  for (const value of data) bitsPush(bits, value, 8)
  let index = 0
  let upward = true
  for (let x = size - 1; x > 0; x -= 2) {
    if (x === 6) x--
    for (let i = 0; i < size; i++) {
      const y = upward ? size - 1 - i : i
      for (const dx of [0, -1]) {
        if (modules[y][x + dx] !== null) continue
        modules[y][x + dx] = Boolean(bits[index++])
      }
    }
    upward = !upward
  }
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0
    case 1: return y % 2 === 0
    case 2: return x % 3 === 0
    case 3: return (x + y) % 3 === 0
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0
    case 5: return (x * y) % 2 + (x * y) % 3 === 0
    case 6: return ((x * y) % 2 + (x * y) % 3) % 2 === 0
    default: return ((x + y) % 2 + (x * y) % 3) % 2 === 0
  }
}

function applyMask(modules, reserved, mask) {
  const size = modules.length
  const next = modules.map(row => row.slice())
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (reserved[y][x] === null && maskBit(mask, x, y)) next[y][x] = !next[y][x]
    }
  }
  return next
}

function formatBits(mask) {
  let data = (0b00 << 3) | mask
  let bits = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((bits >>> i) & 1) bits ^= 0b10100110111 << (i - 10)
  }
  return ((data << 10) | bits) ^ 0b101010000010010
}

function drawFormat(modules, mask) {
  const size = modules.length
  const bits = formatBits(mask)
  const positions = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
  ]
  for (let i = 0; i < 15; i++) {
    const bit = ((bits >>> i) & 1) === 1
    const [x, y] = positions[i]
    modules[y][x] = bit
    if (i < 8) modules[8][size - 1 - i] = bit
    else modules[size - 15 + i][8] = bit
  }
}

function penalty(modules) {
  const size = modules.length
  let score = 0
  const run = line => {
    let last = line[0], count = 1
    for (let i = 1; i < line.length; i++) {
      if (line[i] === last) count++
      else {
        if (count >= 5) score += count - 2
        last = line[i]
        count = 1
      }
    }
    if (count >= 5) score += count - 2
  }
  for (let y = 0; y < size; y++) run(modules[y])
  for (let x = 0; x < size; x++) run(modules.map(row => row[x]))
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const value = modules[y][x]
      if (value === modules[y][x + 1] && value === modules[y + 1][x] && value === modules[y + 1][x + 1]) score += 3
    }
  }
  const finder = [true, false, true, true, true, false, true, false, false, false, false]
  const match = line => {
    for (let i = 0; i <= line.length - 11; i++) {
      if (finder.every((bit, j) => line[i + j] === bit) || finder.every((bit, j) => line[i + j] === finder[10 - j])) score += 40
    }
  }
  for (let y = 0; y < size; y++) match(modules[y])
  for (let x = 0; x < size; x++) match(modules.map(row => row[x]))
  const dark = modules.flat().filter(Boolean).length
  score += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10
  return score
}

function encode(text) {
  const bytes = Buffer.from(String(text), 'utf8')
  const version = chooseVersion(bytes.length)
  if (!version) throw new RangeError('QR payload is too long')
  const reserved = reserve(version)
  const modules = reserved.map(row => row.slice())
  place(modules, encodeData(bytes, version))
  for (let y = 0; y < modules.length; y++) {
    for (let x = 0; x < modules.length; x++) {
      if (modules[y][x] === null) modules[y][x] = false
    }
  }
  let best = null, bestScore = Infinity, bestMask = 0
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMask(modules, reserved, mask)
    drawFormat(candidate, mask)
    if (version >= 7) drawVersion(candidate, version)
    const score = penalty(candidate)
    if (score < bestScore) {
      best = candidate
      bestScore = score
      bestMask = mask
    }
  }
  drawFormat(best, bestMask)
  if (version >= 7) drawVersion(best, version)
  return best.map(row => row.map(Boolean))
}

module.exports = { encode }
