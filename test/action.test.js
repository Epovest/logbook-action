'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fakeApi, json, recorded, ENTRY_ID } = require('./fake-api.js')

const ROOT = path.join(__dirname, '..')
const KEY = 'epo_test-key-0123456789'
const PROJECT = '019f0000-0000-7000-8000-000000000001'

// The action runs as the runner runs it: its own process, inputs in the environment, everything it
// says on stdout. Only the waits are shortened.
async function run (inputs, { env = {}, timeoutMs = 2000 } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'logbook-action-'))
  const output = path.join(folder, 'output')
  fs.writeFileSync(output, '')

  const variables = { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...env }
  for (const [name, value] of Object.entries(inputs)) variables['INPUT_' + name.toUpperCase()] = value

  const script = 'const action = require("./index.js"); action.run && action.run({ delays: [10, 10], timeoutMs: ' + timeoutMs + ' })'
  const child = spawn(process.execPath, ['-e', script], { cwd: ROOT, env: variables })
  let stdout = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stdout += chunk })
  const killer = setTimeout(() => child.kill('SIGKILL'), 15000)
  const code = await new Promise(resolve => child.on('close', resolve))
  clearTimeout(killer)

  const outputs = fs.readFileSync(output, 'utf8')
  fs.rmSync(folder, { recursive: true })

  return { code, stdout, outputs, said: stdout.split('\n').filter(line => line && !line.startsWith('::add-mask::')).join('\n') }
}

async function against (answers, inputs = {}, options) {
  const api = await fakeApi(answers)
  try {
    const result = await run({ 'api-key': KEY, 'project-id': PROJECT, label: 'Production deploy', 'api-base': api.base, ...inputs }, options)
    return { ...result, requests: api.requests }
  } finally {
    await api.close()
  }
}

const refusal = (status, error, message) => (request, response) => json(response, status, { error, message })

test('records the entry and hands its id over', async () => {
  const result = await against([recorded], { category: 'content', notes: 'Line one\nLine two', 'occurred-at': '2026-12-01', 'quest-id': PROJECT })

  assert.equal(result.code, 0)
  assert.equal(result.outputs, 'entry-id=' + ENTRY_ID + '\n')
  assert.equal(result.requests.length, 1)
  const [request] = result.requests
  assert.equal(request.method, 'POST')
  assert.equal(request.url, '/v1/projects/' + PROJECT + '/logbook')
  assert.equal(request.headers.authorization, 'Bearer ' + KEY)
  assert.deepEqual(JSON.parse(request.body), {
    category: 'content',
    label: 'Production deploy',
    notes: 'Line one\nLine two',
    occurred_at: '2026-12-01',
    quest_id: PROJECT
  })
})

test('fills the notes with the repository, the commit and the run', async () => {
  const result = await against([recorded], {}, {
    env: { GITHUB_REPOSITORY: 'acme/shop', GITHUB_SHA: 'abcdef0123456789', GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: '42', GITHUB_SERVER_URL: 'https://github.com' }
  })

  assert.deepEqual(JSON.parse(result.requests[0].body), {
    category: 'technical',
    label: 'Production deploy',
    notes: 'acme/shop at abcdef0\nRef: refs/heads/main\nRun: https://github.com/acme/shop/actions/runs/42'
  })
})

test('says when the entry was already there, and when it came back from the trash', async () => {
  const twin = restored => (request, response) => json(response, 200, { entry: { id: ENTRY_ID }, restored })

  const replayed = await against([twin(false)])
  assert.equal(replayed.code, 0)
  assert.match(replayed.said, /already/i)
  assert.equal(replayed.outputs, 'entry-id=' + ENTRY_ID + '\n')

  assert.match((await against([twin(true)])).said, /trash/)
})

test('masks the key before anything else, and never says it', async () => {
  const result = await against([refusal(401, 'unauthenticated', 'Invalid API key.')])

  assert.ok(result.stdout.startsWith('::add-mask::' + KEY + '\n'))
  assert.ok(!result.said.includes(KEY))
})

test('refuses a key pasted with a line break, without printing any of it', async () => {
  const result = await against([recorded], { 'api-key': 'epo_first-half\nsecond-half' })

  assert.equal(result.code, 1)
  assert.equal(result.requests.length, 0)
  assert.ok(result.stdout.includes('::add-mask::second-half\n'))
  assert.ok(!/first-half|second-half/.test(result.said))
})

test('sends the key over https only', async () => {
  for (const base of ['http://api.epovest.com/v1', 'ftp://api.epovest.com', 'api.epovest.com/v1']) {
    const result = await run({ 'api-key': KEY, 'project-id': PROJECT, label: 'x', 'api-base': base })
    assert.equal(result.code, 1, base)
    assert.match(result.said, /^::error::api-base must be an https/, base)
  }
})

test('refuses unusable inputs before calling anyone', async () => {
  const cases = [
    [{ 'api-key': '' }, /api-key is required/],
    [{ 'project-id': '' }, /project-id is required/],
    [{ 'project-id': 'my-project' }, /project-id must be a UUID/],
    [{ 'quest-id': 'my-quest' }, /quest-id must be a UUID/],
    [{ label: '  ' }, /label is required/],
    [{ category: 'deploy' }, /category must be one of content, technical/]
  ]
  for (const [inputs, message] of cases) {
    const result = await against([recorded], inputs)
    assert.equal(result.code, 1, JSON.stringify(inputs))
    assert.match(result.said, message)
    assert.equal(result.requests.length, 0)
  }
})

