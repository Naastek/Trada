import type express from 'express'

export function requestTimingMiddleware(): express.RequestHandler {
  return (_request, response, next) => {
    const start = performance.now()
    const writeHead = response.writeHead.bind(response)

    response.writeHead = ((...args: Parameters<typeof response.writeHead>) => {
      const duration = Math.max(0, performance.now() - start)

      response.setHeader('Server-Timing', `app;dur=${duration.toFixed(1)}`)
      return writeHead(...args)
    }) as typeof response.writeHead

    next()
  }
}
