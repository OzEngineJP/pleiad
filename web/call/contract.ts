// 実行時の依存は持たず、ホストで検査する形から画面の型を得る。
import type { z } from 'zod'
import type * as contract from '../../core/call/contract.mjs'

export type RoomRef = z.infer<typeof contract.RoomRef>
export type R = z.infer<typeof contract.R>
export type C = z.infer<typeof contract.C>
export type Guest = z.infer<typeof contract.Guest>
export type GuestSnapshot = z.infer<typeof contract.GuestSnapshot>
export type Row = z.infer<typeof contract.Row>
export type Transcription = z.infer<typeof contract.Transcription>
export type Ring = z.infer<typeof contract.Ring>
export type Notice = z.infer<typeof contract.Notice>
export type Missed = z.infer<typeof contract.Missed>
export type CallEvent = z.infer<typeof contract.CallEvent>
export type VoiceHello = z.infer<typeof contract.VoiceHello>
export type PageChunk = z.infer<typeof contract.PageChunk>
export type View = z.infer<typeof contract.View>
export type Action = z.infer<typeof contract.Action>
export type Change = z.infer<typeof contract.Change>
export type Delivery = z.infer<typeof contract.Delivery>
export type DeviceNotice = z.infer<typeof contract.DeviceNotice>
export type NotificationAction = z.infer<typeof contract.NotificationAction>
export type CallErrorCode = z.infer<typeof contract.CALL_ERRORS>
type Shapes<T> = { [K in keyof T]: z.infer<T[K]> }
export type CallInputs = Shapes<typeof contract.inputs>
export type CallOutputs = Shapes<typeof contract.outputs>
export type CallWindows = Shapes<typeof contract.windows>
export type CallOp = keyof CallInputs
export type CallInput<K extends CallOp> = CallInputs[K]
export type CallOutput<K extends CallOp> = CallOutputs[K]
export type Result = CallWindows['callWindow.result']
export type Chat = { channelId: string, threadId: string | null }
type Session = { room: RoomRef, callId: string }
type Uid = string | null
type Write = void | Promise<void>
type Published<T> = { callId: string, row: T }
export type FinalRow = Row & { phase: 'final' }
export type HumanFinal = FinalRow & { speaker: { kind: 'person' } }

export interface CallPorts {
  onChange(change: Change): Write
  begin(args: Session & { startedAt: number, workspaceId: string | null }): Promise<{ startId: string, chat: Chat }>
  ringForStart(args: Session & { fromUid: Uid, startId: string }): Write
  cancelAll(callId: string): Write
  flush(callId: string): Write
  finish(args: { callId: string, endedAt: number, people: Uid[] }): Write
  publishRow(args: Published<Row>): Write
  appendFinal(args: Published<FinalRow>): Write
  onHumanFinal(args: Published<HumanFinal>): Write
  deliver(args: Delivery): Write
  subscribe(onView: (view: View) => void): () => void
  dispatch(action: Action): Promise<Result>
}
export type CallController = Pick<CallPorts, 'subscribe' | 'dispatch'>
