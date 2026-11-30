// Sincronización con Cloud Firestore.
//
// Reglas que evitan perder datos:
//  · Toda jornada o gasto que se crea o modifica en el móvil queda marcado como
//    pendiente (syncedToCloud: false) mediante hooks de Dexie, venga de donde
//    venga (registro, edición, meteo, importaciones…), y se sube a la nube a
//    los pocos segundos. Si no hay cobertura se reintenta al recuperarla, al
//    volver a abrir la app y cada pocos minutos.
//  · Las fotos también se suben (copia reducida, ≤1 MB por documento).
//  · Lo que llega de la nube nunca pisa un cambio local que aún no se ha subido.
//  · Los borrados se apuntan en una cola y se aplican en la nube cuando se puede.
//  · Cerrar sesión no borra nada que no esté ya en la nube.
import { auth, dbFirestore, doc, setDoc, getDoc, deleteDoc, collection, onSnapshot } from '../firebase.js'
import { db } from '../db.js'
import { fotoParaNube, base64ABlob } from './fotos.js'

export const claveJornada = j => `${j.date}_${j.period}`
export const claveGasto = g => `gasto_${g.fecha}_${(g.concepto || '').replace(/\s+/g, '_')}`

// ── Estado visible en la interfaz ───────────────────────────────────────────
let estado = { pendientes: 0, sincronizando: false, error: null, ultima: null }
const oyentes = new Set()
export function suscribirEstadoSync(fn) {
  oyentes.add(fn)
  fn(estado)
  return () => oyentes.delete(fn)
}
function setEstado(cambios) {
  estado = { ...estado, ...cambios }
  oyentes.forEach(fn => fn(estado))
}

// ── Cola de borrados pendientes (sobrevive a cierres de la app) ─────────────
const CLAVE_COLA = 'caza.borradosPendientes'
function leerCola() {
  try { return JSON.parse(localStorage.getItem(CLAVE_COLA)) || [] } catch { return [] }
}
function guardarCola(cola) {
  localStorage.setItem(CLAVE_COLA, JSON.stringify(cola))
}
function encolarBorrado(coleccion, id) {
  const cola = leerCola()
  if (!cola.some(b => b.coleccion === coleccion && b.id === id)) {
    cola.push({ coleccion, id })
    guardarCola(cola)
  }
}
function borradoPendiente(coleccion, id) {
  return leerCola().some(b => b.coleccion === coleccion && b.id === id)
}

// ── Marcado automático de cambios locales ───────────────────────────────────
// Los cambios que vienen de la propia sincronización llevan syncedToCloud
// explícito; cualquier otro cambio deja el registro pendiente de subir.
function vigilar(tabla, clave, coleccion) {
  db[tabla].hook('creating', (_pk, obj) => {
    if (obj.syncedToCloud === undefined) {
      obj.syncedToCloud = false
      programarSync()
    }
  })
  db[tabla].hook('updating', (mods, _pk, obj) => {
    if ('syncedToCloud' in mods) return
    // Si cambia la fecha/período (o fecha/concepto), el documento antiguo
    // de la nube debe desaparecer para no duplicar la jornada.
    if (obj.syncedToCloud === true) {
      const antes = clave(obj)
      if (clave({ ...obj, ...mods }) !== antes) encolarBorrado(coleccion, antes)
    }
    programarSync()
    return { syncedToCloud: false }
  })
}
vigilar('jornadas', claveJornada, 'jornadas')
vigilar('gastos', claveGasto, 'gastos')

// Firestore no admite listas dentro de listas: el track GPS [[lat,lng],…]
// viaja como texto y se reconstruye al bajarlo.
function paraNube(obj, uid, extra = {}) {
  const { id, syncedToCloud, idFirestore, track, fotos, ...resto } = obj
  const datos = { ...resto, ...extra, userId: uid, actualizado: Date.now() }
  if (Array.isArray(track) && track.length) datos.trackJson = JSON.stringify(track)
  for (const k of Object.keys(datos)) if (datos[k] === undefined) delete datos[k]
  return datos
}
function desdeNube(data) {
  const { id, idFirestore, userId, trackJson, actualizado, fotos, ...resto } = data
  if (trackJson) {
    try { resto.track = JSON.parse(trackJson) } catch { /* track dañado: se ignora */ }
  }
  return resto
}

