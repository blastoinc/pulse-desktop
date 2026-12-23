const { createHash } = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { parse } = require('yaml')

const feeds = readdirSync('dist').filter(name => /^latest.*\.yml$/.test(name))
if (!feeds.length) throw Error('No update metadata was found in dist.')
for (const feed of feeds) {
  for (const { url, sha512 } of parse(readFileSync(join('dist', feed), 'utf8')).files) {
    const actual = createHash('sha512').update(readFileSync(join('dist', url))).digest('base64')
    if (actual !== sha512) throw Error(`${feed} has the wrong checksum for ${url}.`)
    console.log(`${feed} matches ${url}`)
  }
}
