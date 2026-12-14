// A folder of a previewed site that has no page, as a static host lists one (nginx's autoindex),
// in Canvas's look: where it is, a way up, its folders, then its files, with their sizes and times
// where the site knows them. Every name is the site's own text, so all of it is escaped here.
import { forceDirView, sitePreviewFolder, type SiteListing } from '../shared/site-preview.ts'

export interface ListingOptions {
  /** The listing was asked for: its links to folders ask for theirs too. */
  forced: boolean
  /** Inline SVG for a folder, a file and the way up. */
  icons: { folder: string; file: string; up: string }
  size(bytes: number): string
  time(at: number): string
}

const escape = (text: string) => text.replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`)
const link = (name: string) => encodeURIComponent(name)

export function listingPage(listing: SiteListing, options: ListingOptions): string {
  const query = options.forced ? `?${forceDirView}=1` : ''
  const parts = listing.path ? listing.path.split('/') : []
  const title = `/${parts.map((part) => `${part}/`).join('')}`
  const crumbs = [
    `<a href="/${query}">/</a>`,
    ...parts.map(
      (part, index) =>
        `<a href="/${parts
          .slice(0, index + 1)
          .map(link)
          .join('/')}/${query}">${escape(part)}</a><span aria-hidden="true">/</span>`,
    ),
  ].join('')
  const sizes = listing.entries.some((entry) => entry.size !== undefined),
    times = listing.entries.some((entry) => entry.modified !== undefined)
  const facts = (size?: number, modified?: number) =>
    `${sizes ? `<span class="size">${size === undefined ? '' : escape(options.size(size))}</span>` : ''}${
      times
        ? modified === undefined
          ? '<span class="time"></span>'
          : `<time class="time" datetime="${new Date(modified).toISOString()}">${escape(options.time(modified))}</time>`
        : ''
    }`
  const rows = [
    ...(parts.length
      ? [`<li><a class="up" href="../${query}">${options.icons.up}<span>..</span></a></li>`]
      : []),
    ...listing.entries.map(
      (entry) =>
        `<li><a class="${entry.folder ? 'folder' : 'file'}" href="${link(entry.name)}${
          entry.folder ? `/${query}` : ''
        }">${entry.folder ? options.icons.folder : options.icons.file}<span>${escape(entry.name)}${
          entry.folder ? '/' : ''
        }</span></a>${facts(entry.size, entry.modified)}</li>`,
    ),
  ].join('')
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escape(title)}</title><link rel="stylesheet" href="${sitePreviewFolder}listing.css"></head><body><main><h1>${crumbs}</h1><ul>${rows}</ul></main></body></html>`
}
