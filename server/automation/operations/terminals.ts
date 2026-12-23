// What a session does with a terminal besides typing, which the service's own requests do.
import { z } from 'zod'
import { attachmentToken, attachmentTokens } from '../../../shared/attachment.ts'
import { parseId } from '../../../shared/ids.ts'
import type { Operation } from '../../../shared/operations.ts'
import type { RecordingMode } from '../../../shared/recording.ts'
import { divider, sectionAt, sectionBreaks } from '../../../shared/sections.ts'
import { connectionKey } from '../../model.ts'
import { composerSchema } from '../../routes/schemas.ts'
import * as runtimes from '../../runtimes.ts'
import { conflict, invalid, missing, Refused } from '../refused.ts'
import {
  assetOf,
  identifier,
  nameOf,
  windowLabel,
  type OperationRequest,
  type OperationSpec,
} from './spec.ts'

/** The terminal beside which a new one is wanted: it chooses a native group, and nothing else. */
function beside({ store, named }: OperationRequest) {
  const id = parseId('terminal', named)
  return id ? store.directory.find(id) : undefined
}

/** The draft the session writes to, still as it last read it unless it only `appends`. */
function draftOf({ store, records, session, target, args }: OperationRequest, appends = false) {
  const owner = { terminalId: target }
  records.active(session, owner)
  const draft = store.contents.currentComposer(owner)
  // A cleared draft can be recreated at version 1. Compare both parts of its identity.
  if (!appends && (draft.version !== args.version || draft.id !== args.draft)) throw conflict()
  return draft
}

function writeDraft({ store, target }: OperationRequest, text: string) {
  const { content } = composerSchema.parse({ content: text })
  const { id, version } = store.contents.updateComposer({ terminalId: target }, content)
  return { draft: id, version }
}

const streamOf = ({ args }: OperationRequest) => ({
  server: identifier.parse(args.server),
  stream: z
    .string()
    .regex(/^[0-9]+$/u)
    .optional()
    .parse(args.stream),
})

const startRecording = (mode: RecordingMode): OperationSpec => ({
  target: 'terminal',
  async run({ recordings, live, target }) {
    if (live.current(target)) throw conflict()
    await recordings.start(target, mode, false)
    return { mode }
  },
})
const stopRecording = (mode: RecordingMode): OperationSpec => ({
  target: 'terminal',
  async run({ recordings, target }) {
    if (recordings.current(target)?.mode !== mode) throw conflict()
    return { result: await recordings.stop(target) }
  },
})

