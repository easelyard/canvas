import { rm } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildInfo } from '../server/build-info.ts'
import type { DoctorReport } from '../shared/doctor.ts'
import { notSessionId } from './automation.ts'
import { Lines } from './terminal.ts'
import { machineEndpoint } from './test-cli.ts'

test('doctor prints an aligned table, with what to do under it', async (t) => {
  const machine = await machineEndpoint(t)
  const report: DoctorReport = {
    server: '1.0.0',
    connection: { id: 'cvr_4k7m2x9qa1bc', name: 'laptop' },
    runtime: { id: 'cvu_8d3n5t7vw2ye', kind: 'herdr', version: '0.9.5' },
    terminal: { id: 'cvt_x5q2m8r4k7ab', name: 'Review\u202e' },
    capture: { reason: 'capture-already-active', title: 'Dashboard' },
    allowed: { filePreview: true, webPreview: true, assets: 'connection', automation: false },
    session: {
      id: 'cvs_9h2k4m6p8rst',
      name: 'Release check',
      preset: 'assist',
      origin: { id: 'cvt_x5q2m8r4k7ab', name: 'Review', path: 'laptop/herdr/Review' },
      takeovers: [{ id: 'cvt_b3c5d7f9h2jk', name: 'Build', path: 'laptop/herdr/Build' }],
      grants: [
        {
          id: 'cvt_m4n6p8q2r5st',
          name: 'Logs',
          path: 'desktop/herdr/Logs',
          offline: true,
          access: 'read',
        },
      ],
      rules: [{ operation: 'notes.edit', decision: 'allow' }],
      edits: [],
    },
  }
  const headers: Record<string, unknown>[] = []
  machine.onCommand(async (stream) => {
    headers.push(await new Lines(stream).next(5_000))
    stream.end(JSON.stringify({ ok: true, ...report }) + '\n')
  })
  const { code, stdout, stderr } = await machine.run(['doctor', '--session', 'cvs_9h2k4m6p8rst'], {
    tty: true,
  })
  assert.deepEqual([code, stderr], [0, ''])
  assert.equal(
    stdout,
    `canvas      -                 ${buildInfo.version}, server 1.0.0
connection  cvr_4k7m2x9qa1bc  laptop
runtime     cvu_8d3n5t7vw2ye  herdr 0.9.5
terminal    cvt_x5q2m8r4k7ab  "Review\\u202e", from HERDR_SOCKET_PATH and HERDR_PANE_ID
capture     -                 in use by "Dashboard"
allowed     -                 file preview, web preview, Assets (this connection)
session     cvs_9h2k4m6p8rst  "Release check", assist, from --session
started in  cvt_x5q2m8r4k7ab  "laptop/herdr/Review"
holds       cvt_b3c5d7f9h2jk  "laptop/herdr/Build"
may read    cvt_m4n6p8q2r5st  "desktop/herdr/Logs", offline
allow       -                 notes.edit

This terminal is in use by "Dashboard". Stop that app first, or use another terminal.
`,
  )
  assert.deepEqual(headers, [
    {
      version: 1,
      kind: 'doctor',
      runtime: 'herdr',
      nativeSocket: machine.nativeSocket,
      paneId: 'w1:p1',
      session: 'cvs_9h2k4m6p8rst',
    },
  ])
})

test('a folder whose name holds an escape sequence is not sent to the terminal as one', () => {
  assert.equal(
    notSessionId('CANVAS_AUTOMATION_SESSION in /tmp/\u001b[2J/.env'),
    'CANVAS_AUTOMATION_SESSION in /tmp/\\u001b[2J/.env is not a session ID from canvas automation start',
  )
})

test('doctor on a machine that is not paired says only that', async (t) => {
  const machine = await machineEndpoint(t)
  await rm(machine.configFile)
  const { code, stdout } = await machine.run(['doctor'], { pane: null, tty: true })
  assert.equal(code, 1)
  assert.equal(
    stdout,
    `canvas  -  ${buildInfo.version}

This machine is not connected to Canvas; run \`canvas connect pair <url>\`.
`,
  )
})
