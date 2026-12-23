'use strict'

// A stand-in for the one route the action calls, answering in the shapes of the real API:
// https://epovest.com/docs/api.md. Run on its own (`node test/fake-api.js 8787`), it records.

const http = require('node:http')

const ENTRY_ID = '019f0000-0000-7000-8000-00000000e471'

function recorded (request, response) {
  const { category, label, notes = null } = JSON.parse(request.body)
  json(response, 201, { entry: { id: ENTRY_ID, category, label, notes } })
}

function json (response, status, payload, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  response.end(JSON.stringify(payload))
}

// `answers` is played in order, the last one repeating. Every request is kept in `requests`.
async function fakeApi (answers = [recorded], port = 0) {
  const requests = []
  const server = http.createServer((message, response) => {
    let body = ''
    message.on('data', chunk => { body += chunk })
    message.on('end', () => {
      const request = { method: message.method, url: message.url, headers: message.headers, body }
      requests.push(request)
      answers[Math.min(requests.length, answers.length) - 1](request, response)
    })
  })
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve))

  return {
    base: 'http://127.0.0.1:' + server.address().port + '/v1',
    requests,
    close: () => new Promise(resolve => {
      server.close(resolve)
      server.closeAllConnections()
    })
  }
}

module.exports = { fakeApi, json, recorded, ENTRY_ID }

if (require.main === module) {
  fakeApi([recorded], Number(process.argv[2] || 8787)).then(api => console.log('Listening on ' + api.base))
}
