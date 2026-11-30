// Copia de seguridad semanal en el Google Drive del usuario.
//
// Es una segunda copia, independiente de Firebase y en una cuenta suya:
//   Mi unidad / Caza Borges Blanques / Copias / copia-AAAA-MM-DD.json
//   Mi unidad / Caza Borges Blanques / Fotos / AAAA-MM-DD / caza-AAAA-MM-DD-N.jpg
// Las fotos se suben una sola vez (incremental); el JSON, completo cada vez.
// Permiso «drive.file»: la app solo ve y toca los archivos que ella misma crea.
import { db } from '../db.js'

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const RAIZ = 'Caza Borges Blanques'
const SEMANA = 7 * 24 * 3600 * 1000

const K_ULTIMA = 'caza.drive.ultima'
const K_CARPETAS = 'caza.drive.carpetas'
const K_FOTOS = 'caza.drive.fotosSubidas'
const K_POSPUESTA = 'caza.drive.pospuesta'

const leer = (k, def) => { try { return JSON.parse(localStorage.getItem(k)) ?? def } catch { return def } }
const guardar = (k, v) => localStorage.setItem(k, JSON.stringify(v))

export const driveDisponible = () => !!CLIENT_ID
export const ultimaCopia = () => leer(K_ULTIMA, null)
export function copiaPendiente() {
  if (!CLIENT_ID) return false
  const u = ultimaCopia()
  const pospuesta = leer(K_POSPUESTA, 0)
  return (!u || Date.now() - u > SEMANA) && Date.now() > pospuesta
}
export function posponerCopia() {
  guardar(K_POSPUESTA, Date.now() + 24 * 3600 * 1000)
}

// ── Inicio de sesión con Google (Google Identity Services) ──────────────────
let gis = null
export function prepararGoogle() {
  if (!CLIENT_ID) return Promise.reject(new Error('Copia en Drive no configurada'))
  if (!gis) {
    gis = new Promise((res, rej) => {
      if (window.google?.accounts?.oauth2) return res()
      const s = document.createElement('script')
      s.src = 'https://accounts.google.com/gsi/client'
      s.async = true
      s.onload = () => res()
      s.onerror = () => { gis = null; rej(new Error('No se pudo cargar Google (¿sin conexión?)')) }
      document.head.appendChild(s)
    })
  }
  return gis
}

let token = null
let caduca = 0
async function obtenerToken() {
  if (token && Date.now() < caduca - 60_000) return token
  await prepararGoogle()
  return new Promise((res, rej) => {
    const cliente = window.google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE,
      callback: r => {
        if (r.error) return rej(new Error(r.error_description || r.error))
        token = r.access_token
        caduca = Date.now() + (r.expires_in || 3600) * 1000
        res(token)
      },
      error_callback: e => rej(new Error(e?.type === 'popup_closed' ? 'Se cerró la ventana de Google' : 'No se pudo iniciar sesión con Google'))
    })
    cliente.requestAccessToken({ prompt: '' })
  })
}

// ── API de Drive ────────────────────────────────────────────────────────────
async function api(url, opciones = {}) {
  const r = await fetch(url, {
    ...opciones,
    headers: { ...(opciones.headers || {}), Authorization: `Bearer ${await obtenerToken()}` }
  })
  if (r.status === 401) { token = null; throw new Error('La sesión de Google ha caducado, vuelve a intentarlo') }
  if (!r.ok) throw new Error(`Google Drive respondió ${r.status}`)
  return r.json()
}

async function existe(id) {
  try {
    const f = await api(`https://www.googleapis.com/drive/v3/files/${id}?fields=id,trashed`)
    return !f.trashed
  } catch { return false }
}

async function carpeta(nombre, padre, claveCache) {
  const cache = leer(K_CARPETAS, {})
  if (cache[claveCache] && await existe(cache[claveCache])) return cache[claveCache]
  const q = encodeURIComponent(
    `name='${nombre.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false and '${padre}' in parents`
  )
  const { files } = await api(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`)
  const id = files?.[0]?.id || (await api('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: nombre, mimeType: 'application/vnd.google-apps.folder', parents: [padre] })
  })).id
  guardar(K_CARPETAS, { ...leer(K_CARPETAS, {}), [claveCache]: id })
  return id
}

async function subir(nombre, blob, padre) {
  const form = new FormData()
  form.append('metadata', new Blob([JSON.stringify({ name: nombre, parents: [padre] })], { type: 'application/json' }))
  form.append('file', blob)
  return api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST',
    body: form
  })
}

// ── Copia ───────────────────────────────────────────────────────────────────
const hoyISO = () => new Date().toISOString().slice(0, 10)

export async function hacerCopiaDrive(progreso = () => {}) {
  progreso('Conectando con Google Drive…')
  await obtenerToken()
  const raiz = await carpeta(RAIZ, 'root', 'raiz')
  const dirCopias = await carpeta('Copias', raiz, 'copias')
  const dirFotos = await carpeta('Fotos', raiz, 'fotos')

  progreso('Subiendo jornadas y gastos…')
  const [jornadas, gastos, coto, vedas] = await Promise.all([
    db.jornadas.orderBy('date').toArray(),
    db.gastos.orderBy('fecha').toArray(),
    db.mapa.get('coto'),
    db.mapa.get('vedas')
  ])
  const datos = {
    version: 2,
    creada: new Date().toISOString(),
    jornadas: jornadas.map(({ syncedToCloud, ...j }) => j),
    gastos: gastos.map(({ syncedToCloud, ...g }) => g),
    mapa: coto || null,
    vedas: vedas?.fechas || null
  }
  await subir(`copia-${hoyISO()}.json`, new Blob([JSON.stringify(datos, null, 1)], { type: 'application/json' }), dirCopias)

  // Fotos nuevas desde la última copia
  const fechaDe = new Map(jornadas.map(j => [j.id, j.date]))
  const subidas = new Set(leer(K_FOTOS, []))
  const fotos = (await db.fotos.toArray()).filter(f => fechaDe.has(f.jornadaId))
  const clave = f => f.cloudId || `local-${f.id}`
  const nuevas = fotos.filter(f => !subidas.has(clave(f)))
  const contador = {}
  for (const f of fotos) {
    const fecha = fechaDe.get(f.jornadaId)
    contador[fecha] = (contador[fecha] || 0) + 1
    f._nombre = `caza-${fecha}-${contador[fecha]}.jpg`
  }
  let n = 0
  for (const f of nuevas) {
    n++
    progreso(`Subiendo fotos ${n} de ${nuevas.length}…`)
    const fecha = fechaDe.get(f.jornadaId)
    const dir = await carpeta(fecha, dirFotos, `fotos/${fecha}`)
    await subir(f._nombre, f.blob, dir)
    subidas.add(clave(f))
    guardar(K_FOTOS, [...subidas])
  }

  guardar(K_ULTIMA, Date.now())
  return { jornadas: jornadas.length, fotos: nuevas.length }
}
