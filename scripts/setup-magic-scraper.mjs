import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { ensureMagicScraperEnv, MAGIC_SCRAPER_REF } = require('../electron/services/magic-scraper-service')

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const defaultUserData = process.env.BONGPROJECT_USER_DATA
  || path.join(process.env.HOME || '', 'Library', 'Application Support', 'BongProject')

const argDir = process.argv.find(arg => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length)
const userData = path.resolve(argDir || defaultUserData)
const result = ensureMagicScraperEnv({ userData })
console.log(`magic-scraper (${MAGIC_SCRAPER_REF.slice(0, 12)}) ready: ${result?.command?.[0]} (data: ${userData})`)
