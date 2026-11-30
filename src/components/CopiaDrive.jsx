import { useEffect, useState } from 'react'
import {
  driveDisponible, ultimaCopia, copiaPendiente, posponerCopia, prepararGoogle, hacerCopiaDrive
} from '../utils/copiaDrive.js'

function useCopia() {
  const [estado, setEstado] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [ultima, setUltima] = useState(ultimaCopia())
  useEffect(() => { if (driveDisponible() && navigator.onLine) prepararGoogle().catch(() => {}) }, [])
  async function copiar() {
    setOcupado(true)
    try {
      const r = await hacerCopiaDrive(setEstado)
      setEstado(`✓ Copia guardada en tu Drive: ${r.jornadas} jornadas${r.fotos ? ` y ${r.fotos} fotos nuevas` : ''}.`)
      setUltima(ultimaCopia())
      return true
    } catch (err) {
      setEstado('⚠ ' + (err?.message || 'No se pudo hacer la copia'))
      return false
    } finally {
      setOcupado(false)
    }
  }
  return { estado, ocupado, ultima, copiar }
}

const fmt = ts => new Date(ts).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' })

export function TarjetaCopiaDrive() {
  const { estado, ocupado, ultima, copiar } = useCopia()
  if (!driveDisponible()) return null
  return (
    <div className="card">
      <h2>Copia semanal en Google Drive</h2>
      <p style={{ fontSize: 13, color: 'var(--ink-2)', marginBottom: 10 }}>
        Segunda copia, en tu propio Drive (carpeta «Caza Borges Blanques»): todas las
        jornadas y gastos, y las fotos nuevas. Te lo recordaremos cada semana.
        <br />Última copia: <b>{ultima ? fmt(ultima) : 'nunca'}</b>.
      </p>
      <button className="btn secundario" onClick={copiar} disabled={ocupado}>
        {ocupado ? 'Haciendo copia…' : 'Hacer copia ahora'}
      </button>
      {estado && <div className="aviso" style={{ marginTop: 10 }}>{estado}</div>}
    </div>
  )
}

export function AvisoCopiaSemanal() {
  const [visible, setVisible] = useState(copiaPendiente())
  const { estado, ocupado, ultima, copiar } = useCopia()
  if (!visible) return null
  return (
    <div className="aviso aviso-copia">
      {estado ? (
        <>
          {estado}{' '}
          {!ocupado && <button className="link-btn" onClick={() => setVisible(false)}>Cerrar</button>}
          {!ocupado && estado.startsWith('⚠') && (
            <>{' · '}<button className="link-btn" onClick={copiar}>Reintentar</button></>
          )}
        </>
      ) : (
        <>
          📦 {ultima ? `Hace más de una semana de tu última copia en Google Drive (${fmt(ultima)}).` : 'Aún no has hecho ninguna copia en tu Google Drive.'}{' '}
          <button className="link-btn" disabled={ocupado} onClick={copiar}>
            Hacer copia
          </button>
          {' · '}
          <button className="link-btn" onClick={() => { posponerCopia(); setVisible(false) }}>Mañana</button>
        </>
      )}
    </div>
  )
}