// Una escritura sin cobertura no termina nunca: se corta a los 20 s para no
// bloquear la cola (Firestore la sigue guardando y la envía al volver la red).
function conTiempo(promesa, ms = 20_000) {
  return Promise.race([
    promesa,
    new Promise((_, rej) => setTimeout(() => rej(new Error('Sin conexión con la nube')), ms))
  ])
}

const refDoc = (uid, coleccion, id) => doc(dbFirestore, 'users', uid, coleccion, id)

// ── Subida ──────────────────────────────────────────────────────────────────
async function procesarBorrados(uid) {
  for (const b of leerCola()) {
    await conTiempo(deleteDoc(refDoc(uid, b.coleccion, b.id)))
    guardarCola(leerCola().filter(x => !(x.coleccion === b.coleccion && x.id === b.id)))
  }
}

async function subirTabla(uid, tabla, clave, coleccion, extra = async () => ({})) {
  const pendientes = await db[tabla].filter(r => r.syncedToCloud !== true).toArray()
  for (const r of pendientes) {
    await conTiempo(setDoc(refDoc(uid, coleccion, clave(r)), paraNube(r, uid, await extra(r))))
    // Solo se marca como subido si nadie lo ha vuelto a modificar mientras tanto
    await db.transaction('rw', db[tabla], async () => {
      const actual = await db[tabla].get(r.id)
      if (actual && JSON.stringify({ ...actual, syncedToCloud: 0 }) === JSON.stringify({ ...r, syncedToCloud: 0 })) {
        await db[tabla].update(r.id, { syncedToCloud: true })
      }
    })
  }
}

// Cada jornada lleva en la nube la lista de sus fotos (ids); así otro móvil
// solo descarga las que le faltan, en vez de bajarse todas cada vez.
const idsFotos = async j => ({
  fotos: (await db.fotos.where('jornadaId').equals(j.id).toArray()).filter(f => f.cloudId).map(f => f.cloudId)
})

