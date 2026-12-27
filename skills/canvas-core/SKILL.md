---
name: canvas-core
description: Use the Canvas CLI to preview files and applications, transfer Assets and find workspace commands.
---

# Canvas

A connection represents a machine account. A runtime provides spaces and terminal windows on that connection. A canvas holds cards referencing terminals, notes and Assets. Several canvases can show the same object; removing a card only changes that layout.

Run `canvas --help` or `canvas <command> --help` for the installed syntax. Help and the bundled skills work offline.

`canvas doctor` shows the terminal, connection and permissions that commands use here, and what to do about any problem. Run it when a command reports one, and before you show or send anything through a terminal you are not sure is yours.

Commands find their terminal from the variables that herdr or Core sets in it. If `doctor` shows the wrong one or none, ask the user to choose Copy ID in the terminal's menu and give you the ID. Set it as `CANVAS_TERMINAL` for every command, or pass `--terminal ID` where a command takes it. The terminal must be on this machine's connection. Never guess an ID.

- `canvas open PATH` opens a local file or URL; `canvas preview DIRECTORY` previews a site with relative links.
- `canvas capture -- COMMAND` shows a running web application in the terminal. Read `canvas skills get capture` before presenting work this way.
- `canvas assets push -n NAME PATH` stores an Asset for handoff. Confirm the returned ID with `canvas assets show ID`. `canvas assets ls` lists existing Assets; `canvas assets pull ID -o DIRECTORY` retrieves one. Check the destination and changed files before replacing a version.

For workspace tasks such as finding the user's last active terminal, arranging a canvas or working with another agent, read `canvas skills get automation`. Use the session's own `canvas automation assets` commands for its transfers.
