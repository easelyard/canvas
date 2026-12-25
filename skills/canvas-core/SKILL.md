---
name: canvas-core
description: Use the Canvas CLI to preview files and applications, transfer Assets and find workspace commands.
---

# Canvas

A connection represents a machine account. A runtime provides spaces and terminal windows on that connection. A canvas holds cards referencing terminals, notes and Assets. Several canvases can show the same object; removing a card only changes that layout.

Run `canvas --help` or `canvas <command> --help` for the installed syntax. Help and the bundled skills work offline.

Commands that act on a terminal use the terminal they run in: `HERDR_SOCKET_PATH` and `HERDR_PANE_ID` inside herdr, `HC_TERMINAL_SOCKET` and `HC_TERMINAL_ID` inside Core. Other commands run anywhere. When both identities are present, select one with `--origin-runtime hc` or `--origin-runtime herdr`. A wrapper running a command for a pane must pass that pane's variables.

- `canvas open PATH` opens a local file or URL; `canvas preview DIRECTORY` previews a site with relative links.
- `canvas capture --help` covers local apps. Put Canvas options before the executable. Bind the app to loopback on the supplied PORT and keep it running during the preview.
- `canvas assets push -n NAME PATH` stores an Asset for handoff. Confirm the returned ID with `canvas assets show ID`. `canvas assets ls` lists existing Assets; `canvas assets pull ID -o DIRECTORY` retrieves one. Check the destination and changed files before replacing a version.

For workspace tasks such as finding the user's last active terminal, arranging a canvas or working with another agent, read `canvas skills get automation`. Use the session's own `canvas automation assets` commands for its transfers.