async function subirFotos(uid) {
  const fotos = await db.fotos.filter(f => !f.cloudId).toArray()
  for (const f of fotos) {
    const j = await db.jornadas.get(f.jornadaId)
    if (!j) continue // foto huérfana: se conserva en el móvil, pero no se sube
    const clave = claveJornada(j)
    const cloudId = `${clave}_${f.ts || Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const data = await fotoParaNube(f.blob)
    await conTiempo(setDoc(refDoc(uid, 'fotos', cloudId), { jornada: clave, ts: f.ts || Date.now(), data }))
    await db.fotos.update(f.id, { cloudId })
    // La jornada debe volver a subirse con la lista de fotos actualizada
    await db.jornadas.update(j.id, { syncedToCloud: false })
  }
}

let enCurso = null
let repetir = false
let temporizador = null

export function programarSync(ms = 1500) {
  clearTimeout(temporizador)
  temporizador = setTimeout(() => { sincronizar() }, ms)
}

export async function sincronizar() {
  const uid = auth.currentUser?.uid
  if (!uid) { await contarPendientes(); return }
  if (enCurso) { repetir = true; return enCurso }
  enCurso = (async () => {
    setEstado({ sincronizando: true })
    try {
      await procesarBorrados(uid)
      await subirFotos(uid)
      await subirTabla(uid, 'jornadas', claveJornada, 'jornadas', idsFotos)
      await subirTabla(uid, 'gastos', claveGasto, 'gastos')
      await bajarFotosQueFaltan(uid)
      setEstado({ error: null, ultima: Date.now() })
    } catch (err) {
      console.error('Sincronización con la nube:', err)
      setEstado({ error: err.message || 'Error al sincronizar' })
    } finally {
      enCurso = null
      setEstado({ sincronizando: false })
      await contarPendientes()
      if (repetir) { repetir = false; programarSync(500) }
    }
  })()
  return enCurso
}

export async function contarPendientes() {
  const [j, g, sinSubir, ids] = await Promise.all([
    db.jornadas.filter(r => r.syncedToCloud !== true).count(),
    db.gastos.filter(r => r.syncedToCloud !== true).count(),
    db.fotos.filter(r => !r.cloudId).toArray(),
    db.jornadas.toCollection().primaryKeys()
  ])
  // Las fotos huérfanas (de jornadas que ya no existen) no cuentan: no se
  // pueden subir, pero tampoco se borran nunca al cerrar sesión.
  const existentes = new Set(ids)
  const f = sinSubir.filter(r => existentes.has(r.jornadaId)).length
  const pendientes = { jornadas: j, gastos: g, fotos: f, borrados: leerCola().length }
  const total = j + g + f + pendientes.borrados
  setEstado({ pendientes: total, detalle: pendientes })
  return pendientes
}

// ── Bajada (tiempo real) ────────────────────────────────────────────────────
let desuscribir = []
let currentSyncUid = null
let fotosNube = new Map() // clave de jornada → ids de sus fotos en la nube

function pararListeners() {
  desuscribir.forEach(fn => fn())
  desuscribir = []
  fotosNube = new Map()
}

async function aplicarCambios(tabla, coleccion, buscar, cambios) {
  await db.transaction('rw', db[tabla], async () => {
    for (const c of cambios) {
      if (borradoPendiente(coleccion, c.doc.id)) continue
      const datos = desdeNube(c.doc.data())
      const existente = await buscar(datos)
      if (c.type === 'removed') {
        // Borrado en otro dispositivo; si aquí hay cambios sin subir, se respetan
        if (existente && existente.syncedToCloud === true) await db[tabla].delete(existente.id)
        continue
      }
      if (existente) {
        if (existente.syncedToCloud !== true) continue // cambio local pendiente: manda el móvil
        await db[tabla].update(existente.id, { ...datos, syncedToCloud: true })
      } else {
        await db[tabla].add({ ...datos, syncedToCloud: true })
      }
    }
  })
}

const buscarJornada = d => db.jornadas.where('date').equals(d.date).and(j => j.period === d.period).first()
const buscarGasto = d => db.gastos.where('fecha').equals(d.fecha).and(g => (g.concepto || '') === (d.concepto || '')).first()

// Descarga las fotos que la nube tiene y este móvil no, y quita las que se
// borraron en otro dispositivo (solo si la jornada local no tiene cambios
// pendientes, para no tocar lo que aún no se ha subido).
let bajandoFotos = false
async function bajarFotosQueFaltan(uid) {
  if (bajandoFotos || !fotosNube.size) return
  bajandoFotos = true
  try {
    for (const [clave, ids] of [...fotosNube]) {
      const [date, ...resto] = clave.split('_')
      const j = await buscarJornada({ date, period: resto.join('_') })
      if (!j || j.syncedToCloud !== true) continue
      const locales = await db.fotos.where('jornadaId').equals(j.id).toArray()
      const tengo = new Set(locales.map(f => f.cloudId).filter(Boolean))
      for (const id of ids) {
        if (tengo.has(id) || borradoPendiente('fotos', id)) continue
        const snap = await conTiempo(getDoc(refDoc(uid, 'fotos', id)))
        if (!snap.exists()) continue
        const d = snap.data()
        await db.fotos.add({ jornadaId: j.id, cloudId: id, ts: d.ts, blob: base64ABlob(d.data) })
      }
      const enNube = new Set(ids)
      for (const f of locales) {
        if (f.cloudId && !enNube.has(f.cloudId)) await db.fotos.delete(f.id)
      }
      fotosNube.delete(clave)
    }
  } catch (err) {
    console.error('Descarga de fotos:', err)
  } finally {
    bajandoFotos = false
  }
}

export async function initFirestoreSync(uid) {
  pararListeners()
  if (!uid) { currentSyncUid = null; return }

  // Cambio de cuenta sin cerrar sesión (no debería ocurrir): no se mezclan datos,
  // pero solo se limpia si todo lo local ya está a salvo en la nube.
  if (currentSyncUid && currentSyncUid !== uid) {
    const p = await contarPendientes()
    if (!p.jornadas && !p.gastos && !p.fotos) await limpiarLocal()
  }
  currentSyncUid = uid

  const err = e => console.error('Escucha de Firestore:', e)
  desuscribir.push(onSnapshot(collection(dbFirestore, 'users', uid, 'jornadas'), async snap => {
    const cambios = snap.docChanges()
    await aplicarCambios('jornadas', 'jornadas', buscarJornada, cambios)
    for (const c of cambios) {
      const fotos = c.type !== 'removed' && c.doc.data().fotos
      if (Array.isArray(fotos)) fotosNube.set(c.doc.id, fotos)
    }
    await bajarFotosQueFaltan(uid)
  }, err))
  desuscribir.push(onSnapshot(collection(dbFirestore, 'users', uid, 'gastos'), snap =>
    aplicarCambios('gastos', 'gastos', buscarGasto, snap.docChanges()), err))

  // Subir lo que se registró sin sesión o sin cobertura
  sincronizar()
}

// ── Acciones con borrado (para que también se borre en la nube) ─────────────
export async function borrarJornada(j) {
  const fotos = await db.fotos.where('jornadaId').equals(j.id).toArray()
  if (j.syncedToCloud === true || auth.currentUser) encolarBorrado('jornadas', claveJornada(j))
  fotos.filter(f => f.cloudId).forEach(f => encolarBorrado('fotos', f.cloudId))
  await db.transaction('rw', db.jornadas, db.fotos, async () => {
    await db.fotos.where('jornadaId').equals(j.id).delete()
    await db.jornadas.delete(j.id)
  })
  programarSync(300)
}

export async function borrarFoto(id) {
  const f = await db.fotos.get(id)
  if (f?.cloudId) {
    encolarBorrado('fotos', f.cloudId)
    // la jornada vuelve a subirse sin esa foto en su lista
    if (await db.jornadas.get(f.jornadaId)) await db.jornadas.update(f.jornadaId, { syncedToCloud: false })
  }
  await db.fotos.delete(id)
  programarSync(300)
}

export async function borrarGasto(g) {
  encolarBorrado('gastos', claveGasto(g))
  await db.gastos.delete(g.id)
  programarSync(300)
}

// ── Cierre de sesión seguro ─────────────────────────────────────────────────
// Devuelve lo que queda sin subir; si queda algo, NO se borra nada.
export async function prepararCierreSesion() {
  await sincronizar()
  const p = await contarPendientes()
  return p.jornadas + p.gastos + p.fotos + p.borrados
}

async function limpiarLocal() {
  await db.transaction('rw', db.jornadas, db.gastos, db.fotos, async () => {
    await db.jornadas.clear()
    await db.gastos.clear()
    // Solo las fotos que ya están en la nube; las demás se quedan en el móvil
    // (se pueden sacar con «Exportar fotos»).
    await db.fotos.filter(f => !!f.cloudId).delete()
  })
  guardarCola([])
}

export async function clearUserLocalData() {
  pararListeners()
  currentSyncUid = null
  await limpiarLocal()
  await contarPendientes()
}

// Compatibilidad con el botón «Forzar sincronización»: sube TODO de nuevo
export async function pushLocalToCloud(uid) {
  if (!uid) return
  await db.jornadas.toCollection().modify({ syncedToCloud: false })
  await db.gastos.toCollection().modify({ syncedToCloud: false })
  await sincronizar()
}

// ── Reintentos automáticos ──────────────────────────────────────────────────
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => programarSync(500))
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') programarSync(1000)
  })
  setInterval(() => { if (estado.pendientes) sincronizar() }, 5 * 60_000)
}
