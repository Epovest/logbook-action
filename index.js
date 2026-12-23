'use strict'

const fs = require('node:fs')
const { setTimeout: sleep } = require('node:timers/promises')

const CATEGORIES = ['content', 'technical', 'translation', 'canon', 'press', 'other']
const DEFAULT_BASE = 'https://api.epovest.com/v1'
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// What the logbook holds. Past these the API refuses the entry, and the deploy has already happened.
const MAX_LABEL = 160
const MAX_NOTES = 2000

const TIMING = { timeoutMs: 15000, delays: [2000, 10000], longestWaitMs: 60000 }

// The entry could not be recorded and the workflow is not to blame. This step usually runs right
// after a deploy: it warns, and the job stays green.
class NotRecorded extends Error {}

function input (name) {
  const upper = name.toUpperCase()
  const value = process.env['INPUT_' + upper] ?? process.env['INPUT_' + upper.replace(/-/g, '_')] ?? ''
  return value.trim()
}

// The only way out to the log. The runner reads commands there, so whatever comes from an input or
// from the network goes through a command of ours, escaped, and never on a line of its own.
function tell (command, message) {
  const data = String(message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  process.stdout.write('::' + command + '::' + data + '\n')
}

function cap (name, value, max) {
  const characters = Array.from(value)
  if (characters.length <= max) return value
  tell('warning', name + ' is longer than the ' + max + ' characters the logbook holds: it was cut.')
  return characters.slice(0, max - 3).join('') + '...'
}

function defaultNotes () {
  const repo = process.env.GITHUB_REPOSITORY
  if (!repo) return ''
  const sha = (process.env.GITHUB_SHA || '').slice(0, 7)
  const server = process.env.GITHUB_SERVER_URL || 'https://github.com'
  const run = process.env.GITHUB_RUN_ID
  const lines = [repo + (sha ? ' at ' + sha : ''), 'Ref: ' + (process.env.GITHUB_REF || 'unknown')]
  if (run) lines.push('Run: ' + server + '/' + repo + '/actions/runs/' + run)
  return lines.join('\n')
}

function readKey () {
  const key = input('api-key')
  if (!key) throw new Error('api-key is required. Store your Epovest key as a repository secret and pass it in.')
  // Line by line: the runner reads one command per line, so a key pasted with a line break would
  // have its second half printed in clear by the very command that hides the first.
  for (const line of key.split(/[\r\n]+/)) tell('add-mask', line)
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new Error('api-key holds a space, a line break or a character no key has. Copy it again into the repository secret.')
  }
  return key
}

function readBase () {
  const raw = input('api-base') || DEFAULT_BASE
  const url = URL.canParse(raw) ? new URL(raw) : null
  const local = url && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)
  if (!url || (url.protocol !== 'https:' && !local)) {
    throw new Error('api-base must be an https address: your key travels to it. Leave it out to use ' + DEFAULT_BASE + '.')
  }
  return url.origin + url.pathname.replace(/\/+$/, '')
}

function readRequest () {
  const apiKey = readKey()
  const projectId = input('project-id')
  const questId = input('quest-id')
  const occurredAt = input('occurred-at')
  const category = input('category') || 'technical'
  // One line, whatever it was made from: a commit message, a pull request title.
  const label = input('label').replace(/\s+/g, ' ')

  if (!projectId) throw new Error('project-id is required.')
  if (!UUID.test(projectId)) throw new Error('project-id must be a UUID, as GET /v1/projects returns it.')
  if (!label) throw new Error('label is required: it is what the annotation shows next to your curves.')
  if (!CATEGORIES.includes(category)) {
    throw new Error('category must be one of ' + CATEGORIES.join(', ') + ', got "' + category + '".')
  }
  if (questId && !UUID.test(questId)) throw new Error('quest-id must be a UUID, as GET /v1/quests returns it.')

  const body = { category, label: cap('label', label, MAX_LABEL) }
  const notes = input('notes') || defaultNotes()
  if (notes) body.notes = cap('notes', notes, MAX_NOTES)
  if (occurredAt) body.occurred_at = occurredAt
  if (questId) body.quest_id = questId

  return { url: readBase() + '/projects/' + projectId.toLowerCase() + '/logbook', apiKey, body }
}

function networkProblem (error, timeoutMs) {
  if (error.name === 'TimeoutError') return 'no answer within ' + timeoutMs / 1000 + ' s'
  const cause = error.cause || error
  return cause.code || cause.message || String(error)
}

// Sending again is safe: with a date the API knows the entry by it, and without one it reads the
// same label within ten minutes as the same entry.
async function post ({ url, apiKey, body }, timing) {
  for (let attempt = 0; ; attempt++) {
    let problem
    let wait = 0
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'epovest-logbook-action'
        },
        body: JSON.stringify(body),
        // Followed, a 301 turns the POST into a GET: a 200, and nothing recorded.
        redirect: 'manual',
        signal: AbortSignal.timeout(timing.timeoutMs)
      })
      const text = await response.text()
      if (response.status < 500 && response.status !== 429) return { status: response.status, text }
      problem = 'Epovest answered ' + response.status
      wait = Number(response.headers.get('retry-after')) * 1000 || 0
    } catch (error) {
      problem = networkProblem(error, timing.timeoutMs)
    }
    if (attempt >= timing.delays.length) throw new NotRecorded(problem + ', ' + (attempt + 1) + ' times in a row')
    await sleep(Math.min(Math.max(wait, timing.delays[attempt]), timing.longestWaitMs))
  }
}

function parse (text) {
  try { return JSON.parse(text) } catch { return null }
}

async function record (timing) {
  const { status, text } = await post(readRequest(), timing)
  const payload = parse(text)

  if (status >= 400 && payload?.error) {
    throw new Error('Epovest refused the entry (' + status + ' ' + payload.error + '): ' + (payload.message || 'no detail given.'))
  }
  const id = payload?.entry?.id
  if (status < 200 || status > 299 || !UUID.test(id)) {
    throw new NotRecorded('the answer (' + status + ') does not come from the Epovest API')
  }

  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'entry-id=' + id + '\n')
  const outcome = payload.restored
    ? 'Already recorded, and taken back out of the trash of the logbook'
    : status === 201 ? 'Recorded in the Epovest logbook' : 'Already in the Epovest logbook'
  process.stdout.write(outcome + ': entry ' + id + '\n')
}

// Never process.exit() here: a fetch socket may still be closing, and killing the loop mid-flight
// crashes libuv instead of failing the step cleanly.
async function run (timing = {}) {
  try {
    await record({ ...TIMING, ...timing })
  } catch (error) {
    if (error instanceof NotRecorded) {
      tell('warning', 'The entry was not recorded: ' + error.message + '.')
    } else {
      tell('error', error.message)
      process.exitCode = 1
    }
  }
}

module.exports = { run }

if (require.main === module) run()
