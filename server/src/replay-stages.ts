import type { App } from './context.js'

/** The later stages a replay runs on demand (gather in M2, write in M3). */
export async function replayStages(_app: App, _opts: { gather: boolean; write: number }): Promise<void> {}
