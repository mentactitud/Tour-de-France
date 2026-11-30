import { useEffect, useState } from 'react'
import { suscribirEstadoSync, contarPendientes, sincronizar } from '../utils/firestoreSync.js'

export function useEstadoSync() {
  const [estado, setEstado] = useState({ pendientes: 0, sincronizando: false, error: null })
  useEffect(() => {
    const quitar = suscribirEstadoSync(setEstado)
    contarPendientes()
    return quitar
  }, [])
  return estado
}

export function textoSync(e) {
  if (e.sincronizando) return 'Subiendo a la nube…'
  if (e.pendientes) return `${e.pendientes} cambio(s) pendiente(s) de subir${e.error ? ' · sin conexión' : ''}`
  return 'Todo guardado en la nube'
}

// Indicador compacto para la cabecera
export function IndicadorSync({ conSesion }) {
  const e = useEstadoSync()
  if (!conSesion) {
    return <span className="sync-pill aviso-local" title="Sin sesión: los datos solo están en este móvil">Solo en este móvil</span>
  }
  if (e.sincronizando) return <span className="sync-pill">☁ subiendo…</span>
  if (e.pendientes) {
    return (
      <button className="sync-pill pendiente" onClick={() => sincronizar()} title={textoSync(e)}>
        ☁ {e.pendientes} sin subir
      </button>
    )
  }
  return <span className="sync-pill ok" title="Todo guardado en la nube">☁ ✓</span>
}

// Aviso visible en modo local: lo registrado sin sesión no tiene copia
export function AvisoModoLocal({ onEntrar }) {
  const e = useEstadoSync()
  return (
    <div className="aviso-modo-local">
      <b>Modo local sin copia en la nube.</b> Lo que registres solo se guarda en este móvil
      {e.pendientes ? ` (${e.pendientes} cambio(s) sin copia)` : ''}: si se borran los datos
      del navegador o se desinstala la app, se pierde.{' '}
      <button className="link-btn" onClick={onEntrar}>Iniciar sesión</button>
    </div>
  )
}
