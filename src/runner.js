import { spawn } from 'node:child_process'

export class CommandError extends Error {
  constructor(command, exitCode, signal, stderr) {
    const detail = stderr.replace(/\s+/g, ' ').trim().slice(0, 400)
    super(detail ? `${command} failed (${exitCode ?? signal}): ${detail}` : `${command} failed (${exitCode ?? signal})`)
    this.name = 'CommandError'
    this.command = command
    this.exitCode = exitCode
    this.signal = signal
    this.stderr = stderr
  }
}

export function runCommand(command, args, { input, env = process.env, timeoutMs = 30000, maxBytes = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(reject, new Error(`${command} timed out after ${timeoutMs} ms`))
    }, timeoutMs)
    const append = (chunk, target) => {
      const text = chunk.toString('utf8')
      if (stdout.length + stderr.length + text.length > maxBytes) {
        child.kill('SIGKILL')
        finish(reject, new Error(`${command} returned too much output`))
        return
      }
      if (target === 'stdout') stdout += text
      else stderr += text
    }
    child.stdout.on('data', chunk => append(chunk, 'stdout'))
    child.stderr.on('data', chunk => append(chunk, 'stderr'))
    child.on('error', error => finish(reject, error))
    child.on('close', (code, signal) => {
      if (code === 0) finish(resolve, { stdout, stderr })
      else finish(reject, new CommandError(command, code, signal, stderr))
    })
    child.stdin.on('error', () => {})
    if (input != null) child.stdin.end(String(input))
    else child.stdin.end()
  })
}