test('a label out of a commit message gives the runner no command', async () => {
  const result = await against([recorded], { label: 'Fix the cart\n\n::stop-commands::x\n##[add-mask]a' })

  assert.equal(result.code, 0)
  assert.equal(JSON.parse(result.requests[0].body).label, 'Fix the cart ::stop-commands::x ##[add-mask]a')
  assert.ok(!/stop-commands|##\[/.test(result.said))
})

test('an API message gives the runner no command either', async () => {
  const result = await against([refusal(422, 'invalid_entry', '100%0A\r\n::stop-commands::x\r::notice::y')])

  assert.equal(result.code, 1)
  assert.equal(result.said, '::error::Epovest refused the entry (422 invalid_entry): 100%250A%0D%0A::stop-commands::x%0D::notice::y')
})

test('cuts what the logbook could not hold, and says so', async () => {
  const result = await against([recorded], { label: '\u{1F680}'.repeat(200), notes: 'n'.repeat(3000) })
  const body = JSON.parse(result.requests[0].body)

  assert.equal(result.code, 0)
  assert.equal(Array.from(body.label).length, 160)
  assert.equal(body.notes.length, 2000)
  assert.match(result.said, /::warning::label .*160/)
  assert.match(result.said, /::warning::notes .*2000/)
})

test('a refusal of the API fails the step, at once', async () => {
  for (const [status, error] of [[401, 'unauthenticated'], [403, 'insufficient_scope'], [404, 'not_found'], [422, 'invalid_date']]) {
    const result = await against([refusal(status, error, 'No.')])
    assert.equal(result.code, 1, error)
    assert.equal(result.requests.length, 1, error)
    assert.equal(result.said, '::error::Epovest refused the entry (' + status + ' ' + error + '): No.')
  }
})

test('tries again when Epovest stumbles', async () => {
  const result = await against([refusal(500, 'server_error', 'Oops.'), refusal(429, 'rate_limited', 'Slow down.'), recorded])

  assert.equal(result.code, 0)
  assert.equal(result.requests.length, 3)
  assert.equal(result.outputs, 'entry-id=' + ENTRY_ID + '\n')
})

test('waits as long as the API asks', async () => {
  const started = Date.now()
  const result = await against([(request, response) => json(response, 429, { error: 'rate_limited', message: 'Slow down.' }, { 'Retry-After': '1' }), recorded])

  assert.equal(result.code, 0)
  assert.ok(Date.now() - started >= 1000)
})

test('an outage of Epovest warns and leaves the deploy green', async () => {
  const html = status => (request, response) => { response.writeHead(status, { 'Content-Type': 'text/html' }); response.end('<html>\n::error::x</html>') }
  const cases = {
    'server error': [[refusal(503, 'service_unavailable', 'Later.')], 3],
    'bad gateway': [[html(502)], 3],
    'dropped connection': [[(request, response) => response.destroy()], 3],
    'silent server': [[() => {}], 3],
    'page instead of an answer': [[html(200)], 1],
    'block page': [[html(403)], 1],
    'answer without an entry': [[(request, response) => json(response, 200, { logbook: [] })], 1]
  }
  for (const [name, [answers, calls]] of Object.entries(cases)) {
    const result = await against(answers, {}, { timeoutMs: 300 })
    assert.equal(result.code, 0, name)
    assert.match(result.said, /^::warning::The entry was not recorded: .+$/, name)
    assert.equal(result.requests.length, calls, name)
    assert.equal(result.outputs, '', name)
  }
})

test('names what went wrong on the network', async () => {
  const api = await fakeApi()
  await api.close()
  const result = await run({ 'api-key': KEY, 'project-id': PROJECT, label: 'x', 'api-base': api.base })

  assert.equal(result.code, 0)
  assert.match(result.said, /ECONNREFUSED/)
})

test('never follows a redirect: a POST would arrive as a GET and record nothing', async () => {
  const result = await against([
    (request, response) => { response.writeHead(301, { Location: request.url + '?again' }); response.end() },
    (request, response) => json(response, 200, { logbook: [] })
  ])

  assert.equal(result.requests.length, 1)
  assert.equal(result.outputs, '')
  assert.match(result.said, /^::warning::The entry was not recorded: .*301/)
})

test('action.yml, README.md and the code tell the same inputs', () => {
  const metadata = fs.readFileSync(path.join(ROOT, 'action.yml'), 'utf8')
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  const code = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8')
  const sorted = matches => Array.from(matches, match => match[1]).sort()

  const declared = sorted(metadata.split(/^outputs:/m)[0].matchAll(/^ {2}([a-z-]+):$/gm))
  assert.equal(declared.length, 8)
  assert.deepEqual(sorted(readme.split('## Inputs')[1].split('\n## ')[0].matchAll(/^\| `([a-z-]+)` \|/gm)), declared)
  assert.deepEqual(sorted(code.matchAll(/input\('([a-z-]+)'\)/g)), declared)

  assert.match(metadata, /^ {2}using: 'node24'$/m)
  assert.match(metadata, /^ {2}main: 'index\.js'$/m)
})
