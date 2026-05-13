/**
 * SSE event protocol — discriminated union of every event the server
 * can emit to a client. The `type` field is the discriminant.
 *
 * Using a tagged union (rather than ad-hoc `{ type: string, ... }` objects)
 * means `sendEvent` is type-checked at the call site: forgetting `message`
 * on an `error` event or `value` on a `token` event is now a compile error.
 */

export interface SseTokenEvent {
  type: 'token'
  value: string
}

export interface SseDoneEvent {
  type: 'done'
}

export interface SseErrorEvent {
  type: 'error'
  message: string
}

export interface SseToolCallEvent {
  type: 'tool_call'
  name: string
  args: Record<string, unknown>
}

export interface SseToolResultEvent {
  type: 'tool_result'
  name: string
  result: unknown
}

export interface SseSourcesEvent {
  type: 'sources'
  sources: Array<{
    source: string
    section: string
    similarity: number
  }>
}

export type SseEvent =
  | SseTokenEvent
  | SseDoneEvent
  | SseErrorEvent
  | SseToolCallEvent
  | SseToolResultEvent
  | SseSourcesEvent
