// The machine connection: what `canvas connect` and the server say to each other.
//
// One WebSocket per purpose. A foreground socket (role 'foreground') stays open and receives
// server-initiated requests; a command socket carries one short command. Every server-initiated
// stream is its own WebSocket, dialled by the machine after an 'open'.
export const CONNECT_PATH = '/api/connect'
/** Another foreground took over. The displaced process must not reconnect. */
export const CONNECTION_REPLACED = 4001
/** How often the server pings a foreground socket; either end takes missed ones for a lost link. */
export const HEARTBEAT_MS = 30_000
/** How long Canvas keeps a file's browser preview that nobody requests anything of. */
export const PREVIEW_IDLE_MS = 30 * 60_000

/** What a Canvas build is called: its version, and the CLI bundle it ships. */
export interface Build {
  version: string
  /** The SHA-256 of the CLI bundle, which names the managed copy of it. */
  hash: string
}

export type ConnectRole = 'foreground' | 'command'

/** What a machine says of itself, for display only. */
export interface MachineInfo {
  name: string
  platform: string
  arch: string
}

/** Client → server, always first. */
export interface AuthFrame {
  type: 'auth'
  token: string
}

/** Client → server, once authenticated. */
export interface HelloFrame {
  type: 'hello'
  role: ConnectRole
  build: Build
  machine: MachineInfo
}

/** Client → server, first frame of a socket the machine dialled for a stream. */
export interface StreamFrame {
  type: 'stream'
  id: string
}

/** Client → server, the result of a 'run'. */
export interface ResultFrame {
  type: 'result'
  id: string
  ok: boolean
  value?: unknown
  error?: string
}

/** Server → client: this build matches, the connection is registered. */
export interface ReadyFrame {
  type: 'ready'
  server: Build
  connection: { id: string; name: string }
}

/** Server → client: the machine runs another build; it replaces itself and reconnects. */
export interface UpgradeFrame {
  type: 'upgrade'
  server: Build
}

/** A stream the server wants from the machine. The machine dials a socket, then pipes. */
export type StreamRequest =
  /** A native runtime socket: the machine connects to `path` and pipes its bytes. */
  | { kind: 'socket'; path: string }
  /** A file read: the machine sends {filename, size} then the bytes, or {error} instead. */
  | { kind: 'file'; path: string }
  /** A private inbox file: the server sends `size` bytes, the machine replies {path} or {error}. */
  | { kind: 'inbox'; name: string; size: number }
  /** A loopback service on the machine, for previews and captures. */
  | { kind: 'url'; host: string; port: number }
  /** The server's own CLI bundle: the machine reads bytes until the socket closes. */
  | { kind: 'bundle' }

export interface OpenFrame {
  type: 'open'
  id: string
  stream: StreamRequest
}

/** A small, closed set of machine-local operations. */
export type MachineRequest =
  /** Where a configured runtime listens on this machine. */
  | { operation: 'discover-runtime'; runtime: 'hc' | 'herdr'; session?: string; socket?: string }
  /** Explicitly start a configured runtime on this machine and wait for its socket. */
  | { operation: 'start-runtime'; runtime: 'hc' | 'herdr'; session?: string; socket?: string }
  /** Which candidate paths exist as regular files: one [candidate, choice] pair per hit. */
  | { operation: 'check-files'; candidates: string[][] }
  /** Remove Canvas's private inbox files. */
  | { operation: 'inbox-remove'; paths: string[] }
  /** Serve a file's directory for a browser preview; the machine names the port and URL path. */
  | { operation: 'preview-start'; file: string }
  | { operation: 'preview-stop'; id: string }

export interface RunFrame {
  type: 'run'
  id: string
  request: MachineRequest
}

export type ClientFrame = AuthFrame | HelloFrame | StreamFrame | ResultFrame
export type ServerFrame = ReadyFrame | UpgradeFrame | OpenFrame | RunFrame