export const terminals = {
  'terminals.create': {
    target: 'runtime',
    managePermission: 'terminals.manage',
    label(request) {
      const { store, target, args } = request
      const reference = beside(request)
      if (!target || (args.newSpace !== undefined) === !!reference) throw invalid()
      const runtime = store.resolveRuntime(target)?.runtime
      if (!runtime) throw missing()
      const name = args.name === undefined ? '' : nameOf(args.name)
      const space = reference
        ? store.directory.spaces(target).find((item) => item.id === reference.nativeSpaceId)?.name
        : nameOf(args.newSpace)
      return [runtime.connectionName, runtime.name, space, name].filter(Boolean).join(' / ')
    },
    async run(request) {
      const { store, records, targets, target, args, managed } = request
      const { runtime } = store.requireRuntime(target)
      const name = args.name === undefined ? undefined : nameOf(args.name)
      const reference = beside(request)
      if (!reference && args.newSpace === undefined) throw missing()
      const { windowId, spaceId } = reference
        ? await runtimes.createWindow(runtime, reference.nativeSpaceId, name, reference.nativeTabId)
        : await runtimes.createSpace(runtime, nameOf(args.newSpace))
      if (connectionKey(runtime) !== connectionKey(store.requireRuntime(target).runtime))
        throw missing()
      const id = store.directory.register(runtime.id, spaceId, windowId, name ?? '')
      if (!reference && name) await runtimes.renameWindow(runtime, spaceId, windowId, name)
      const snapshot = await targets.read(runtime)
      const session = request.current()
      const created = snapshot.spaces.flatMap((s) => s.terminals).find((t) => t.id === id)
      const window = targets.names(id)
      if (!created || !window) throw missing()
      if (
        managed &&
        records.decision(session, 'terminals.read', id) !== 'deny' &&
        records.decision(session, 'terminals.take', id) !== 'deny'
      )
        records.grant(session.id, window, 'take')
      return (request.made = { id, name: created.name })
    },
  },
  'terminals.rename': {
    target: 'terminal',
    async run({ store, terminal, target, args }) {
      const { nativeSpaceId, nativeTabId } = store.directory.require(target)
      const name = nameOf(args.name)
      await runtimes.renameWindow(terminal!.connection, nativeSpaceId, nativeTabId, name)
      return { id: target, name }
    },
  },
  'terminals.close': {
    target: 'terminal',
    requires: ['terminals.take'],
    check({ records, target }) {
      if (records.sessions().some((session) => session.terminalId === target))
        throw new Refused('automation-origin')
    },
    async run({ store, terminal, target }) {
      const { nativeSpaceId, nativeTabId } = store.directory.require(target)
      await runtimes.closeWindow(terminal!.connection, nativeSpaceId, nativeTabId)
      store.directory.remove(target)
      return { closed: true }
    },
  },
  'composer.show': {
    target: 'terminal',
    permission: 'composer',
    requires: ['composer', 'terminals.read'],
    run({ store, target }) {
      const draft = store.contents.currentComposer({ terminalId: target })
      // Attachments kept only for the browser's undo history aren't part of this draft.
      const present = new Set(draft.content.matchAll(attachmentTokens).map(([, id]) => id))
      return {
        draft: draft.id,
        content: draft.content,
        sections: sectionBreaks(draft.content).length + 1,
        version: draft.version,
        attachments: draft.attachments
          .filter(({ id }) => present.has(id))
          .map(({ id, filename, size }) => ({ id, filename, size })),
      }
    },
  },
  'composer.set': {
    target: 'terminal',
    permission: 'composer',
    requires: ['composer', 'terminals.take'],
    run(request) {
      draftOf(request)
      return writeDraft(request, z.string().parse(request.args.text))
    },
  },
  'composer.append': {
    target: 'terminal',
    permission: 'composer',
    requires: ['composer', 'terminals.take'],
    run(request) {
      const { content } = draftOf(request, true)
      const text = z.string().parse(request.args.text)
      return writeDraft(request, content ? content + '\n' + divider + '\n' + text : text)
    },
  },
  'composer.attach': {
    target: 'terminal',
    permission: 'composer',
    requires: ['composer', 'terminals.take', 'assets.read'],
    asset: ({ args }) => identifier.parse(args.asset),
    label: ({ terminal, args }) =>
      windowLabel(terminal!.target) + ' / ' + identifier.parse(args.path),
    run(request) {
      const { store, target, args } = request
      const { content } = draftOf(request)
      const offsets = [0, ...sectionBreaks(content).map((m) => m.index + divider.length + 1)]
      const index =
        args.section === undefined
          ? offsets.length
          : z.coerce.number().int().positive().parse(args.section)
      const offset = offsets[index - 1]
      if (offset === undefined || offset > content.length) throw invalid()
      const { end } = sectionAt(content, offset)
      const asset = assetOf(request, identifier.parse(args.asset))
      const file = asset.files.find((item) => item.path === args.path)
      if (!file) throw missing()
      // Checked before the file is attached: its token is a UUID between two marks.
      if (content.length + 38 > 200_000) throw invalid()
      const [attachment] =
        store.contents.referenceComposerFiles({ terminalId: target }, [
          { hash: file.current.hash, filename: file.path.split('/').at(-1)! },
        ]) ?? []
      if (!attachment) throw missing()
      const token = attachmentToken(attachment.id)
      const written = writeDraft(request, content.slice(0, end) + token + content.slice(end))
      return { ...written, section: index }
    },
  },
  'live.servers': {
    target: 'none',
    run: ({ live }) => ({ servers: live.servers() }),
  },
  'live.start': {
    target: 'terminal',
    label(request) {
      const { server, stream } = streamOf(request)
      const destination = request.live.servers().find((item) => item.id === server)
      if (!destination?.authorized) throw new Refused('automation-unavailable')
      const window = windowLabel(request.terminal!.target)
      return `${window} → ${destination.url} / ${stream ?? 'new'}`
    },
    async run(request) {
      const { recordings, live, target } = request
      if (recordings.current(target)) throw conflict()
      const { server, stream } = streamOf(request)
      return { live: await live.start(target, server, stream) }
    },
  },
  'live.stop': {
    target: 'terminal',
    run: async ({ live, target }) => ({ result: await live.stop(target) }),
  },
  'recording.status': {
    target: 'terminal',
    run: ({ recordings, live, target }) => ({
      recording: recordings.current(target),
      live: live.current(target),
    }),
  },
  'recording.start': startRecording('normal'),
  'recording.stop': stopRecording('normal'),
  'dashcam.start': startRecording('dashcam'),
  'dashcam.save': {
    target: 'terminal',
    run: async ({ recordings, target }) => ({ result: await recordings.clip(target) }),
  },
  'dashcam.stop': stopRecording('dashcam'),
} satisfies Partial<Record<Operation, OperationSpec>>
