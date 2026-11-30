#!/usr/bin/env node
/**
 * 本地 gzip 反代 —— 让本地测量贴近线上（nginx 开了 gzip level 6）。
 *
 * 为什么需要：本地 `node server/dist/index.cjs` 是裸响应（无压缩），
 * 4G 限速下测出来的 2.6s 里有一大半是"没有 gzip"造成的假象。
 * 线上 nginx 会把 JS/CSS/HTML 压到原来的 1/3~1/4，测量必须带上这一层，
 * 否则会误判优化方向（把时间花在"体积"以外的地方）。
 *
 * 用法：
 *   node scripts/gzip-proxy.mjs            # 监听 4000，转发到 3999
 *   然后测 http://127.0.0.1:4000/app
 */
import http from 'node:http'
import zlib from 'node:zlib'
import { request as httpRequest } from 'node:http'

const LISTEN = Number(process.env.PROXY_PORT ?? 4000)
const UPSTREAM = Number(process.env.UPSTREAM_PORT ?? 3999)
const COMPRESSIBLE = /^(text\/|application\/(javascript|json|manifest\+json|xml)|image\/svg\+xml)/

http
  .createServer((req, res) => {
    const proxied = httpRequest(
      { host: '127.0.0.1', port: UPSTREAM, path: req.url, method: req.method, headers: { ...req.headers, host: '127.0.0.1' } },
      (up) => {
        const type = String(up.headers['content-type'] ?? '')
        const acceptsGzip = /gzip/.test(String(req.headers['accept-encoding'] ?? ''))
        const headers = { ...up.headers }
        delete headers['content-length']

        if (!acceptsGzip || !COMPRESSIBLE.test(type) || up.headers['content-encoding']) {
          res.writeHead(up.statusCode ?? 200, headers)
          up.pipe(res)
          return
        }

        const chunks = []
        up.on('data', (c) => chunks.push(c))
        up.on('end', () => {
          const body = Buffer.concat(chunks)
          /* 与 nginx 一致的阈值：< 1KB 不压（gzip_min_length 1024） */
          if (body.length < 1024) {
            headers['content-length'] = String(body.length)
            res.writeHead(up.statusCode ?? 200, headers)
            res.end(body)
            return
          }
          const gz = zlib.gzipSync(body, { level: 6 })
          headers['content-encoding'] = 'gzip'
          headers['content-length'] = String(gz.length)
          headers['vary'] = 'Accept-Encoding'
          res.writeHead(up.statusCode ?? 200, headers)
          res.end(gz)
        })
      }
    )
    proxied.on('error', (e) => {
      res.writeHead(502, { 'content-type': 'text/plain' })
      res.end(`upstream error: ${e.message}`)
    })
    req.pipe(proxied)
  })
  .listen(LISTEN, '127.0.0.1', () => {
    console.log(`[gzip-proxy] http://127.0.0.1:${LISTEN} -> http://127.0.0.1:${UPSTREAM}`)
  })
