import { computed, onScopeDispose, ref, watch } from 'vue'
import { dequal } from 'dequal/lite'
import type { ContentFontSettings, GlobalSettings } from '../../../../shared/settings.ts'
import { api, apiContext } from '../../api/api.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import {
  buildFontPresentation,
  ensureContentFont,
  measureTerminalCell,
  type FontPresentation,
} from '../../utils/settings/fonts.ts'
import { errorMessage, notify } from '../notify.ts'

const APPLY_DELAY_MS = 180
const applying = ref(0)
/** A chosen font is on its way to the server, also after its dialog closed; a reload loses it. */
export const contentFontSaving = computed(() => applying.value > 0)
/** Fonts are stored in the order they were chosen, so the last one stays. */
let writes: Promise<unknown> = Promise.resolve()

/**
 * The content font as the dialog edits it. Every complete edit is shown and stored without a Save;
 * a newer one takes its place. Closing the dialog stores what is pending and drops the rest.
 */
export function useContentFontEditor() {
  const workspace = useWorkspaceStore()
  const context = apiContext()
  let stored = workspace.settings!.contentFont
  let nextId = 0
  const rows = ref<{ id: number; family: string }[]>([])
  const ligatures = ref(false)
  const font = computed<ContentFontSettings>(() => ({
    stack: rows.value.map(({ family }) => ({ family: family.trim() })),
    ligatures: ligatures.value,
  }))
  const preview = ref<FontPresentation>()
  const loading = ref(false)
  const saving = ref(false)
  const failure = ref('')

  /** Edit `value` from here on; a family that stays keeps its row. */
  function show(value: ContentFontSettings) {
    if (dequal(value, font.value)) return
    const known = new Map(
      rows.value.toReversed().map(({ id, family }) => [family.trim().toLowerCase(), id]),
    )
    rows.value = value.stack.map(({ family }) => ({
      id: known.get(family.toLowerCase()) ?? nextId++,
      family,
    }))
    ligatures.value = value.ligatures
  }
  show(stored)

  let revision = 0
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  function schedule(value: ContentFontSettings) {
    revision++
    clearTimeout(timer)
    timer = undefined
    failure.value = ''
    loading.value = value.stack.every(({ family }) => family)
    if (loading.value) timer = setTimeout(() => void apply(value), APPLY_DELAY_MS)
  }
  async function apply(value: ContentFontSettings) {
    timer = undefined
    const current = revision
    const superseded = () => current !== revision
    const present = () => {
      if (!superseded()) preview.value = buildFontPresentation(value)
    }
    applying.value++
    try {
      await ensureContentFont(value, present)
      present()
      if (superseded()) return
      loading.value = false
      const write = writes.then(() => save(value, superseded))
      writes = write.catch(() => {})
      await write
      // An edit made while this one was loading is not overwritten by the stored value.
      if (!superseded() && dequal(font.value, value)) show(stored)
    } catch (reason) {
      if (superseded()) return
      loading.value = false
      if (!closed) failure.value = errorMessage(reason)
      else if (!dequal(value, stored)) notify.error(reason)
    } finally {
      applying.value--
    }
  }
  async function save(value: ContentFontSettings, superseded: () => boolean) {
    if (superseded() || dequal(value, stored)) return
    saving.value = true
    try {
      const terminalCell = await measureTerminalCell(value)
      if (superseded()) return
      const settings = await api<GlobalSettings>(
        '/api/settings',
        { method: 'PATCH', body: JSON.stringify({ contentFont: value, terminalCell }) },
        context,
      )
      stored = settings.contentFont
      await workspace.sync()
    } finally {
      saving.value = false
    }
  }

  // Loading and showing the stored font when the dialog opens; a family typed into the field is
  // applied when the field is left, not at every letter of a partial name.
  schedule(font.value)
  watch(ligatures, () => schedule(font.value))
  // Another device changed the font: follow it, unless this one is being edited.
  watch(
    () => workspace.settings?.contentFont,
    (value) => {
      if (!value) return
      const pristine = dequal(font.value, stored)
      stored = value
      if (pristine && !saving.value) {
        show(value)
        schedule(value)
      }
    },
  )
  onScopeDispose(() => {
    closed = true
    if (!timer) return
    clearTimeout(timer)
    void apply(font.value)
  })

  return {
    rows,
    ligatures,
    preview,
    loading,
    saving,
    failure,
    commit: () => schedule(font.value),
    add: () => rows.value.push({ id: nextId++, family: '' }),
    move(index: number, by: 1 | -1) {
      rows.value.splice(index + by, 0, ...rows.value.splice(index, 1))
      schedule(font.value)
    },
    remove(index: number) {
      rows.value.splice(index, 1)
      schedule(font.value)
    },
    retry: () => schedule(font.value),
  }
}
