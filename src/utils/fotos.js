import { db } from '../db.js'

const MAX_LADO = 1600
const CALIDAD = 0.85

// Redimensiona una imagen a JPEG ≤1600px para no agotar el almacenamiento
export async function comprimirFoto(file, maxLado = MAX_LADO, calidad = CALIDAD) {
  const bmp = await createImageBitmap(file)
  const escala = Math.min(1, maxLado / Math.max(bmp.width, bmp.height))
  const w = Math.round(bmp.width * escala)
  const h = Math.round(bmp.height * escala)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', calidad))
  if (!blob) throw new Error('No se pudo procesar la foto')
  return blob
}

// Copia de la foto para la nube: un documento de Firestore admite como
// máximo 1 MB, así que se baja la resolución hasta que el JPEG en base64 quepa.
const LIMITE_B64 = 900_000
export async function fotoParaNube(blob) {
  for (const [lado, calidad] of [[1600, 0.8], [1280, 0.72], [1024, 0.65], [800, 0.55]]) {
    const b64 = await blobABase64(await comprimirFoto(blob, lado, calidad))
    if (b64.length < LIMITE_B64) return b64
  }
  throw new Error('Foto demasiado grande para la copia en la nube')
}

function blobABase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result).split(',')[1])
    r.onerror = () => rej(r.error)
    r.readAsDataURL(blob)
  })
}

export function base64ABlob(b64) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: 'image/jpeg' })
}

export async function guardarFotos(jornadaId, blobs) {
  await db.fotos.bulkAdd(blobs.map(blob => ({ jornadaId, blob, ts: Date.now() })))
}

export function archivoDeFoto(foto, fecha, i) {
  return new File([foto.blob], `caza-${fecha}-${i + 1}.jpg`, { type: 'image/jpeg' })
}

// Hoja de compartir de Android (permite mandar a Drive). Fallback: descarga.
export async function compartirFotos(fotos, fecha) {
  const files = fotos.map((f, i) => archivoDeFoto(f, fecha, i))
  if (navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files, title: `Caza ${fecha}` })
      return true
    } catch (e) {
      if (e.name === 'AbortError') return true // el usuario cerró la hoja
    }
  }
  for (const file of files) {
    const url = URL.createObjectURL(file)
    const a = document.createElement('a')
    a.href = url
    a.download = file.name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  return false
}
