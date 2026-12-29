import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const runtime = new URL(import.meta.resolve('geos-wasm'))
const server = createServer(async (request, response) => {
  try {
    const path = request.url
    if (path === '/') {
      response.setHeader('Content-Type', 'text/html')
      response.end(
        '<!doctype html><meta charset="utf-8"><script type="importmap">{"imports":{"geos-wasm":"/engine.js"}}</script>',
      )
      return
    }
    if (!/^\/[a-z]+\.js$/.test(path)) {
      response.writeHead(404).end()
      return
    }
    const file = path === '/engine.js' ? runtime : new URL('../dist' + path, import.meta.url)
    const bytes = await readFile(file)
    response.setHeader('Content-Type', 'text/javascript')
    response.end(bytes)
  } catch {
    response.writeHead(404).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch(
    process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' },
  )
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('http://127.0.0.1:' + server.address().port)
  const results = await page.evaluate(async () => {
    const io = await import('/io.js')
    const light = performance.getEntriesByType('resource').every((item) => !item.name.endsWith('/engine.js'))
    const g = await import('/index.js')
    const zone = io.fromWKB(io.toWKB(io.box(0, 0, 4, 4)))
    const other = io.box(2, 0, 6, 4)
    const tree = new g.STRtree([zone, other])
    return {
      light,
      overlap: g.area(g.intersection(zone, other)),
      total: g.area(g.union(zone, other)),
      square: g.area(g.buffer(zone, 1, { joinStyle: 'mitre' })),
      valid: g.isValid(zone),
      nearest: tree.nearest(io.point(9, 1))?.distance,
      hits: tree.query(io.point(3, 1)).map((hit) => hit.index),
    }
  })
  assert.deepEqual(errors, [])
  assert.deepEqual(results, {
    light: true,
    overlap: 8,
    total: 24,
    square: 36,
    valid: true,
    nearest: 3,
    hits: [0, 1],
  })
  console.log('Chromium', browser.version(), 'passed ESM, geometry, and index checks')
} finally {
  await browser?.close()
  server.close()
}
