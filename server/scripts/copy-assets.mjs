// Non-TS assets under src/ that the build must carry into dist/.
import { cpSync, existsSync } from 'node:fs'
for (const f of ['chat/prompt.md']) if (existsSync(`src/${f}`)) cpSync(`src/${f}`, `dist/${f}`)
