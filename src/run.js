import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

export async function run(file, args, timeout = 45000) {
  return (await execute(file, args, { timeout, maxBuffer: 8 * 1024 * 1024 })).stdout
}
