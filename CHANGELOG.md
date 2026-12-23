# Changelog

Canvas follows [semantic versioning](https://semver.org). Until 1.0, a minor release can change
stored data and interfaces without migrating them: back up the data directory before you update.

## 0.10.0 (unreleased)

### Before you update

- Canvas needs Node.js 26.15.1 or newer, on the server and on every connected machine.
- Everyone has to sign in again: the server now stores only a hash of each session's token.

### Added

- Automation covers the whole workspace. An agent can find the terminal you used last, create
  terminals and canvases, arrange cards, edit notes and work with Assets. You grant each kind of
  access, see what an agent holds, take it back, and undo its layout and note edits.
- `canvas skills` prints instructions that teach a coding agent these commands.
- Devices: see what each of your devices shows, continue there with the same view, and browse
  the history of views.
- A page that lists all notes.
- Terminals can open at the directory of another terminal.
- The interface scale enlarges the canvas with everything else, terminal text included.

### Changed

- One toolbar row holds the canvas commands, and every kind of card has the same frame, header
  and focus behaviour.
- Notes and the terminal's composer share one editor and one set of controls.
- A removed terminal, note or Asset leaves every canvas at once, and a machine that goes offline
  keeps its place in the workspace.

### Fixed

- Live streams and recordings: retrying, stopping and losing the connection, recordings cut off
  by a power failure, and a player that stayed on its loading screen.
- Terminals: the keyboard is there again after a dialog, a menu or a card closes, and the phone
  keyboard stays open when a program copies text.
- Notes and drafts: an edit that arrives while you type or compose is merged, text is neither lost
  nor doubled when a save goes unanswered or the session ends, uploads land in the right note, and
  unsaved text holds back the deletion of its canvas.
- Files: PDFs and pictures keep their page and zoom while you read them, folders keep files that
  share a name, and large Assets can be replaced.
- The machine link notices a dead connection and connects again, and `canvas` says why an update
  of itself failed.
