const { parentPort, workerData } = require('node:worker_threads')
const Database = require('better-sqlite3')
const assetQuery = require('../shared/asset-query.mjs')
const { searchAssetsWithDb } = require('./asset-search')

let db = null

function connection() {
  if (db) return db
  db = new Database(workerData.dbPath, { readonly: true, fileMustExist: true, timeout: 5000 })
  db.pragma('query_only = ON')
  return db
}

parentPort.on('message', message => {
  const id = Number(message?.id) || 0
  if (!id) return
  try {
    const parsed = assetQuery.parseAssetQuery(String(message.query || ''))
    const result = searchAssetsWithDb(connection(), Number(message.projectId), parsed, message.options || {})
    parentPort.postMessage({ id, ok: true, result })
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: String(error?.message || error) })
  }
})
