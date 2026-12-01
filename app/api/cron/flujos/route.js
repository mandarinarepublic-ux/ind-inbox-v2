import { NextResponse } from 'next/server'
import { getContactos, updateEtapa, updateDeuda } from '@/lib/contactos'
import { getAutomatizaciones } from '@/lib/automatizaciones'
import { getRespuestas } from '@/lib/respuestas'
import { getFlujosPublicadosSupabase, getCandidatosRecordatorioFlujoSupabase, reclamarRecordatorioFlujoSupabase } from '@/lib/inbox-supabase'
import { correrRecordatorioFlujo } from '@/lib/recordatorio-flujo'
import { getEstadosVencidos, borrarEstadosCaducados, borrarEstadoFlujo, guardarEstadoFlujo, registrarPasos } from '@/lib/flujos'
import { decidirVencido } from '@/lib/flujo'
import { correrTanda } from '@/lib/flujo-motor'
import { mandarEscribiendo } from '@/lib/escribiendo'
import { enviarConMaquina } from '@/lib/auth-maquina'
import { urlPropia } from '@/lib/url-propia'
import { enviarAlerta } from '@/lib/telegram'
import { CUENTA } from '@/lib/supabase'
import { autorizadoCron } from '@/lib/cron-auth'

// Cron de FLUJOS (Fase B): sigue las esperas en las líneas que ya se cumplieron
// y limpia los estados que caducaron sin respuesta. Cada 5 min (vercel.json).
// Puerto desde MANDI el 15-sep-2026.
//
// ⚠️ Está en los TRES lugares (vercel.json, lib/rutas-publicas.js y el matcher de
// middleware.js): un cron detrás del candado da 401 igual que uno vivo y no corre
// nunca. tests/rutas-publicas.test.js lo exige.
//
// ⚠️ DIFERENCIA CON MANDI: IND no tiene lib/responder-ia.js; los envíos internos
// salen por `enviarConMaquina`, con la credencial de máquina (si no, /api/saliente
// responde 401 detrás del candado y el envío se muere callado).
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const tail9 = (s) => String(s || '').replace(/\D/g, '').slice(-9)

// Quién puede disparar este cron: una sola regla para todos (lib/cron-auth.js).
const autorizado = (req) => autorizadoCron(req)

export async function GET(req) {
  if (!autorizado(req)) return NextResponse.json({ error: 'no autorizado' }, { status: 401 })

  const cfg = await getAutomatizaciones().catch(() => null)
  if (!cfg?.flujos?.activo) return NextResponse.json({ ok: true, skipped: 'flujos apagados (interruptor general)' })

  // Dominio de producción, NO req.url: la dirección del despliegue está
  // protegida por Vercel y da 401 antes de llegar a /api/saliente (lib/url-propia.js).
  const origin = urlPropia()
  const ahora = new Date()
  const caducados = await borrarEstadosCaducados(ahora.toISOString())
    .catch(e => { console.error('[/api/cron/flujos] caducados:', e.message); return { borrados: -1 } })
  const vencidos = await getEstadosVencidos(ahora.toISOString(), 40)
    .catch(e => { console.error('[/api/cron/flujos] vencidos:', e.message); return [] })
  // Recordatorio de 12 h tras un flujo (lib/recordatorio-flujo.js): UNA vez por
  // cliente, con grupo de control. Va ANTES del `return` de "no hay vencidos":
  // casi siempre no hay, y ahí se quedaba sin correr. Un fallo acá no frena los flujos.
  // Sale por `enviarConMaquina`, igual que los flujos (si no, 401 detrás del candado).
  const recordatorio = await correrRecordatorioFlujo({
    candidatos: (h) => getCandidatosRecordatorioFlujoSupabase(h),
    reclamar: (tel, d) => reclamarRecordatorioFlujoSupabase(tel, d),
    enviar: (cuerpo) => enviarConMaquina(`${origin}/api/saliente`, { ...cuerpo, auto: true }, 'recordatorio flujo (cron)'),
  }, cfg.recordatorio_flujo, ahora).catch(e => { console.error('[/api/cron/flujos] recordatorio:', e.message); return { error: e.message } })

  if (!vencidos.length) return NextResponse.json({ ok: true, vencidos: 0, caducados: caducados.borrados, recordatorio })

  // `null` = contactos de TODOS los números: cada envío sale por el canal de ese cliente.
  const [flujos, contactos, respuestas] = await Promise.all([
    getFlujosPublicadosSupabase().catch(() => []),
    getContactos(null).catch(() => []),
    getRespuestas().catch(() => []),
  ])
  const deps = {
    enviar: (p) => enviarConMaquina(`${origin}/api/saliente`, { ...p, auto: true }, 'flujo (cron)'),
    escribiendo: mandarEscribiendo,
    guardarEstado: guardarEstadoFlujo,
    borrarEstado: borrarEstadoFlujo,
    registrarPasos,
    setEtapa: (tel, etapa) => updateEtapa(tel, etapa, 'flujo', { soloSiVacia: true }),
    setDeuda: (tel, nota) => updateDeuda(tel, nota, 'auto', { noPisar: true }),
    avisar: (texto) => enviarAlerta(texto),
    ahora: () => new Date(),
    cuenta: CUENTA,
    log: console.log,
  }

  const seguidos = []
  const borrados = []
  // Clientes distintos EN PARALELO, de a 20. Con las pausas en segundos una tanda
  // puede tardar hasta ~40 s: en fila, dos clientes ya pasarían los 60 s del cron.
  // Los que no alcancen quedan vencidos y los toma la pasada siguiente (5 min).
  const procesarUno = async (estado) => {
    const flujo = flujos.find(f => String(f.flujo_id) === String(estado.flujo_id)) || null
    const c = contactos.find(x => tail9(x.telefono) === tail9(estado.telefono)) || null
    const d = decidirVencido({ estado, flujo, contacto: c, ahora })
    if (d.accion === 'borrar') {
      await borrarEstadoFlujo(estado.telefono).catch(() => {})
      borrados.push({ telefono: estado.telefono, motivo: d.motivo })
      return
    }
    try {
      const r = await correrTanda(deps, {
        flujo, desde: d.desde, esDisparo: false,
        contacto: {
          telefono: c.telefono, nombre: c.nombre, alias: c.alias || '', phoneId: c.phoneId,
          etapa: c.etapa || '', tieneVenta: Boolean(c.idVenta), estado: c.estado,
          ultimoEntranteAt: c.ultimoEntranteAt,
        },
        wamidEntrante: '', ultimoWamid: estado.ultimo_wamid || '', respuestas,
      })
      seguidos.push({ telefono: estado.telefono, piezas: `${r.salieron}/${r.piezas.length}`, motivo: r.camino.motivo })
    } catch (e) {
      console.error('[/api/cron/flujos]', estado.telefono, e.message)
      await borrarEstadoFlujo(estado.telefono).catch(() => {})
      borrados.push({ telefono: estado.telefono, motivo: 'error: ' + e.message })
    }
  }
  for (let i = 0; i < vencidos.length; i += 20) {
    await Promise.all(vencidos.slice(i, i + 20).map(procesarUno))
  }
  console.log('[/api/cron/flujos]', `vencidos ${vencidos.length} · seguidos ${seguidos.length} · borrados ${borrados.length} · caducados ${caducados.borrados}`)
  return NextResponse.json({ ok: true, vencidos: vencidos.length, seguidos, borrados, caducados: caducados.borrados, recordatorio })
}
