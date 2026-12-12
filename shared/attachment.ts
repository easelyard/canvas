/** A note attachment's id: an opaque UUID, inline in note content between ￼ markers. */
const source = '[\\da-f]{8}-(?:[\\da-f]{4}-){3}[\\da-f]{12}'
const bare = new RegExp(`^${source}$`, 'iu')
/** Every inline attachment marker in note content, as `[full match, id]`. */
export const attachmentTokens = new RegExp(`￼(${source})￼`, 'giu')
export const isAttachmentId = (value: string) => bare.test(value)
export const attachmentToken = (id: string) => `￼${id}￼`
