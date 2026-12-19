---
name: canvas-core
description: Use the Canvas CLI to preview files or applications, transfer Assets and locate the right workspace commands in a connected terminal.
---

# Canvas

A connection represents a machine account. A runtime provides spaces and terminal windows on that connection. A canvas holds cards referencing terminals, notes and Assets. Several canvases can show the same object. Removing a card only changes that layout.

Run `canvas --help` or add `--help` to a specific subcommand for the installed syntax. Help and the bundled skills work offline. Run pane-bound commands from the intended terminal. A long-lived process must use the originating pane's routing information for each invocation.

- Open a local file or URL with `canvas open PATH`. For a site with relative links use `canvas preview DIRECTORY`.
- Use `canvas capture --help` for a local app. Put Canvas options before the executable. Bind the app to loopback on the supplied PORT and keep the command running during the preview.
- For persistent handoff, use `canvas assets push -n NAME PATH`. Check the returned Asset ID with `canvas assets show ID`. Use `canvas assets ls` to find existing Assets and `canvas assets pull ID -o DIRECTORY` to retrieve them. Check the destination and changed files before replacing a version.

For a workspace task such as finding the user's last active terminal, arranging a canvas or working with another agent, read `canvas skills get automation`. Use the session's own `canvas automation assets` commands for its transfers.
