import { totalPiezas } from '../db.js'
import { anoCinegetico } from '../data/especies.js'
import { EUR } from '../data/gastos.js'

const f1 = n => (n == null || !isFinite(n) ? '—' : n.toLocaleString('es-ES', { maximumFractionDigits: 1, minimumFractionDigits: 1 }))
const f0 = n => (n == null || !isFinite(n) ? '—' : Math.round(n).toLocaleString('es-ES'))
const pct = n => (n == null || !isFinite(n) ? '—' : `${Math.round(n * 100)} %`)

// Cada ratio se calcula SOLO con las jornadas que tienen ese dato apuntado
// (p. ej. piezas/km con las jornadas que tienen km), para no falsearlo.
function metricas(js, cuenta) {
  const sum = (arr, f) => arr.reduce((a, j) => a + f(j), 0)
  const piezas = sum(js, cuenta)
  const conKm = js.filter(j => j.km > 0)
  const conDur = js.filter(j => j.duracion > 0)
  const conCart = js.filter(j => j.cartuchos > 0)
  const km = sum(conKm, j => j.km)
  const horas = sum(conDur, j => j.duracion) / 60
  const cart = sum(conCart, j => j.cartuchos)
  // puntería: sobre el total de piezas de esas jornadas (todas las especies)
  const piezasCart = sum(conCart, totalPiezas)
  return {
    jornadas: js.length,
    piezas,
    porJornada: js.length ? piezas / js.length : null,
    km: conKm.length ? km : null,
    porKm: km ? sum(conKm, cuenta) / km : null,
    horas: conDur.length ? horas : null,
    porHora: horas ? sum(conDur, cuenta) / horas : null,
    cartuchos: conCart.length ? cart : null,
    cartPorPieza: piezasCart ? cart / piezasCart : null,
    acierto: cart ? piezasCart / cart : null,
    nKm: conKm.length,
    nCart: conCart.length
  }
}

const FILAS = [
  { k: 'jornadas', label: 'Jornadas', fmt: f0 },
  { k: 'piezas', label: 'Piezas', fmt: f0 },
  { k: 'porJornada', label: 'Piezas / jornada', fmt: f1, mejor: 'alto' },
  { k: 'km', label: 'Km andados', fmt: f0 },
  { k: 'porKm', label: 'Piezas / km', fmt: f1, mejor: 'alto' },
  { k: 'horas', label: 'Horas de caza', fmt: f1 },
  { k: 'porHora', label: 'Piezas / hora', fmt: f1, mejor: 'alto' },
  { k: 'cartuchos', label: 'Cartuchos', fmt: f0 },
  { k: 'cartPorPieza', label: 'Cartuchos / pieza', fmt: f1, mejor: 'bajo' },
  { k: 'acierto', label: 'Acierto (piezas/disparo)', fmt: pct, mejor: 'alto' }
]

export function PanelEficiencia({ del, seasons, cuenta, etiqueta }) {
  const cols = seasons.map(s => ({ s, m: metricas(del.filter(j => j.season === s), cuenta) }))
  // Solo filas con datos en alguna temporada
  const filas = FILAS.filter(f => cols.some(c => c.m[f.k] != null && c.m[f.k] !== 0))
  const actual = cols[cols.length - 1]

  return (
    <div className="card">
      <h2>Eficiencia por temporada{etiqueta ? ` · ${etiqueta}` : ''}</h2>
      <div className="tabla-scroll">
        <table className="tabla-ef">
          <thead>
            <tr>
              <th></th>
              {cols.map(c => <th key={c.s}>{c.s}</th>)}
            </tr>
          </thead>
          <tbody>
            {filas.map(f => {
              const vals = cols.map(c => c.m[f.k]).filter(v => v != null)
              const top = f.mejor === 'alto' ? Math.max(...vals) : f.mejor === 'bajo' ? Math.min(...vals) : null
              return (
                <tr key={f.k}>
                  <td className="metrica">{f.label}</td>
                  {cols.map(c => {
                    const v = c.m[f.k]
                    const destaca = top != null && vals.length > 1 && v === top
                    return <td key={c.s} className={destaca ? 'mejor' : ''}>{f.fmt(v)}</td>
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="nota-ef">
        En verde, la mejor temporada en cada ratio. Los ratios usan solo las jornadas con
        ese dato apuntado
        {actual && actual.m.jornadas
          ? ` (en ${actual.s}: km en ${actual.m.nKm} de ${actual.m.jornadas}, cartuchos en ${actual.m.nCart} de ${actual.m.jornadas})`
          : ''}.
        {!cols.some(c => c.m.horas) && ' Las horas aparecerán cuando uses el GPS o importes el GPX del reloj.'}
      </p>
    </div>
  )
}

// Coste por año cinegético (todas las modalidades: los gastos no van por período)
export function PanelCoste({ jornadas, gastos }) {
  const anos = [...new Set((gastos || []).map(g => anoCinegetico(g.fecha)))].sort().slice(-4)
  if (!anos.length) return null
  const filas = anos.map(a => {
    const js = jornadas.filter(j => anoCinegetico(j.date) === a)
    const gasto = gastos.filter(g => anoCinegetico(g.fecha) === a).reduce((s, g) => s + g.importe, 0)
    const piezas = js.reduce((s, j) => s + totalPiezas(j), 0)
    const municion = gastos
      .filter(g => anoCinegetico(g.fecha) === a && g.categoria === 'Munición')
      .reduce((s, g) => s + g.importe, 0)
    const cart = js.reduce((s, j) => s + (j.cartuchos || 0), 0)
    return { a, gasto, jornadas: js.length, piezas, municion, cart }
  })
  return (
    <div className="card">
      <h2>Coste de la afición · año cinegético</h2>
      <div className="tabla-scroll">
        <table className="tabla-ef">
          <thead>
            <tr><th></th>{filas.map(f => <th key={f.a}>{f.a}</th>)}</tr>
          </thead>
          <tbody>
            <tr><td className="metrica">Gasto total</td>{filas.map(f => <td key={f.a}>{EUR.format(f.gasto)}</td>)}</tr>
            <tr><td className="metrica">€ / jornada</td>{filas.map(f => <td key={f.a}>{f.jornadas ? EUR.format(f.gasto / f.jornadas) : '—'}</td>)}</tr>
            <tr><td className="metrica">€ / pieza</td>{filas.map(f => <td key={f.a}><b>{f.piezas ? EUR.format(f.gasto / f.piezas) : '—'}</b></td>)}</tr>
            {filas.some(f => f.municion && f.cart) && (
              <tr><td className="metrica">€ / cartucho (munición)</td>{filas.map(f => <td key={f.a}>{f.municion && f.cart ? EUR.format(f.municion / f.cart) : '—'}</td>)}</tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="nota-ef">
        Suma de todos los gastos del año (marzo–febrero) entre todas las jornadas y piezas
        de ese año, de cualquier modalidad. En el año en curso el € / pieza irá bajando
        a medida que caces más.
      </p>
    </div>
  )
}
