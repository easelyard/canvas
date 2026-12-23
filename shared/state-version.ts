/** Which shared state something shows: `revision` counts the changes of one server process. */
export interface StateVersion {
  instanceId: string
  revision: number
}
/** The answer to a write that a page may repeat: what is stored now, and a state that shows it. */
export interface StoredAnswer<Value> {
  stored: Value
  state: StateVersion
}
