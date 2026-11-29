import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (rel) => readFileSync(resolve(__dirname, '..', rel))

describe('web app manifest', () => {
  it('index.html links the manifest', () => {
    expect(read('index.html').toString()).toMatch(/rel="manifest"\s+href="\/manifest\.json"/)
  })

  it('meets Chrome install criteria', () => {
    const m = JSON.parse(read('public/manifest.json').toString())
    expect(m.name).toBeTruthy()
    expect(m.short_name).toBeTruthy()
    expect(m.start_url).toBe('/')
    expect(['standalone', 'minimal-ui', 'fullscreen']).toContain(m.display)
    for (const size of ['192x192', '512x512']) {
      expect(m.icons).toContainEqual(expect.objectContaining({ sizes: size, type: 'image/png' }))
    }
  })

  it('icons exist at their declared size', () => {
    const m = JSON.parse(read('public/manifest.json').toString())
    for (const { src, sizes } of m.icons) {
      const png = read(`public${src}`)
      expect(png.subarray(1, 4).toString(), src).toBe('PNG')
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, src).toBe(sizes)
    }
  })
})

describe('index.html share tags', () => {
  const html = read('index.html').toString()

  it('asks the backend for per-page tags by original path', () => {
    expect(html).toContain('httpInclude (print "/api/og?path=" (urlquery .OriginalReq.URL.Path))')
  })

  it('server-renders a crawlable body fragment inside #app', () => {
    expect(html).toContain('<div id="app">{{httpInclude (print "/api/og?body=1&path=" (urlquery .OriginalReq.URL.Path))}}</div>')
  })

  it('keeps the default tags as the {{else}} fallback, exactly once', () => {
    const fallback = html.slice(html.indexOf('{{else}}'), html.indexOf('{{end}}'))
    for (const tag of ['<title>', 'name="description"', 'og:title', 'og:description', 'og:image']) {
      expect(fallback, tag).toContain(tag)
    }
    expect(html.match(/og:title/g)).toHaveLength(1)
  })
})
