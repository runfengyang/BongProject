export function bytesFromBase64(value) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function base64FromBytes(bytes) {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

export function cleanFileError(failure) {
  return String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').slice(0, 300)
}

export function useOfficeStorage(projectId, file, fileName, options = {}) {
  const detail = { projectId, fileKey: String(options.fileKey || ''), paneKey: String(options.paneKey || 'main') }
  return {
    save: async bytes => {
      window.dispatchEvent(new CustomEvent('bp:workbench-file-saved', { detail: { ...detail, pending: true } }))
      await window.electronAPI.writeWorkbenchFile(projectId, { type: file.type, assetId: file.assetId, itemId: file.itemId }, base64FromBytes(bytes))
      window.dispatchEvent(new CustomEvent('bp:workbench-file-saved', { detail }))
      return { fileName }
    }
  }
}
