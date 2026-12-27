---
name: canvas-capture
description: Show a website or a running web application inside the user's terminal card in Canvas, to present work they can see and try.
---

# Showing work in a terminal

`canvas preview` and `canvas capture` replace the picture of a terminal in Canvas with a web page. The user can switch back to the terminal at any time. Both run until stopped, and the page goes away with the command.

- `canvas preview DIRECTORY` serves finished files, such as a built site or a report. Use `canvas open --preview FILE` for one page. The card shows an Open app button, and Canvas asks the user to trust the page before it runs; tell them to expect both. A Markdown file opens without either.
- `canvas capture -- COMMAND` runs a web application and shows it once it answers.

## Before you start

Run `canvas doctor`. It prints JSON when its output is not a terminal. `terminal` is the one that will show the page, `capture.available` says whether it can, and `problems` says what to do if it cannot.

- Check that the terminal is the user's and the one you mean. The environment can name another terminal when one program serves several. If you are not sure, ask the user to choose Copy ID in that terminal's menu and give you the ID, then pass `--terminal ID` before the command or set `CANVAS_TERMINAL`.
- `capture.reason` is `not-attached`: nobody is using the terminal in a browser. Ask the user to open the terminal in Canvas and click in it, then retry. Seeing its card is not enough.
- `capture-already-active`: the terminal shows another application. Leave it alone unless you started it; ask the user, or use another terminal.
- `cli-web-preview`: only the user can turn on Web preview.

## Run it

Run the command in the background, wait for `Web view ready` and tell the user which terminal shows it and what to look at. Stop it with an interrupt when they are done. Everything started by the command stops with it.

Canvas options come before the command; everything after `--` belongs to the application:

```sh
canvas capture --title "Dashboard" -- node server.mjs
canvas capture --port 8000 -- python3 -m http.server 8000 --bind 127.0.0.1
```

- Listen on `127.0.0.1` at `PORT`, which Canvas sets. For a program that ignores it, pass its port with `--port`.
- The browser loads the page below a path, while the application receives requests without it. Use relative URLs for scripts, styles, links, requests and WebSockets, or start them with `CANVAS_CAPTURE_PUBLIC_URL`. A development server that writes absolute paths does not work this way; build the site with a relative base and use `canvas preview` on the output.
- Canvas waits for `/` to answer. If it takes longer than two minutes, raise `--timeout`; if `/` is not the right check, use `--probe PATH`, `--probe-command COMMAND` or `--ready tcp`.

A captured application runs with the user's access to Canvas. Capture only code you wrote or the user trusts, never a site or package you have not checked.
