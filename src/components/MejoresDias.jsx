import { useEffect, useState } from 'react'
import { db, cargarMapa } from '../db.js'
import { completarMeteo, coordsMeteo } from '../utils/meteo.js'
import { edadLunar } from '../utils/sol.js'

const MIN_N = 3 // con menos jornadas, un grupo no es concluyente

const cielo = m => (m.code <= 1 ? 'Despejado' : m.code <= 3 || m.code === 45 || m.code === 48 ? 'Nuboso / niebla' : 'Lluvia o llovizna')
const viento = m => (m.viento < 15 ? 'Calma (< 15 km/h)' : m.viento <= 25 ? 'Moderado (15–25)' : 'Fuerte (> 25)')
const luna = d => {
  const e = edadLunar(d)
  if (e < 3.7 || e >= 25.8) return 'Luna nueva'
  if (e < 11.1) return 'Creciente'
  if (e < 18.5) return 'Luna llena'
  return 'Menguante'
}
const SECTOR = { N: 'Norte', NE: 'Norte', NO: 'Norte', S: 'Sur', SE: 'Sur', SO: 'Sur', E: 'Este (levante)', O: 'Oeste (poniente)' }

function agrupar(js, clave, cuenta) {
  const g = new Map()
  for (const j of js) {
    const k = clave(j)
    if (!k) continue
    const v = g.get(k) || { k, n: 0, piezas: 0 }
    v.n++
    v.piezas += cuenta(j)
    g.set(k, v)
  }
  return [...g.values()].map(v => ({ ...v, media: v.piezas / v.n }))
}

export default function MejoresDias({ del, cuenta, etiqueta, todas }) {
  const [estado, setEstado] = useState('')

  // Completa una sola vez la meteo de las jornadas que no la tienen
  useEffect(() => {
    const faltan = (todas || []).filter(j => !j.meteo).length
    if (!faltan || !navigator.onLine) return
    let vivo = true
    ;(async () => {
      try {
        setEstado(`Descargando la meteo de ${faltan} jornadas…`)
        const meteo = await completarMeteo(todas, coordsMeteo(await cargarMapa()))
        await db.transaction('rw', db.jornadas, async () => {
          for (const j of todas) {
            if (!j.meteo && meteo[j.date]) await db.jornadas.update(j.id, { meteo: meteo[j.date] })
          }
        })
        if (vivo) setEstado('')
      } catch {
        if (vivo) setEstado('No se pudo descargar la meteo (¿sin conexión?). Se reintentará.')
      }
    })()
    return () => { vivo = false }
  }, [todas?.length, (todas || []).filter(j => !j.meteo).length])

  const conMeteo = del.filter(j => j.meteo)
  if (conMeteo.length < 5) {
    return (
      <div className="card">
        <h2>Mejores días según el tiempo</h2>
        <p className="nota-ef">{estado || 'Hacen falta al menos 5 jornadas con meteo en este período.'}</p>
      </div>
    )
  }

  const media = conMeteo.reduce((a, j) => a + cuenta(j), 0) / conMeteo.length
  // Terciles de temperatura máxima del propio período (fresco/templado/caluroso)
  const temps = conMeteo.map(j => j.meteo.tmax).sort((a, b) => a - b)
  const t1 = temps[Math.floor(temps.length / 3)]
  const t2 = temps[Math.floor((2 * temps.length) / 3)]
  const temp = j => (j.meteo.tmax < t1 ? `Fresco (< ${t1} °C)` : j.meteo.tmax < t2 ? `Templado (${t1}–${t2 - 1} °C)` : `Caluroso (≥ ${t2} °C)`)

  const factores = [
    { titulo: 'Cielo', grupos: agrupar(conMeteo, j => cielo(j.meteo), cuenta) },
    { titulo: 'Viento', grupos: agrupar(conMeteo, j => viento(j.meteo), cuenta) },
    { titulo: 'Dirección del viento', grupos: agrupar(conMeteo, j => SECTOR[j.meteo.rumbo], cuenta) },
    { titulo: 'Temperatura máxima', grupos: agrupar(conMeteo, temp, cuenta) },
    { titulo: 'Luna', grupos: agrupar(conMeteo, j => luna(j.date), cuenta) }
  ].map(f => ({ ...f, grupos: f.grupos.sort((a, b) => b.media - a.media) }))
    .filter(f => f.grupos.length > 1)

  const max = Math.max(...factores.flatMap(f => f.grupos.map(g => g.media)), 1)
  const destacados = factores
    .map(f => ({ f: f.titulo, g: f.grupos.find(g => g.n >= MIN_N) }))
    .filter(x => x.g && x.g.media > media * 1.15)

  return (
    <div className="card">
      <h2>Mejores días según el tiempo{etiqueta ? ` · ${etiqueta}` : ''}</h2>
      <p className="nota-ef" style={{ marginTop: 0 }}>
        Media de piezas por jornada según las condiciones del día, sobre {conMeteo.length} jornadas
        (media general: <b>{media.toFixed(1)}</b>).
      </p>
      {destacados.length > 0 && (
        <div className="aviso" style={{ marginBottom: 12 }}>
          Tus días más productivos: {destacados.map(d => `${d.f.toLowerCase()} ${d.g.k.toLowerCase()} (${d.g.media.toFixed(1)})`).join(' · ')} piezas/jornada.
        </div>
      )}
      {factores.map(f => (
        <div key={f.titulo} className="factor-meteo">
          <div className="especie-nombre">{f.titulo}</div>
          {f.grupos.map(g => {
            const dif = media ? Math.round((g.media / media - 1) * 100) : 0
            return (
              <div key={g.k} className={'bar-fila' + (g.n < MIN_N ? ' poco' : '')}>
                <span className="grupo">{g.k}</span>
                <div className="bar-pista">
                  <div className="bar-relleno" style={{ width: `${(g.media / max) * 100}%`, background: 'var(--series-1)' }} />
                </div>
                <span className="num">{g.media.toFixed(1)}</span>
                <span className={'dif ' + (dif > 0 ? 'up' : dif < 0 ? 'down' : '')}>
                  {g.n < MIN_N ? `${g.n} j.` : `${dif > 0 ? '+' : ''}${dif}%`}
                </span>
              </div>
            )
          })}
        </div>
      ))}
      <p className="nota-ef">
        En gris, grupos con menos de {MIN_N} jornadas (no concluyentes). Es una correlación con
        tu historial, no una predicción: el lugar, la compañía o el perro también cuentan.
        {estado && <><br />{estado}</>}
      </p>
    </div>
  )
}
