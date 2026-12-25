// Where plain `docker compose up` publishes Cubex. Whoever opens a new install first chooses its password, and a port
// Docker publishes skips the host's firewall, so the default is this computer only; CUBEX_HOST opens it.
// docker-compose.yaml publishes nothing: Coolify deploys that file alone and routes a domain to it.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
// A compose file without its comments, its ${NAME:-default} filled in from env.
const compose = (file: string, env: Record<string, string> = {}) => read(file).split('\n')
  .filter(line => !line.trim().startsWith('#')).join('\n')
  .replace(/\$\{(\w+):-([^}]*)\}/g, (_, name: string, fallback: string) => env[name] || fallback)
const ports = (text: string) => {
  const [, after] = text.split(/^ +ports:\n/m)
  return after ? [...after.matchAll(/^ +- "?([^"\n]+)"?$/gm)].map(m => m[1]) : []
}

assert.deepEqual(ports(compose('docker-compose.override.yaml')), ['127.0.0.1:3002:3002'])
assert.deepEqual(ports(compose('docker-compose.override.yaml', { CUBEX_HOST: '0.0.0.0' })), ['0.0.0.0:3002:3002'])
assert.equal(compose('docker-compose.override.yaml').match(/^\s*"?(ports|network_mode)"?\s*:/gm)?.length, 1)
console.log('ok   published on this computer only, unless CUBEX_HOST says otherwise')

assert.doesNotMatch(compose('docker-compose.yaml'), /^\s*"?(ports|network_mode)"?\s*:/m)
console.log('ok   docker-compose.yaml publishes no port')

for (const doc of ['docs/other-ways-to-run.md', 'docs/self-hosting.md']) assert.match(read(doc), /CUBEX_HOST/, doc)
console.log('ok   both guides name CUBEX_HOST')
