// lib/inbox-supabase.js — Implementaciones Supabase de la capa de datos del inbox IND.
// Mismo SHAPE de retorno que lib/mensajes.js / lib/contactos.js / lib/respuestas.js,
// para que las rutas no cambien. Modelo normalizado: conversaciones (=CONTACTOS) +
// mensajes (=MENSAJES) + respuestas_rapidas. Cuenta fija = CUENTA ('IND').
import { normalizarGrupo } from './grupos-respuestas.js'
import { getSupabase, CUENTA, soloDigitos, canonTel } from './supabase.js'
import { guardarAdjuntos } from './adjuntos-respuesta.js'
import { hashWamid } from './utils.js'
import { META_PHONE_ID } from './meta-ids.js'
import { contenidoTipoEspecial, parseUbicacion, parseContactos } from './wa-mensaje.js'
import { reparacionesDeReentrega } from './reentrega.js'
import { pedidoDeMensaje, resolverProductos } from './catalogo.js'
import { notaParaNumeroNuevo } from './cambio-numero.js'
import { patchesDeMensaje, reabrePorEntregaFallida } from './bandeja.js'
import { esEtapa } from './gestion.js'
import { acuseAgrupado } from './version-inbox.js'
import { detectarPromesa, cumplePromesaAlToque } from './promesas.js'

/**
 * Upsert de la fila de bandeja de (cliente, número). Clave: (cuenta, telefono,
 * phone_id) — una fila por PAR, que es como funciona la ventana de 24 h.
 */
async function upsertBandeja(telefono, phoneId, patch) {
  if (!phoneId) return false
  const sb = getSupabase()
  const tel = canonTel(telefono) || String(telefono)
  const { error } = await sb.from('bandeja').upsert(
    { cuenta: CUENTA, telefono: tel, phone_id: String(phoneId), ...patch, actualizado_en: new Date().toISOString() },
    { onConflict: 'cuenta,telefono,phone_id' },
  )
  if (error) throw error
  return true
}

// ─── Conversación (contacto) ─────────────────────────────────────────────────

/** Devuelve el conversacion_id para (CUENTA, telefono), creándolo si no existe. */
async function getConvId(telefono, nombre = '', waId = '') {
  const sb = getSupabase()
  const tel = canonTel(telefono) || String(telefono)
  // upsert por (cuenta, telefono canónico): no pisa estado/alias/nombre editados.
  const { data, error } = await sb
    .from('conversaciones')
    .upsert({ cuenta: CUENTA, telefono: tel }, { onConflict: 'cuenta,telefono' })
    .select('conversacion_id')
    .single()
  if (error) throw error
  return data.conversacion_id
}

/** Fila conversaciones → shape de mapContactRow. */
// Las columnas que la pantalla realmente usa: 16 de las 30 que tiene la tabla.
//
// ⚠️ POR QUÉ NO ES `select('*')`. Medido el 30-ago sobre las 3.967
// conversaciones de IND: la fila completa pesa 1.220 kB y estas 16 columnas
// pesan 476 kB. **61% menos**, en el rubro más caro de la factura de Vercel
// (Fast Origin Transfer) y en la app que es el 90% de ese gasto.
//
// Las 14 que se dejan de traer son metadatos de filtro (`cuenta`, `canal`),
// restos de la época de Sheets (`humano`, `soporte`, `refuerzo1/2`),
// `no_leidos` (que está en CERO en todas las filas, nunca se llenó), la
// atribución de anuncios `ctwa_*` (se lee por otra consulta) y
// `fecha_creacion`, que hoy no usa nadie.
//
// ☠️ SE ACORTAN LAS COLUMNAS, JAMÁS LAS FILAS. Filtrar este mapa por número
// devolvería el bug de que ARCHIVAR no pega: el mapa tiene que cubrir a TODAS
// las conversaciones o las que queden fuera se ven "pendiente" y cualquier
// cambio se revierte solo al siguiente sondeo.
//
// `conversacion_id` no está y no hace falta: PostgREST ordena por columnas que
// no se piden.
//
// La trampa que esto abre la cubre `tests/columnas-contacto.test.js`: si
// alguien agrega un campo a `toContacto` y olvida la columna, ese campo llega
// `undefined` PARA SIEMPRE y no revienta nada — solo deja de verse.
export const COLS_CONTACTO = [
  'telefono', 'nombre_contacto', 'alias', 'estado', 'wa_id', 'phone_id', 'username',
  'modo_ia', 'id_venta', 'notas',
  'etapa', 'etapa_por', 'etapa_at', 'deuda_nota', 'deuda_por', 'deuda_at',
  'sin_automaticos', 'tipo_contacto', 'reactivacion_n', 'reactivacion_at', 'ultimo_humano_at',
  'ultimo_mensaje_at', 'ultimo_entrante_at', 'ultimo_seguimiento_at',
  'alerta_ventana_at', 'ultimo_push_at', 'ultimo_aviso_telegram_at',
  // 🎯 Puntaje de compra (docs/sql/2026-11-30-puntaje-compra-ind.sql, lib/puntaje.js).
  'score_pct', 'score_n', 'score_motivo', 'score_pauta', 'score_desde',
].join(', ')

function toContacto(c) {
  return {
    telefono: String(c.telefono || ''),
    nombre:   c.nombre_contacto || '',
    alias:    c.alias || '',
    estado:   String(c.estado || 'PENDIENTE').replace(/[\s ]+/g, ' ').trim().toLowerCase() || 'pendiente',
    waId:     c.wa_id || '',
    username: c.username || '',   // @usuario (clientes que escriben sin número)
    // Número por el que habla este contacto. Lo necesita cualquier envío
    // automático (cron de seguimientos) para responder por el canal correcto.
    phoneId:  c.phone_id || '',
    modoIA:   String(c.modo_ia || 'IA').toUpperCase() !== 'HUMANO',
    idVenta:  String(c.id_venta || '').trim(),
    notas:    c.notas || '',
    // 💰 Venta en proceso: marca MANUAL del humano. No depende del pedido ni de la
    // bandeja, y nada automático la pone ni la quita.
    // Gestión (diseño 2026-09-22). La temperatura ya NO se lee: se calcula al
    // pintar desde ultimoEntranteAt (lib/temperatura.js).
    etapa:          esEtapa(c.etapa) ? c.etapa : '',
    etapaPor:       c.etapa_por || '',
    etapaAt:        c.etapa_at || null,
    deudaNota:      c.deuda_nota || '',
    deudaPor:       c.deuda_por || '',
    deudaAt:        c.deuda_at || null,
    sinAutomaticos: c.sin_automaticos === true,
    tipoContacto:   c.tipo_contacto === 'interno' ? 'interno' : 'cliente',
    reactivacionN:  Number(c.reactivacion_n) || 0,
    reactivacionAt: c.reactivacion_at || null,
    ultimoHumanoAt: c.ultimo_humano_at || null, // último mensaje de una PERSONA (no flujo/IA)
    ultimoMensajeAt:  c.ultimo_mensaje_at || null,
    ultimoEntranteAt: c.ultimo_entrante_at || null, // base de la ventana 24h
    ultimoSeguimientoAt: c.ultimo_seguimiento_at || null, // último auto-envío del cron
    alertaVentanaAt:     c.alerta_ventana_at || null,     // último aviso "caliente cerca de 24h"
    ultimoPushAt:        c.ultimo_push_at || null,        // último aviso de mensaje nuevo (push)
    ultimoAvisoTelegramAt: c.ultimo_aviso_telegram_at || null, // recordatorio de pendientes (cron)
    // 🎯 Puntaje de compra: lo calcula la base en cada mensaje del cliente.
    scorePct:    c.score_pct ?? null,
    scoreN:      Number(c.score_n) || 0,
    scoreMotivo: c.score_motivo || '',
    scorePauta:  c.score_pauta === true,
    scoreDesde:  c.score_desde || null,
  }
}

/**
 * Pendientes por canal: { [phone_id]: n }. Alimenta el contador de CADA botón de
 * número, incluido el que no se está mirando — que es justo el que importa: sin
 * ese aviso, los mensajes de la otra bandeja quedan invisibles y se pierden.
 *
 * ⚠️ TIENE QUE CONTAR IGUAL QUE LA LISTA. Antes leía `conversaciones.phone_id`, y
 * ese campo guarda el número del ÚLTIMO mensaje de la persona: hay UNO por persona,
 * no uno por canal. Mientras la lista usaba esa misma regla los dos coincidían por
 * accidente. El 10-ago la lista pasó a `ultimos_mensajes_canal` (una fila por
 * conversación Y POR CANAL) para destapar las 73 conversaciones invisibles, y ahí
 * los dos dejaron de coincidir SIN QUE NADIE LO NOTARA: una persona pendiente que
 * habló por los dos números quedaba VISIBLE en las dos bandejas pero CONTADA en una
 * sola.
 *
 * Medido el 11-ago-2026, en producción: el botón del 3326 decía **1** y en esa
 * pestaña había **7** chats pendientes. Seis sin contestar detrás de un contador que
 * decía que estaba casi limpio — o sea justo lo que rompe la garantía:
 *
 *   "si tengo esa bandeja vacía, he contestado a todas las personas"
 *
 * ☠️ SEGUNDA VUELTA DEL MISMO BUG, arreglada el 31-ago. Este mismo comentario
 * decía que la vista "cuenta por el canal del MENSAJE, igual que la lista". Era
 * cierto A MEDIAS —y esa media verdad dejó el bug vivo tres semanas—: el 11-ago
 * se corrigió POR CUÁL CANAL agrupar, pero no DE DÓNDE sale el estado.
 *
 *   la vista leía  `conversaciones.estado`  → UNO por PERSONA
 *   la lista lee    `bandeja.estado`        → UNO por PERSONA Y CANAL
 *
 * Entonces quien escribe por los DOS números y está pendiente se contaba DOS
 * veces mientras la lista lo mostraba en una sola. Medido: el botón del 9804 de
 * IND decía 22 con 21 en la lista.
 *
 * Ahora la vista lee de `bandeja`, la MISMA fuente que la lista, y coincide
 * exactamente (verificado: diferencia 0 en los 5 canales de las 2 cuentas). De
 * paso pasó de 1.627 ms a 14 ms, en una consulta que corre en CADA ciclo.
 *
 * ⚠️ Sigue siendo cierto que una persona pendiente en las dos bandejas sale en
 * las dos: son dos conversaciones distintas y hay que contestarle por las dos.
 * Lo que ya no pasa es contarla dos veces cuando solo debe una.
 *
 * ⚠️ Esto vale mientras TODA conversación con mensajes tenga fila en `bandeja`.
 * Lo sostiene `inbox.completar_bandeja()` desde el cron de entregas. Sin eso,
 * una fila faltante se ve PENDIENTE en la lista (por el COALESCE) y NO se
 * cuenta: un chat sin contestar FUERA del contador, el lado peligroso.
 *
 * Nota: la vista solo devuelve canales con al menos un pendiente. Un número con cero
 * no sale, y la interfaz ya trata "sin entrada" como 0 (`pendientes[c.phoneId] || 0`).
 */
export async function contarPendientesPorCanalSupabase() {
  const sb = getSupabase()
  const { data, error } = await sb
    .from('pendientes_por_canal').select('phone_id, pendientes')
    .eq('cuenta', CUENTA)
  if (error) throw error
  const out = {}
  for (const c of data || []) {
    const k = c.phone_id || 'sin-canal'
    out[k] = Number(c.pendientes) || 0
  }
  return out
}

/**
 * 🎯 Ventanas de PAUTA vigentes: `"telefono|phone_id"` → vencimiento (ISO).
 * Las llena el trigger `webhook_eventos_ventana_pauta` (migración ventana_pauta,
 * 7-oct-2026). La usa la reactivación para escribir más allá de las 24 h.
 * Paginada y ordenada por la llave completa: PostgREST corta en 1000 sin avisar.
 */
export async function getPautasVigentesSupabase(ahoraIso = new Date().toISOString()) {
  const sb = getSupabase()
  const filas = await paginarLimite(async (from, to) => {
    const { data, error } = await sb.from('bandeja')
      .select('telefono, phone_id, pauta_vence_en')
      .eq('cuenta', CUENTA).gt('pauta_vence_en', ahoraIso)
      .order('telefono', { ascending: true }).order('phone_id', { ascending: true })
      .range(from, to)
    if (error) throw error
    return data
  })
  const mapa = new Map()
  for (const f of filas || []) mapa.set(`${f.telefono}|${f.phone_id || ''}`, f.pauta_vence_en)
  return mapa
}

/**
 * Contactos del canal indicado. `canal = null` trae los de TODOS los números:
 * lo usan los lookups que no deben depender de la bandeja que se esté mirando.
 */
export async function getContactosSupabase(canal = META_PHONE_ID) {
  const sb = getSupabase()
  // PostgREST corta en 1000 filas por request. Con >1000 conversaciones, las que
  // quedaban fuera NO aparecían en el mapa → se veían "pendiente" y cualquier cambio
  // de estado/temperatura se revertía al siguiente poll. Paginamos para traerlas TODAS.
  const pageSize = 1000
  let from = 0
  const filas = []
  for (;;) {
    let q = sb.from('conversaciones').select(COLS_CONTACTO).eq('cuenta', CUENTA)
    if (canal) q = q.eq('phone_id', canal)   // canal null → todos los números
    const { data, error } = await q
      .order('conversacion_id', { ascending: true }) // orden estable para paginar sin huecos
      .range(from, from + pageSize - 1)
    if (error) throw error
    const lote = data || []
    filas.push(...lote)
    if (lote.length < pageSize) break
    from += pageSize
  }
  return filas.map(toContacto)
}

/**
 * Upsert del contacto que acaba de escribir (webhook). No pisa nombre/waId no vacíos.
 * IND: un mensaje entrante regresa el contacto a PENDIENTE (salvo ARCHIVADO/PENDIENTE),
 * replicando lo que hacía Make en IND.
 */
export async function registrarContactoEntranteSupabase(telefono, nombre, waId, username = '') {
  const sb = getSupabase()
  const tel = canonTel(telefono) || String(telefono)
  const { data: exist } = await sb
    .from('conversaciones').select('conversacion_id, nombre_contacto, wa_id, estado, reactivacion_n, username')
    .eq('cuenta', CUENTA).eq('telefono', tel).maybeSingle()

  if (!exist) {
    const { error } = await sb.from('conversaciones').insert({
      cuenta: CUENTA, telefono: tel, nombre_contacto: nombre || '', wa_id: waId || '',
      username: username || null,   // @usuario de WhatsApp (clientes sin número)
      estado: 'PENDIENTE', modo_ia: 'HUMANO', // IA APAGADA por defecto (se enciende por chat)
    })
    if (error && !/duplicate key/i.test(error.message)) throw error
    return { ok: true, creado: true }
  }
  const patch = {}
  if (nombre && !String(exist.nombre_contacto || '').trim()) patch.nombre_contacto = nombre
  if (waId && !String(exist.wa_id || '').trim()) patch.wa_id = waId
  // El @usuario SÍ se actualiza: es lo único que se ve de quien no dio número.
  if (username && username !== exist.username) patch.username = username
  // Un entrante REABRE el chat a PENDIENTE. SIEMPRE, venga del estado que venga.
  //
  // Antes solo reabría desde 'atendido', respetando soporte/archivado/venta por
  // considerarlos "estados deliberados". Rodrigo lo reportó el 8-ago: marcaba un
  // chat, el cliente volvía a escribir y el chat NO aparecía en Pendientes. Eso
  // rompe la garantía con la que él trabaja:
  //
  //   "si tengo esa bandeja vacía, he contestado a todas las personas"
  //
  // Y esa garantía vale más que conservar la etiqueta: una bandeja de Pendientes
  // donde un mensaje sin contestar puede NO aparecer no sirve para nada. Ojo que a
  // Soporte se llega solo —la IA escala ahí cuando el cliente manda una foto—, así
  // que había chats atascados sin que nadie los hubiera puesto ahí.
  //
  // La temperatura es el OTRO eje y no se toca: un chat puede estar en Pendientes
  // y caliente a la vez, que es justo la idea.
  //
  // Se compara antes de escribir para no agregar una escritura por cada mensaje de
  // un chat que ya estaba en Pendientes, que es el caso más común.
  const estadoActual = String(exist.estado || '').trim().toUpperCase()
  if (estadoActual !== 'PENDIENTE') patch.estado = 'PENDIENTE'
  // El cliente habló: la reactivación (fase 3) vuelve a empezar de cero.
  if (Number(exist.reactivacion_n) > 0) patch.reactivacion_n = 0
  if (Object.keys(patch).length) {
    await sb.from('conversaciones').update(patch).eq('conversacion_id', exist.conversacion_id)
  }
  return { ok: true, creado: false }
}

/**
 * Asegura la conversación de un chat que abrimos NOSOTROS desde el celular (echo).
 * Si ya existe NO la toca: el estado es del dueño, y un echo no puede pisarlo.
 * Si no existe, nace ya atendida y con la IA apagada:
 *  - ATENDIDO porque el chat lo atendió un humano a mano; mandarlo a PENDIENTES
 *    sería pedir que alguien conteste algo que ya se contestó.
 *  - HUMANO porque el guard de "la IA arranca apagada" funciona por AUSENCIA del
 *    contacto en la agenda, y esta fila lo hace aparecer: con el default de la
 *    tabla ('IA'), indx-agent respondería encima de una conversación que abrió
 *    una persona.
 */
export async function asegurarConversacionSalienteSupabase(telefono) {
  const sb = getSupabase()
  const tel = canonTel(telefono) || String(telefono)
  const { data: exist } = await sb
    .from('conversaciones').select('conversacion_id')
    .eq('cuenta', CUENTA).eq('telefono', tel).maybeSingle()
  if (exist) return { ok: true, creado: false }
  const { error } = await sb.from('conversaciones').insert({
    cuenta: CUENTA, telefono: tel, estado: 'ATENDIDO', modo_ia: 'HUMANO',
  })
  if (error && !/duplicate key/i.test(error.message)) throw error
  return { ok: true, creado: true }
}

/** Setea un campo de la conversación por teléfono (crea la conversación si falta). */
async function setCampoContacto(telefono, campo, valor) {
  const sb = getSupabase()
  const tel = String(telefono)
  const convId = await getConvId(tel)
  const { error } = await sb.from('conversaciones').update({ [campo]: valor }).eq('conversacion_id', convId)
  if (error) throw error
  return { ok: true }
}

/** Estado de bandeja de UNA conversación (teléfono + canal). */
export const updateEstadoBandejaSupabase = (tel, phoneId, estado) =>
  upsertBandeja(tel, phoneId, { estado: String(estado).toUpperCase() })

/**
 * Estado del contacto. Escribe en los DOS lados a propósito:
 *
 *  · `bandeja`        → la verdad nueva, POR CANAL.
 *  · `conversaciones` → lo que esta app todavía LEE, y lo que lee el CRM para el
 *                       chat del pedido.
 *
 * ⚠️ Sin esto, `bandeja.estado` se desfasaba: solo lo movían un ENTRANTE y un
 * `failed`, nunca el vendedor. Nadie lo notaba porque IND aún no lee `bandeja`
 * — y ese es justo el problema: el día que migre la lectura, las bandejas
 * aparecerían llenas de pendientes falsos.
 *
 * ⚠️ NO quitar la escritura a `conversaciones` hasta que el CRM lea `bandeja`.
 *
 * `phoneId` es opcional para no romper a los llamadores viejos; sin él solo
 * escribe el lado antiguo, que es exactamente lo que hacían antes.
 */
export const updateEstadoSupabase = async (tel, estado, phoneId = '') => {
  if (phoneId) await updateEstadoBandejaSupabase(tel, phoneId, estado)
  return setCampoContacto(tel, 'estado', String(estado).toUpperCase())
}
export const updateModoIASupabase   = (tel, modo)   => setCampoContacto(tel, 'modo_ia', modo)
export const updateNotasSupabase    = (tel, notas)  => setCampoContacto(tel, 'notas', notas)
export const updateAliasSupabase    = (tel, alias)  => setCampoContacto(tel, 'alias', alias)
export const updateIdVentaSupabase  = (tel, idV)    => setCampoContacto(tel, 'id_venta', idV)
// 💰 Venta en proceso (manual). true → guarda cuándo se marcó; false → la quita.

// ─── Gestión (diseño 2026-09-22) ─────────────────────────────────────────────
// Varios campos en UNA escritura. `ajustar` permite agregar condiciones al update
// (p. ej. "solo si no había 📌"), así la regla vive en la base y no hay carrera.
async function setCamposContacto(telefono, patch, ajustar = (q) => q) {
  const sb = getSupabase()
  const convId = await getConvId(String(telefono))
  const { error } = await ajustar(sb.from('conversaciones').update(patch).eq('conversacion_id', convId))
  if (error) throw error
  return { ok: true }
}

/** Etapa de la venta. '' la borra. `soloSiVacia`: el flujo nunca pisa al vendedor. */
export const updateEtapaSupabase = (tel, etapa, por = 'humano', { soloSiVacia = false } = {}) => {
  if (!esEtapa(etapa)) return setCamposContacto(tel, { etapa: null, etapa_por: null, etapa_at: null })
  return setCamposContacto(
    tel,
    { etapa, etapa_por: por === 'flujo' ? 'flujo' : 'humano', etapa_at: new Date().toISOString() },
    // `soloSiVacia` (flujos): nunca pisa lo que marcó una PERSONA y nunca retrocede.
    // 💬 solo entra si no hay etapa; 💳 también puede reemplazar un 💬 que puso OTRO
    // flujo (el del anuncio → el de pago). 23-sep-2026.
    soloSiVacia
      ? (q) => (etapa === 'esperando_pago'
        ? q.or('etapa.is.null,and(etapa_por.eq.flujo,etapa.eq.cotizando)')
        : q.is('etapa', null))
      : undefined,
  )
}

/** 📌 Le debemos algo. Nota vacía lo apaga. `noPisar`: conserva un 📌 que ya estaba. */
export const updateDeudaSupabase = (tel, nota, por = 'humano', { noPisar = false } = {}) => {
  const texto = String(nota ?? '').trim()
  if (!texto) return setCamposContacto(tel, { deuda_nota: null, deuda_por: null, deuda_at: null })
  const quien = ['humano', 'auto', 'ia'].includes(por) ? por : 'humano'
  return setCamposContacto(
    tel,
    { deuda_nota: texto.slice(0, 120), deuda_por: quien, deuda_at: new Date().toISOString() },
    noPisar ? (q) => q.is('deuda_at', null) : undefined,
  )
}

export const updateSinAutomaticosSupabase = (tel, on) => setCamposContacto(tel, { sin_automaticos: Boolean(on) })
export const updateTipoContactoSupabase = (tel, tipo) =>
  setCamposContacto(tel, { tipo_contacto: tipo === 'interno' ? 'interno' : 'cliente' })

/**
 * La IA le pasa el chat a una persona (antes: bandeja SOPORTE). El bot le dijo al
 * cliente "verifico y te confirmo": eso es una promesa → 🔴 + 📌 🎧. Si el chat
 * ya tenía un 📌 del vendedor, se conserva su nota.
 */
export async function derivarAPersonaSupabase(tel, nota = 'Soporte') {
  const sb = getSupabase()
  const t = canonTel(tel) || String(tel)
  const { data } = await sb.from('conversaciones').select('phone_id')
    .eq('cuenta', CUENTA).eq('telefono', t).maybeSingle()
  await updateEstadoSupabase(t, 'PENDIENTE', data?.phone_id || '')
  await updateDeudaSupabase(t, nota, 'ia', { noPisar: true })
  return { ok: true }
}

/**
 * 📌 🤖 Después de que una PERSONA manda algo: si el texto promete algo, se prende
 * 📌 automático (sin pisar uno que ya estaba); si es foto/video/documento y había
 * un 📌 automático de hace ≤15 min, se apaga (cumplió al toque). lib/promesas.js
 */
export async function revisarPromesaSupabase(tel, { tipo, texto } = {}) {
  const t = canonTel(tel) || String(tel)
  if (tipo === 'texto') {
    const p = detectarPromesa(texto)
    return p ? updateDeudaSupabase(t, p.frase, 'auto', { noPisar: true }) : { ok: true }
  }
  const sb = getSupabase()
  const { data } = await sb.from('conversaciones').select('deuda_por, deuda_at')
    .eq('cuenta', CUENTA).eq('telefono', t).maybeSingle()
  if (cumplePromesaAlToque({ deudaPor: data?.deuda_por, deudaAt: data?.deuda_at, tipoEnviado: tipo })) {
    // Condicional: si entre la lectura y acá una persona puso su propio 📌, no se toca.
    return setCamposContacto(t, { deuda_nota: null, deuda_por: null, deuda_at: null },
      (q) => q.eq('deuda_por', 'auto').eq('deuda_at', data.deuda_at))
  }
  return { ok: true }
}

/**
 * Etiqueta CRM (diseño 2026-09-22 §2.6): último pedido no cancelado por últimos 9
 * dígitos, desde la vista inbox.pedido_por_telefono. Solo lo que puede pintarse o
 * cumplir una etapa: pedidos de los últimos 60 días, en fábrica/despacho, o con
 * saldo. Paginado: PostgREST corta en 1000 filas SIN avisar.
 * @returns {Promise<Record<string, object>>} t9 → pedido
 */
export async function getPedidosPorTelefonoSupabase() {
  const sb = getSupabase()
  const desde = new Date(Date.now() - 60 * 24 * 3600 * 1000).toISOString()
  const out = {}
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('pedido_por_telefono')
      .select('t9, pedido_id, estado_pedido, estado_pago, monto_pendiente, fecha_pedido, fecha_actualizacion')
      .or(`fecha_pedido.gte.${desde},estado_pedido.in.(EN_FABRICA,DESPACHO),and(estado_pago.eq.ABONO,monto_pendiente.gt.0)`)
      .order('t9', { ascending: true })
      .range(from, from + 999)
    if (error) throw error
    for (const r of data || []) out[r.t9] = r
    if (!data || data.length < 1000) break
  }
  return out
}

/**
 * Escribió una PERSONA (/api/saliente sin `auto`): se guarda cuándo. Los flujos,
 * la IA y los automáticos no pasan por acá: no cuentan como atención (C1).
 * ⚠️ NO reinicia el contador de toques: si lo hiciera, el cliente recibiría el
 * mismo "¿Pudiste ver la propuesta?" dos veces en la misma ventana (2.ª revisión,
 * I-A). Solo el CLIENTE lo reinicia al escribir (registrarContactoEntranteSupabase);
 * el silencio mínimo desde la persona y la separación entre toques ya dan el respiro.
 */
export const marcarRespuestaHumanaSupabase = (tel) =>
  setCamposContacto(tel, { ultimo_humano_at: new Date().toISOString() })

/**
 * RESERVA el toque ANTES de enviarlo (revisión 22-sep, I1). Un solo UPDATE
 * condicional: solo gana si el contador sigue en `nEsperado` y el cliente no
 * escribió desde la foto que se usó para decidir. Si otra corrida del cron ya lo
 * tomó, o el cliente escribió entre medio, devuelve false y NO se envía nada.
 * Marca también `ultimo_seguimiento_at` para que la encuesta no escriba en la
 * misma ventana (I3). Si después el envío falla, el toque queda saltado: mejor
 * uno de menos que uno repetido.
 */
export async function reclamarReactivacionSupabase(tel, { nEsperado, nNuevo, ultimoEntranteAt, ultimoHumanoAt }) {
  const sb = getSupabase()
  const t = canonTel(tel) || String(tel)
  const ahora = new Date().toISOString()
  // Todo lo que decidió la regla se vuelve a exigir EN la base, en el mismo UPDATE:
  // si entre la decisión y acá escribió el cliente o una persona, o alguien puso 📌
  // o 🤫, o el chat dejó de estar ATENDIDO, la reserva no gana (2.ª revisión, I-B).
  let q = sb.from('conversaciones')
    .update({ reactivacion_n: nNuevo, reactivacion_at: ahora, ultimo_seguimiento_at: ahora })
    .eq('cuenta', CUENTA).eq('telefono', t).eq('reactivacion_n', Number(nEsperado) || 0)
    .eq('estado', 'ATENDIDO').is('deuda_at', null).eq('sin_automaticos', false)
  q = ultimoEntranteAt ? q.eq('ultimo_entrante_at', ultimoEntranteAt) : q.is('ultimo_entrante_at', null)
  q = ultimoHumanoAt ? q.eq('ultimo_humano_at', ultimoHumanoAt) : q.is('ultimo_humano_at', null)
  const { data, error } = await q.select('conversacion_id')
  if (error) throw error
  return Array.isArray(data) && data.length === 1
}
// Tracking del cron de seguimientos (por conversacion_id; no crea si no existe).
export async function marcarSeguimientoSupabase(telefono, ts = null) {
  return setCampoContacto(telefono, 'ultimo_seguimiento_at', ts || new Date().toISOString())
}
export async function marcarAlertaVentanaSupabase(telefono, ts = null) {
  return setCampoContacto(telefono, 'alerta_ventana_at', ts || new Date().toISOString())
}
// Enfriamiento del aviso push de mensaje nuevo (1 por conversación cada 5 min).
export async function marcarPushSupabase(telefono, ts = null) {
  return setCampoContacto(telefono, 'ultimo_push_at', ts || new Date().toISOString())
}
// Borra el enfriamiento: lo llama el envío de un HUMANO. Si ya contestaste, el
// próximo mensaje del cliente es información nueva y tiene que avisar, aunque hayan
// pasado 10 segundos desde el aviso anterior.
export async function limpiarPushSupabase(telefono) {
  return setCampoContacto(telefono, 'ultimo_push_at', null)
}
// Recordatorio de pendientes por Telegram: cuándo se avisó por última vez de este
// chat. Va en la base porque las funciones de Vercel son efímeras. La columna
// `ultimo_aviso_telegram_at` ya existe en inbox.conversaciones (tabla compartida
// con MANDI, separada por `cuenta`) — no hace falta migración para esto.
export async function marcarAvisoTelegramSupabase(telefono, ts = null) {
  return setCampoContacto(telefono, 'ultimo_aviso_telegram_at', ts || new Date().toISOString())
}

/**
 * 🛍️ Ventanas de ESE par (cliente, número): base de las 24 h y vencimiento de la
 * de pauta. Lo usa el carrusel para decidir interactivo o plantilla EN EL SERVIDOR.
 * null si no hay fila (nunca escribió por ese número → ventana cerrada).
 */
export async function getVentanaSupabase(tel, phoneId) {
  if (!phoneId) return null
  const t = canonTel(tel) || String(tel)
  const { data, error } = await getSupabase().from('bandeja')
    .select('ultimo_entrante_at, pauta_vence_en')
    .eq('cuenta', CUENTA).eq('telefono', t).eq('phone_id', String(phoneId)).maybeSingle()
  if (error) throw error
  return data ? { ultimoEntranteAt: data.ultimo_entrante_at, pautaVenceEn: data.pauta_vence_en } : null
}

/** Lookup rápido de modo IA (para el webhook), por últimos 9 dígitos. */
export async function getModoIASupabase(telefono) {
  // Sin filtrar por canal: el modo IA de un chat no depende de qué bandeja se mire.
  const contactos = await getContactosSupabase(null)
  const t9 = soloDigitos(telefono).slice(-9)
  const c = contactos.find((x) => soloDigitos(x.telefono).slice(-9) === t9)
  return c ? c.modoIA : true // nuevo → IA
}

// ─── Mensajes ────────────────────────────────────────────────────────────────

/** Fila mensajes → shape de mapMensajeRow. */
export function toMensaje(m) {
  const tipo = m.tipo || 'texto'
  return {
    id:             m.wa_message_id || '',
    telefono:       String(m.telefono || ''),
    nombre:         m.nombre || String(m.telefono || '') || 'Sin nombre',
    tipo,
    // Filas viejas (order/unsupported/system guardadas ANTES de que wa-mensaje.js
    // derivara la etiqueta en la ingestión) llegan con `texto` vacío. Se deriva
    // ACÁ, al leer, con la MISMA función que usa la ingestión (contenidoTipoEspecial)
    // — para el resto de tipos no aporta nada (devuelve '') y no cambia nada.
    // `m.raw` no siempre está disponible: la vista de la lista lateral no lo trae
    // y el respaldo crudo arrancó el 16-jul-2026; sin él, la función ya sabe
    // devolver una etiqueta genérica en vez de reventar o esconder el mensaje.
    mensaje:        m.texto || contenidoTipoEspecial(tipo, m.raw) || '',
    mediaUrl:       m.media_url || '',
    timestamp:      m.fecha || '',
    direccion:      m.direccion || 'ENTRANTE',
    mediaId:        m.media_id || '',
    respuestaIA:    m.respuesta_ia || '',
    imagenProducto: m.foto_ia || '',
    contextoId:     m.contexto_id || '',
    transcripcion:  m.transcripcion || '', // nota de voz pasada a texto (lib/transcripcion.js)
    botones:        m.botones || '',   // botones interactivos que enviamos (JSON)
    referral:       m.referral || null, // datos del anuncio Click-to-WhatsApp (pauta)
    // Ubicacion de Google Maps compartida por WhatsApp. Llega guardada como
    // texto ("PIN lat,lon nombre") y se veia como coordenadas pelonas en el
    // chat; aca se arma el objeto {lat, lon, nombre, direccion, url} que la
    // burbuja pinta como tarjeta clicable. `raw` NO se manda al cliente (medio
    // mega de jsonb por poll), solo este objetito. null cuando no aplica.
    ubicacion:      parseUbicacion(m.texto, m.raw),
    // Contacto(s) que compartió el cliente: [{nombre, telefonos, correos}] para
    // que la burbuja pinte el número con «Abrir chat» y «Copiar». Del `raw` en el
    // hilo; del texto en el poll (sin `raw`). null si no es un contacto.
    contactos:      parseContactos(m.texto, m.raw, tipo),
    estadoEntrega:  m.estado_entrega || '', // read receipts: sent|delivered|read|failed
    // Estado de bandeja DE ESTE CANAL y último entrante DE ESTE CANAL. Solo los
    // trae la vista `lista_bandeja` (o sea, la fila de la LISTA); en las demás
    // lecturas quedan vacíos y la pantalla cae al estado viejo de la persona.
    // Vacío ≠ 'pendiente' a propósito: devolver 'pendiente' acá pintaría de
    // pendiente cualquier chat cuya fila todavía no llegó.
    estadoBandeja:  m.estado_bandeja ? String(m.estado_bandeja).trim().toLowerCase() : '',
    // De que ANUNCIO vino esta CONVERSACION (no este mensaje).
    //
    // Es distinto de `referral`, que es del ultimo mensaje. Cuando un chat espera
    // respuesta, el ultimo suele ser un seguimiento ("y en talla M?") y el
    // referral quedo en el PRIMER mensaje: medido el 4-sep, se dispara en 1 de 39
    // chats pendientes de IND. Sale de `conversaciones.ctwa_source_id` (ya se
    // guardaba) traducido por `inbox.anuncios`. Solo viene de `lista_bandeja`.
    origenAnuncio:  m.origen_anuncio ? String(m.origen_anuncio).trim() : '',
    // Cuando el cliente se mudo de telefono, la nota que se le deja al numero
    // NUEVO guarda de cual venia. Se expone para pintar el boton que lleva al
    // chat viejo, sin que la burbuja tenga que adivinarlo del texto.
    numeroAnterior: m.raw?.system?.numero_anterior || '',
    ultimoEntranteCanal: m.ultimo_entrante_canal || null,
    // Vencimiento de la ventana de PAUTA de este canal: hasta cuándo se le puede
    // escribir texto libre aunque ya pasaron 24 h. Solo viene de `lista_bandeja`.
    pautaVenceEn: m.pauta_vence_en || null,
  }
}

// Read receipts: actualiza el estado de entrega de un mensaje saliente por wamid.
// Solo AVANZA (sent→delivered→read); nunca retrocede si un status llega fuera de orden.
export async function actualizarEstadoEntregaSupabase(wamid, nuevo) {
  if (!wamid || !nuevo) return { ok: false }
  const DESDE = { sent: [], delivered: ['sent'], read: ['sent', 'delivered'], failed: ['sent'] }
  const previos = DESDE[nuevo]
  if (!previos) return { ok: false } // estado desconocido → ignorar
  const sb = getSupabase()
  let q = sb.from('mensajes').update({ estado_entrega: nuevo }).eq('wa_message_id', wamid)
  q = previos.length
    ? q.or(`estado_entrega.is.null,estado_entrega.in.(${previos.join(',')})`)
    : q.is('estado_entrega', null)
  // `.select()` para saber A QUIÉN y POR QUÉ CANAL era el mensaje sin un segundo
  // viaje, y de paso cuántas filas tocó: cero no es error, es un wamid que no
  // conocemos (o un status que llegó dos veces y ya se aplicó).
  const { data, error } = await q.select('telefono, phone_id')
  if (error) throw error

  // ── La red de seguridad ────────────────────────────────────────────────────
  // Meta contesta 200 con wamid al enviar, así que el chat ya pasó a ATENDIDO y
  // salió de la bandeja. Este webhook es el ÚNICO momento en que se sabe que el
  // cliente NO recibió nada. Un mensaje que no llegó no es una respuesta: vuelve
  // a Pendientes. Sin esto, los 26 clientes de agosto siguieron en ATENDIDO.
  const fila = (data || [])[0]

  // ── Que los ✓✓ no se queden congelados ──────────────────────────────────
  // El ETag de /api/inbox-sync sale de `bandeja.actualizado_en` + el de
  // `conversaciones`. Un acuse de entrega no tocaba ninguno de los dos, así que
  // la pantalla podía seguir mostrando "enviado" cuando el cliente ya lo había
  // leído — la familia "la pantalla miente" otra vez, ahora por la puerta del
  // ahorro.
  //
  // Se toca con un UPDATE (no un upsert): si la fila no existiera, un upsert la
  // CREARÍA con estado PENDIENTE por defecto y metería un chat en la bandeja sin
  // que nadie escribiera nada.
  //
  // Solo cuando el update de `mensajes` REALMENTE tocó una fila: un status
  // repetido (Meta los reenvía) no mueve nada y no tiene por qué invalidar el
  // caché de todas las pantallas. Medido: incluir los acuses baja el ahorro de
  // 74,8% a 70,5% en IND — cuatro puntos por no mentir.
  //
  // ☠️ 23-sep-2026: toca `acuse_en`, NO `actualizado_en`. Tocando
  // `actualizado_en`, cada acuse obligaba a todas las pantallas a recargar el
  // inbox entero: una ráfaga de fotos dio 45 por minuto y tumbó la base. La
  // versión cuenta `acuse_en` agrupado en ventanas de 30 s (`acuseAgrupado`,
  // lib/version-inbox.js): el ✓✓ se sigue viendo, a lo más 30 s tarde.
  if (fila && fila.phone_id) {
    const telTocar = canonTel(fila.telefono) || String(fila.telefono)
    const { error: e0 } = await sb.from('bandeja')
      .update({ acuse_en: new Date().toISOString() })
      .eq('cuenta', CUENTA).eq('telefono', telTocar).eq('phone_id', String(fila.phone_id))
    if (e0) throw e0
  }

  if (fila && reabrePorEntregaFallida(nuevo, null)) {
    // El estado actual NO se lee: el `.neq` lo resuelve dentro del mismo UPDATE,
    // sin un viaje extra y sin carrera entre dos statuses que llegan juntos. Si
    // ya estaba en PENDIENTE no escribe nada — son 7.177 statuses al día.
    const tel = canonTel(fila.telefono) || String(fila.telefono)
    const { error: e2 } = await sb.from('conversaciones')
      .update({ estado: 'PENDIENTE' })
      .eq('cuenta', CUENTA).eq('telefono', tel).neq('estado', 'PENDIENTE')
    if (e2) throw e2
    // Y la bandeja de ESE canal, para que cuando se migre la lectura ya esté al día.
    if (fila.phone_id) await upsertBandeja(tel, fila.phone_id, { estado: 'PENDIENTE' })
  }
  return { ok: true }
}

// Columnas base que necesita la UI, SIN `raw` (el jsonb del webhook). La usa
// getMensajesSupabase: es la consulta del POLLING (/api/inbox-sync), que
// corre cada ~20s por cada pestaña abierta. Medido: `raw` agrega 539 kB por
// ventana de 3.000 mensajes en IND (184 bytes de promedio, 1.455 filas con
// payload) — y /api/inbox-sync es el 47% de la factura de Vercel del dueño,
// con IND el 90% de eso. Veredicto ya escrito: NO tocar la ruta caliente.
const COLS_MSG = 'wa_message_id, telefono, nombre, tipo, texto, media_url, fecha, direccion, media_id, respuesta_ia, foto_ia, contexto_id, botones, referral, estado_entrega, transcripcion'

// Con `raw`: sin él toMensaje no puede reconstruir el detalle de un order/
// unsupported viejo al leerlo (ver contenidoTipoEspecial). Solo para
// getHiloSupabase y buscarMensajesSupabase — consultas POR CONVERSACIÓN,
// baratas, no la ruta caliente del polling. getListaSupabase NO puede
// sumarlo: sale de una VISTA (ultimos_mensajes_canal) que no lo expone, y
// cambiar esa vista es tocar la base — así que la lista lateral se queda con
// la etiqueta genérica para las filas viejas (toMensaje ya sabe hacerlo sin
// `raw`; ver tests/inbox-supabase.test.js).
const COLS_MSG_RAW = `${COLS_MSG}, raw`

// Descarta lo que NO TIENE NADA para pintar (ni texto, ni media, ni botones) →
// evita chats fantasma. Es la CUARTA vez que este filtro se come mensajes de
// verdad (antes: fotos sin caption, notas de voz sin mediaId, order/
// unsupported/system). Esta vez eran reaction/edit/revoke/contacts y hasta un
// 'texto' que llegó de verdad vacío (bug real en MANDI, repo hermano) — pero
// YA NO caen acá: lib/wa-mensaje.js (contenidoTipoEspecial) le arma un
// `contenido` no vacío a CUALQUIER tipo, conocido o no, así que pasan por el
// camino normal de "hay mensaje" sin que este filtro tenga que conocerlos uno
// por uno.
//
// La regla ya no es "lista de tipos que se salvan": es "todo tipo se salva,
// salvo que realmente no haya nada". Lo que sigue cayendo (y con razón):
//   (a) teléfono malformado (< 9 dígitos) — fila corrupta, no una persona.
//   (b) un tipo con media propio (imagen/video/audio/documento/sticker,
//       contenidoTipoEspecial los deja en '' a propósito) que llegó SIN
//       mediaId, SIN caption y SIN botones — ahí sí no hay absolutamente
//       nada que mostrar, ni con la etiqueta genérica.
// Cualquier otro tipo, con o sin texto, ya no puede quedar vacío: "sin texto"
// dejó de ser sinónimo de "no pasó nada".
export const pintable = (m) =>
  soloDigitos(m.telefono).length >= 9 &&
  (String(m.mensaje).trim() || String(m.mediaUrl).trim() || String(m.mediaId).trim() || String(m.botones).trim())

/**
 * Últimos N mensajes de TODA la cuenta (equivale a getMensajes de la hoja).
 * OJO: es una ventana reciente, NO el historial. Solo sirve para no-leídos y
 * refresco en vivo; el historial de un chat se pide con getHiloSupabase.
 */
// Canal por defecto = el número principal. Mientras la interfaz no tenga el
// selector de canal, el inbox muestra SOLO este: al sumar el segundo número las
// conversaciones de los dos salían mezcladas en la misma bandeja y el vendedor
// no tenía forma de saber a cuál estaba contestando.
// Los datos del otro canal siguen guardados y etiquetados; solo no se pintan.
// Alias para leerse mejor en las firmas de abajo.
const canalPorDefecto = () => META_PHONE_ID

// ⚠️ 1000 y no 1500: PostgREST corta en 1000 sin avisar, así que la ventana de
// 1500 siempre fue de 1000. Explícito en vez de paginado: es la ruta CALIENTE y
// las conversaciones fuera de la ventana igual salen por la lista.
export async function getMensajesSupabase(limite = 1000, canal = canalPorDefecto()) {
  limite = Math.min(limite, 1000)
  const sb = getSupabase()
  const { data, error } = await sb
    .from('mensajes').select(COLS_MSG).eq('cuenta', CUENTA).eq('phone_id', canal)
    .order('fecha', { ascending: false }).limit(limite)
  if (error) throw error
  return (data || [])
    .reverse() // cronológico asc, como el tail de Sheets
    .map(toMensaje)
    .filter(pintable)
}

/**
 * HISTORIAL COMPLETO de un chat (últimos `limite` mensajes de ESE teléfono).
 * Match tolerante por los últimos 9 dígitos: en la base conviven 0987… y 593987…
 */
export async function getHiloSupabase(telefono, limite = 800, canal = canalPorDefecto(), antesDe = '') {
  limite = Math.min(limite, 1000)   // tope de PostgREST: pedir más devolvía 1000 callado
  const t9 = soloDigitos(telefono).slice(-9)
  if (t9.length < 9) return []
  const sb = getSupabase()
  let q = sb
    .from('mensajes').select(COLS_MSG_RAW).eq('cuenta', CUENTA).eq('phone_id', canal)
    .like('telefono', `%${t9}`)
  // ⚠️ `lte` y NO `lt`, a propósito. Dos mensajes pueden compartir el mismo
  // segundo (WhatsApp da la hora al segundo y la gente manda varios seguidos).
  // Con `lt`, los que empatan en la fecha del borde se perderían PARA SIEMPRE y
  // sin que nadie se entere. Con `lte` algunos vuelven repetidos, y eso se
  // deduplica en el navegador (`fusionarHilo`). Un duplicado es invisible; un
  // hueco es un mensaje de un cliente que desaparece.
  if (antesDe) q = q.lte('fecha', antesDe)
  const { data, error } = await q
    .order('fecha', { ascending: false }).limit(limite)
  if (error) throw error
  const msgs = (data || []).reverse().map(toMensaje).filter(pintable)
  return await conPedidosResueltos(msgs, data || [])
}

/**
 * Le pone nombre y foto a los pedidos del catalogo de WhatsApp.
 *
 * Meta manda SOLO el `product_retailer_id` en un pedido: el chat mostraba
 * "1 x $35.00 (44500256129117)" y nadie sabia que se habia vendido. Aca se
 * resuelve contra el catalogo del CRM y, si no esta, contra Meta.
 * El porque y los numeros, en lib/catalogo.js.
 *
 * Solo corre si el hilo TIENE un pedido: son raros (20 en dos meses entre las
 * dos cuentas), asi que abrir un chat normal no paga nada.
 */
async function conPedidosResueltos(msgs, filas) {
  const crudoPorId = new Map(filas.map((f) => [f.wa_message_id, f.raw]))
  const conPedido = msgs.filter((m) => m.tipo === 'order' && crudoPorId.get(m.id)?.order)
  // 🛍️ El cliente escribió desde una tarjeta (carrusel o catálogo): Meta manda el
  // producto en `context.referred_product`. Mismo trato que los pedidos.
  const conProducto = msgs.filter((m) => crudoPorId.get(m.id)?.context?.referred_product?.product_retailer_id)
  if (!conPedido.length && !conProducto.length) return msgs
  await Promise.all([
    ...conPedido.map(async (m) => {
      // Nunca tumba el hilo: si la resolucion falla, el mensaje se queda como
      // estaba (con su id a la vista), que es lo honesto.
      m.pedido = await pedidoDeMensaje(crudoPorId.get(m.id)).catch(() => null)
    }),
    ...conProducto.map(async (m) => {
      const rp = crudoPorId.get(m.id).context.referred_product
      const retailerId = String(rp.product_retailer_id)
      const mapa = await resolverProductos(String(rp.catalog_id || ''), [retailerId]).catch(() => new Map())
      const p = mapa.get(retailerId)
      m.productoReferido = { retailerId, nombre: p?.nombre || '', imagen: p?.imagen || '' }
    }),
  ])
  return msgs
}

/**
 * Empaqueta una lectura en páginas para saltar el tope de 1000 filas por
 * request de PostgREST. Es la SEGUNDA vez que este límite muerde este
 * archivo — la primera fue `getContactosSupabase`, arriba, que ya pagina
 * así. La próxima vez que se toque este archivo hay que revisar TODAS las
 * lecturas con `.limit(...)`, no asumir que la que se está mirando es la
 * única que corta en 1000.
 *
 * `fetchPage(from, to)` trae una página cruda (0-indexed, inclusive). Se
 * acumula hasta juntar `limite` filas o hasta que una página vuelva más
 * corta de lo pedido — ahí no quedan más filas que traer. Función PURA (no
 * toca Supabase) a propósito: así se puede probar el corte de páginas con un
 * `fetchPage` falso, sin red — ver tests/inbox-supabase.test.js.
 */
/**
 * Las filas de `inbox.bandeja` agrupadas por teléfono: { telefono → [filas] }.
 * Alimenta a CONTACTOS, que es la AGENDA y por eso no tiene canal propio.
 *
 * ⚠️ PAGINADO A PROPÓSITO. IND tiene 3.873 filas de bandeja y PostgREST corta en
 * 1.000 **ignorando un `.limit()` mayor y sin avisar**. Sin `paginarLimite` esto
 * devolvería 1.000 filas calladito y ~2.900 clientes quedarían sin canal — o sea,
 * el mismo bug que vinimos a arreglar, servido desde el otro lado.
 *
 * El orden es (telefono, phone_id) porque tiene que ser TOTAL: ordenar por algo
 * que empata pierde filas entre página y página.
 */
export async function getBandejasPorTelefonoSupabase() {
  const sb = getSupabase()
  const filas = await paginarLimite(async (from, to) => {
    const { data, error } = await sb
      .from('bandeja')
      .select('telefono, phone_id, estado, ultimo_entrante_at, ultimo_mensaje_at')
      .eq('cuenta', CUENTA)
      .order('telefono', { ascending: true })
      .order('phone_id', { ascending: true })
      .range(from, to)
    if (error) throw error
    return data
  })
  const mapa = new Map()
  for (const f of filas) {
    const arr = mapa.get(f.telefono)
    if (arr) arr.push(f)
    else mapa.set(f.telefono, [f])
  }
  return mapa
}

/**
 * Las dos marcas de tiempo que definen "el estado de este inbox". Alimentan el
 * ETag de /api/inbox-sync (ver lib/version-inbox.js).
 *
 * Son dos `max()` sobre índices dedicados: medido con EXPLAIN ANALYZE, 5,4 ms
 * contra los ~8 viajes del ciclo completo. Esa es toda la gracia — preguntar
 * "¿cambió algo?" tiene que costar mucho menos que traer la respuesta.
 *
 * ⚠️ Devuelve `[null, null]` si algo falla, NUNCA lanza: la versión es una
 * optimización, y quedarse sin ella significa mandar todo (que es lo correcto),
 * no romper el inbox.
 */
export async function versionInboxSupabase() {
  const sb = getSupabase()
  try {
    const [b, c, a] = await Promise.all([
      // ☠️ SIN filtrar por canal, a propósito. El payload lleva `pendientes` de
      // TODOS los números —es lo que alimenta el contador del botón de la otra
      // bandeja—, así que un mensaje que entra por el otro número TIENE que
      // invalidar esta versión. Filtrando por canal, ese contador se congelaba y
      // los mensajes de la otra bandeja quedaban invisibles: el bug más
      // reincidente de este inbox, servido desde un lado nuevo.
      sb.from('bandeja').select('actualizado_en')
        .eq('cuenta', CUENTA)
        .order('actualizado_en', { ascending: false }).limit(1).maybeSingle(),
      sb.from('conversaciones').select('updated_at')
        .eq('cuenta', CUENTA)
        .order('updated_at', { ascending: false }).limit(1).maybeSingle(),
      // Los acuses (✓/✓✓/leído) cuentan AGRUPADOS en ventanas de 30 s: ver
      // acuseAgrupado. Sin filtrar por canal, por lo mismo que la de arriba.
      sb.from('bandeja').select('acuse_en')
        .eq('cuenta', CUENTA)
        .order('acuse_en', { ascending: false, nullsFirst: false }).limit(1).maybeSingle(),
    ])
    // Un error de cualquiera de las dos = no sabemos → se manda todo.
    //
    // ⚠️ Pero SE DICE por qué. La primera versión de esto se tragaba el error en
    // silencio, y cuando el ETag no cortaba nada no había forma de saber si era
    // porque el inbox estaba ocupado o porque la consulta fallaba. Un fallback
    // seguro que no deja rastro es el mismo pecado que venimos persiguiendo.
    if (b.error || c.error || a.error) {
      console.error('[versionInbox] bandeja:', b.error?.message || 'ok',
                    '| conversaciones:', c.error?.message || 'ok',
                    '| acuses:', a.error?.message || 'ok')
      return [null, null]
    }
    return [
      b.data?.actualizado_en || null,
      c.data?.updated_at || null,
      acuseAgrupado(a.data?.acuse_en, Date.now()),
    ]
  } catch (e) {
    console.error('[versionInbox] excepción:', e?.message)
    return [null, null]
  }
}

export async function paginarLimite(fetchPage, limite = Infinity, pageSize = 1000) {
  let from = 0
  const filas = []
  for (;;) {
    const restantes = limite - filas.length
    if (restantes <= 0) break
    const tope = Math.min(pageSize, restantes)
    const lote = await fetchPage(from, from + tope - 1)
    filas.push(...(lote || []))
    if (!lote || lote.length < tope) break
    from += tope
  }
  return filas
}

/**
 * Lista lateral: el ÚLTIMO mensaje de CADA conversación EN ESTE NÚMERO, sobre
 * todo el historial. Payload chico y no depende de una ventana.
 *
 * ⚠️ Usa `ultimos_mensajes_canal`, NO `ultimos_mensajes`. La diferencia importa:
 *
 * `ultimos_mensajes` es DISTINCT ON (cuenta, telefono) — una sola fila por
 * persona, con el phone_id de su ÚLTIMO mensaje. Al filtrarla por número, quien
 * escribió a los dos aparecía SOLO en la pestaña del que usó más recientemente y
 * **desaparecía de la otra**, aunque ahí tuviera cientos de mensajes.
 *
 * Medido el 10-ago-2026: 73 conversaciones de IND invisibles así. Lo destapó el
 * número de pruebas del dueño, que con 328 mensajes en el 9804 no salía ni
 * buscándolo en la pestaña del 9804.
 *
 * `ultimos_mensajes_canal` agrega phone_id a la clave: una fila por conversación
 * Y POR CANAL. La vista vieja se conserva porque la pestaña GENERAL de
 * wa-inbox-next quiere justo lo contrario — una sola fila por persona.
 *
 * ⚠️ SEGUNDA vuelta del mismo bug del tope de 1000: `.limit(limite)` con
 * limite=4000 se quedaba callado en las primeras 1000 filas por `fecha`, y
 * todo lo más viejo que eso —762 conversaciones en un canal de IND, medido el
 * 12-ago-2026— dejaba de existir para el navegador: no salía en la lista, no
 * se podía buscar ni contar. `getContactosSupabase` (arriba) ya había pisado
 * este mismo rastrillo. Se pagina con `paginarLimite`, igual que ahí.
 *
 * El orden de paginación NO puede ser solo `fecha DESC`: no es una clave
 * única (dos conversaciones pueden compartir el mismo timestamp) y Postgres
 * no promete el mismo desempate entre dos requests separados — con `.range`
 * partido en dos llamadas eso puede repetir una fila en las dos páginas y
 * saltarse otra, que es EXACTAMENTE el bug que se está arreglando. Se agrega
 * `telefono` como desempate: es la clave del DISTINCT ON de la vista (única
 * por conversación dentro de un canal), así que fecha+telefono es un orden
 * total y estable entre páginas. El orden final tampoco importa para la
 * pantalla: `lib/orden-bandeja.js` reordena la lista por timestamp en el
 * cliente antes de pintarla.
 */
// Sin tope: el 3326 ya iba en 3.725 de 4.000 (25-sep) y al llenarse los chats más
// viejos desaparecían de la bandeja sin aviso.
export async function getListaSupabase(limite = Infinity, canal = canalPorDefecto()) {
  const sb = getSupabase()
  const filas = await paginarLimite(async (from, to) => {
    const { data, error } = await sb
      // ⚠️ `lista_bandeja` es `ultimos_mensajes_canal` + LEFT JOIN a `bandeja`, o sea
    // el estado PEGADO a cada fila. Es LEFT: ninguna conversación puede
    // desaparecer por no tener fila de bandeja (cae a PENDIENTE, el lado seguro).
    //
    // IND puede leerla derecho porque NO tiene bandeja GENERAL: la lista siempre
    // viene filtrada a UN número, así que cada fila ya pertenece a un solo canal.
    // MANDI, que sí mezcla los dos en GENERAL, necesita además agrupar por
    // (cliente, número) — acá eso no hace falta.
    .from('lista_bandeja')
      // contexto_id y referral SON NECESARIOS: el último mensaje de cada chat sale de
      // acá, y sin ellos la cita del cliente y la tarjeta de pauta no se pintaban
      // justo en el mensaje más reciente (el que uno mira al probar).
      .select('wa_message_id, telefono, nombre, tipo, texto, media_url, fecha, direccion, media_id, botones, estado_entrega, contexto_id, referral, phone_id, estado_bandeja, ultimo_entrante_canal, origen_anuncio, pauta_vence_en')
      .eq('cuenta', CUENTA).eq('phone_id', canal)
      .order('fecha', { ascending: false })
      .order('telefono', { ascending: true }) // desempate estable, ver comentario arriba
      // ⚠️ `phone_id` va aunque hoy la lista sea de UN solo canal (y por eso
      // `telefono` ya alcanza). Es la defensa para el día que exista una bandeja
      // GENERAL: con filas de los dos números, `fecha + telefono` deja de ser
      // único y `.range()` puede repetir una fila y SALTARSE otra, que desaparece
      // del inbox sin avisar. En MANDI pasó tres veces en agosto, una con el
      // número de Rodrigo. Cuesta cero y evita el rastrillo de PostgREST.
      .order('phone_id', { ascending: true })
      .range(from, to)
    if (error) throw error
    return data
  }, limite)
  return filas.map(toMensaje).filter(pintable)
}

/**
 * Búsqueda de texto en TODO el historial (antes solo miraba lo que ya estaba
 * cargado en el navegador). Devuelve los mensajes que casan, más recientes primero.
 */
export async function buscarMensajesSupabase(q, limite = 300) {
  const term = String(q || '').trim()
  if (term.length < 2) return []
  const sb = getSupabase()
  const { data, error } = await sb
    .from('mensajes').select(COLS_MSG_RAW).eq('cuenta', CUENTA)
    .ilike('texto', `%${term}%`)
    .order('fecha', { ascending: false }).limit(limite)
  if (error) throw error
  return (data || []).map(toMensaje).filter(pintable)
}

/**
 * Un mensaje por wamid (para citas). IND compara por HASH: el context.id del entrante
 * y el id del citado son strings distintos pero con el MISMO hash interno.
 * 1º intenta match exacto; si no, escanea la ventana reciente comparando por hash.
 */
export async function getMensajeByIdSupabase(id) {
  if (!id) return null
  const sb = getSupabase()
  const { data: exacto } = await sb.from('mensajes').select('*').eq('wa_message_id', id).limit(1).maybeSingle()
  if (exacto) return toMensaje(exacto)
  const target = hashWamid(id)
  const { data } = await sb
    .from('mensajes').select('*').eq('cuenta', CUENTA)
    .order('fecha', { ascending: false }).limit(5000)
  for (const m of data || []) {
    if (hashWamid(m.wa_message_id) === target) return toMensaje(m)
  }
  return null
}

/**
 * Guarda un mensaje (entrante o saliente). Idempotente por wamid (ON CONFLICT).
 * Asegura la conversación y actualiza ultimo_mensaje_at.
 * @param m { id(wamid), telefono, nombre, tipo, mensaje, mediaUrl, timestamp,
 *           direccion('ENTRANTE'|'SALIENTE'), mediaId, respuestaIA, imagenProducto, contextoId, botones, referral, raw }
 */
export async function guardarMensajeSupabase(m) {
  const sb = getSupabase()
  const tel = String(m.telefono || '')
  const convId = await getConvId(tel, m.nombre, tel)
  const fila = {
    conversacion_id: convId,
    cuenta: CUENTA,
    telefono: tel,
    nombre: m.nombre || '',
    direccion: m.direccion || 'ENTRANTE',
    tipo: m.tipo || 'texto',
    texto: m.mensaje || '',
    media_url: m.mediaUrl || null,
    media_id: m.mediaId || null,
    respuesta_ia: m.respuestaIA || null,
    foto_ia: m.imagenProducto || null,
    contexto_id: m.contextoId || null,
    botones: m.botones || null,   // requiere columna `botones` (text) en inbox.mensajes
    referral: m.referral || null, // datos del anuncio (pauta) — columna `referral` (jsonb)
    raw: m.raw || null,           // respaldo: objeto crudo del mensaje tal cual de Meta (jsonb)
    // Canal: por QUÉ número de los nuestros entró o salió. Sin esto, al sumar un
    // segundo número las conversaciones de los dos quedan mezcladas y es imposible
    // saber por cuál responder. Sale de value.metadata.phone_number_id del webhook.
    phone_id: m.phoneId || null,
    wa_message_id: m.id || null,
    fecha: m.timestamp ? new Date(m.timestamp).toISOString() : new Date().toISOString(),
  }
  // Idempotente: si el wamid ya existe, no duplica.
  //
  // ☠️ Pero `ignoreDuplicates` significa GANA EL QUE LLEGA PRIMERO, y Meta manda
  // el MISMO wamid dos veces: primero un placeholder `unsupported` y ~0,4 s
  // después el mensaje de verdad, con su texto y su referral de pauta. Sin las
  // reparaciones de abajo, el placeholder se quedaba con el puesto: 135 mensajes
  // en 60 días quedaron como "no podemos mostrar" y 128 perdieron el anuncio del
  // que venía el cliente. El porqué y los números, en lib/reentrega.js.
  //
  // `.select()` distingue INSERTADA de YA EXISTÍA: con resolution=ignore-duplicates
  // PostgREST emite ON CONFLICT DO NOTHING ... RETURNING, que en un choque
  // devuelve CERO filas (verificado contra la base, no supuesto). Así el camino
  // caro corre solo en la reentrega y no en cada mensaje del webhook, que es la
  // ruta más caliente de las dos apps.
  const q = m.id
    ? sb.from('mensajes').upsert(fila, { onConflict: 'wa_message_id', ignoreDuplicates: true }).select('wa_message_id')
    : sb.from('mensajes').insert(fila)
  const { data, error } = await q
  if (error && !/duplicate key/i.test(error.message)) throw error

  // El wamid ya existía → lo guardado puede ser PEOR que lo que acaba de llegar.
  //
  // Si `data` no vino como se esperaba se asume que ya existía y se intenta
  // reparar igual: las guardias de cada reparación lo vuelven un no-op
  // inofensivo, y equivocarse hacia este lado cuesta una consulta — hacia el
  // otro cuesta el mensaje de un cliente.
  if (m.id && !(Array.isArray(data) && data.length > 0)) {
    for (const rep of reparacionesDeReentrega(fila)) {
      let r = sb.from('mensajes').update(rep.set).eq('cuenta', CUENTA).eq('wa_message_id', m.id)
      // La GUARDIA va en el WHERE, no en un `if` de JavaScript: los dos webhooks
      // llegan con 0,4 s de diferencia y pueden solaparse. Que decida Postgres.
      for (const [col, val] of Object.entries(rep.donde)) {
        r = val === null ? r.is(col, null) : r.eq(col, val)
      }
      const { error: errRep } = await r
      // Sin catch mudo a propósito: si esto fallara en silencio volveríamos al
      // bug de origen, que estuvo dos meses sin que nadie lo notara.
      if (errRep) throw errRep
    }
  }
  // Refrescar ultimo_mensaje_at (cualquier dirección) y, solo si es ENTRANTE,
  // ultimo_entrante_at → base exacta de la ventana 24h y de la reactivación.
  // QUÉ se actualiza y POR QUÉ vive en `patchesDeMensaje` (lib/bandeja.js), como
  // función pura y con pruebas: es la lógica que mató 209 mensajes en agosto y no
  // podía seguir enterrada entre dos `await` donde nadie la puede ejercitar.
  //
  // Resumen: solo un ENTRANTE dice por dónde habla el cliente; un saliente dice por
  // dónde hablamos nosotros, que no sirve para decidir por dónde responder. La
  // versión vieja de esta línea reescribía el canal con CUALQUIER mensaje, así que
  // el primer envío por el número equivocado contaminaba la ficha y arrastraba a
  // todos los de atrás — a un cliente le fallaron 25 seguidos.
  const { conv: patchConv, bandeja: patchBandeja, noSacarDePendiente } = patchesDeMensaje(fila)

  // La conversación y la bandeja DE ESTE CANAL (lo que permite que un cliente esté
  // pendiente por un número y atendido por el otro), en UNA llamada a la base:
  // `inbox.aplicar_mensaje` (20-nov-2026). Antes eran un `update` + un `upsert`
  // sueltos, y eso no podía:
  //   · impedir que las horas RETROCEDAN (un mensaje que llega tarde o una
  //     reentrega de Meta bajaba el chat en la lista y corría la ventana de 24 h);
  //   · archivar el aviso de cambio de número SIN sacar de PENDIENTE a un cliente
  //     que ya había escrito: la condición tiene que ir en el mismo UPDATE.
  // QUÉ se cambia lo sigue decidiendo `patchesDeMensaje` (con pruebas); la base
  // solo lo aplica.
  //
  // No va envuelto en un catch mudo a propósito: si esto fallara en silencio, la
  // conversación desaparecería de su bandeja y el cliente se volvería invisible —
  // el bug más reincidente de este inbox. Que reviente y se vea.
  const { error: errAplicar } = await sb.rpc('aplicar_mensaje', {
    p_conv_id: convId,
    p_cuenta: CUENTA,
    p_telefono: canonTel(fila.telefono) || String(fila.telefono),
    p_phone_id: patchBandeja ? String(fila.phone_id) : null,
    p_fecha: patchConv.ultimo_mensaje_at || null,
    p_entrante: 'ultimo_entrante_at' in patchConv,
    p_estado: patchBandeja?.estado ?? null,
    p_no_sacar_de_pendiente: !!noSacarDePendiente,
  })
  if (errAplicar) throw errAplicar

  // ── EL CLIENTE SE MUDÓ DE TELÉFONO ─────────────────────────────────────────
  // Meta avisa por `system` que alguien cambió de número, y ahí su historial
  // queda PARTIDO: lo viejo bajo el teléfono anterior, lo nuevo bajo el otro, y
  // nadie los conecta. 38 casos, 31 en el último mes.
  //
  // El chat VIEJO ya dice a dónde se fue (etiqueta en wa-mensaje.js). Acá se
  // cierra la otra mitad: al número NUEVO se le deja un mensaje diciendo de
  // dónde viene esa persona.
  //
  // ⚠️ Entra como ENTRANTE pero va a ARCHIVADO, no a PENDIENTES (y el aviso del
  // chat viejo también): regla de Rodrigo del 12-nov-2026, que reemplaza a la
  // anterior. Lo decide `patchesDeMensaje` (lib/bandeja.js) mirando el `raw`.
  //
  // Recursivo a propósito: pasa por este mismo guardado para que la conversación
  // se cree y la bandeja se actualice igual que con cualquier mensaje. No hay
  // bucle: la nota lleva otro tipo en su `raw` y no vuelve a disparar otra
  // (fijado por prueba en tests/cambio-numero.test.js).
  const nota = notaParaNumeroNuevo(m)
  if (nota) await guardarMensajeSupabase(nota)

  return { ok: true }
}

/**
 * Respaldo crudo (estilo histórico de Make): guarda el POST COMPLETO del webhook
 * de Meta tal cual, antes de parsear, en inbox.webhook_eventos. Best-effort:
 * nunca debe frenar el 200 a Meta; los errores se logean y se tragan.
 * @param payload el body completo del webhook (req.json())
 */
export async function guardarEventoCrudoSupabase(payload) {
  try {
    const sb = getSupabase()
    // Extrae wamids y clasifica el tipo de evento para poder buscar/filtrar luego.
    const wamids = []
    let hayMsgs = false, hayStatus = false
    for (const entry of payload?.entry || []) {
      for (const change of entry?.changes || []) {
        const v = change?.value || {}
        for (const m of v?.messages || []) { hayMsgs = true; if (m?.id) wamids.push(String(m.id)) }
        if ((v?.statuses || []).length) hayStatus = true
      }
    }
    const tipo = hayMsgs && hayStatus ? 'mixto' : hayMsgs ? 'mensajes' : hayStatus ? 'statuses' : 'otro'
    const { error } = await sb.from('webhook_eventos').insert({
      cuenta: CUENTA,
      tipo_evento: tipo,
      wamids: wamids.length ? wamids : null,
      payload,
    })
    if (error) throw error
    return { ok: true }
  } catch (e) {
    console.error('[webhook_eventos] respaldo crudo falló:', e.message)
    return { ok: false }
  }
}

/** ¿Ya existe un mensaje con ese wamid? (dedup del webhook). */
export async function existeWamidSupabase(wamid) {
  if (!wamid) return false
  const sb = getSupabase()
  const { data } = await sb.from('mensajes').select('mensaje_id').eq('wa_message_id', wamid).maybeSingle()
  return Boolean(data)
}

/** Historial [{role,content}] para el bot IA (equivale a /api/conversacion). */
export async function getConversacionSupabase(telefono, limite = 40) {
  const sb = getSupabase()
  const t9 = soloDigitos(telefono).slice(-9)
  if (t9.length < 9) return []
  // ☠️ Antes traía TODOS los mensajes de la cuenta y filtraba el teléfono en
  // memoria: PostgREST corta en 1000, así que llegaban los 1000 MÁS VIEJOS de toda
  // la cuenta y cualquier cliente reciente quedaba con historial vacío para la IA.
  const { data, error } = await sb
    .from('mensajes').select('telefono, direccion, texto, fecha').eq('cuenta', CUENTA)
    .like('telefono', `%${t9}`)
    .order('fecha', { ascending: false }).limit(1000)
  if (error) throw error
  const delTel = (data || []).reverse().filter((m) => soloDigitos(m.telefono).slice(-9) === t9 && String(m.texto || '').trim()
    && String(m.direccion).toUpperCase() !== 'INTERNO') // el aviso del CRM no lo escribió el cliente
  const turnos = []
  for (const m of delTel) {
    const role = String(m.direccion).toUpperCase() === 'SALIENTE' ? 'assistant' : 'user'
    if (turnos.length && turnos[turnos.length - 1].role === role) {
      turnos[turnos.length - 1].content += '\n' + m.texto
    } else {
      turnos.push({ role, content: m.texto })
    }
  }
  const recorte = turnos.slice(-limite)
  if (recorte.length && recorte[recorte.length - 1].role === 'user') recorte.pop() // el último user es el actual
  return recorte
}

// ─── Respuestas rápidas ──────────────────────────────────────────────────────

function toRespuesta(r) {
  const imgs = Array.isArray(r.imagenes) ? r.imagenes : []
  const obj = { id: r.id, text: r.texto || '', imageUrl: imgs[0] || '' }
  for (let k = 2; k <= 10; k++) obj[`imageUrl${k}`] = imgs[k - 1] || ''
  obj.botones = (Array.isArray(r.botones) ? r.botones : []).slice(0, 3)
  // 🛍️ Carrusel de productos (lib/carrusel.js): [{ retailerId, nombre, precio, foto }].
  // [] = sin carrusel. Productos O botones, nunca los dos.
  obj.carrusel = Array.isArray(r.carrusel) ? r.carrusel : []
  // Audios guardados en la respuesta (OGG/Opus): salen como NOTA DE VOZ.
  obj.audios = (Array.isArray(r.audios) ? r.audios : []).filter(Boolean)
  // La lista ORDENADA (fotos y audios mezclados como los cargó el vendedor). Es la
  // que manda al enviar; `imagenes`/`imageUrlN` quedan de respaldo para las
  // respuestas viejas. Ver lib/adjuntos-respuesta.js.
  obj.adjuntos = Array.isArray(r.adjuntos) ? r.adjuntos : []
  // Botón del panel donde se ve (lib/grupos-respuestas.js). '' = sin grupo.
  obj.grupo = r.grupo || ''
  // 📝 Formulario de WhatsApp que sale con el texto (lib/formularios.js). '' = ninguno.
  // Se pone desde la base; editar la respuesta en el panel no lo toca.
  obj.formulario = r.formulario || ''
  return obj
}

export async function getRespuestasSupabase() {
  const sb = getSupabase()
  // Orden explicito: antes no habia ninguno y el resultado era el que Postgres
  // devolvia por casualidad, que podia cambiar solo entre recargas. El desempate
  // por fecha va DESCENDENTE para no contradecir que lo nuevo entra arriba.
  const { data, error } = await sb
    .from('respuestas_rapidas').select('*').eq('cuenta', CUENTA).eq('activo', true)
    .order('orden', { ascending: true })
    .order('fecha', { ascending: false })
  if (error) throw error
  // ⚠️ El filtro mira si hay ALGO que mandar, no solo texto.
  //
  // Antes exigía texto, y desde que una respuesta puede ser solo un audio o solo
  // fotos, eso las habría hecho desaparecer de la lista sin decir nada — el mismo
  // patrón del filtro que escondió conversaciones enteras: lo que no encaja en el
  // molde no se avisa, se borra de la vista.
  const hayAlgo = (r) => String(r.texto || '').trim()
    || (Array.isArray(r.audios)   && r.audios.filter(Boolean).length)
    || (Array.isArray(r.imagenes) && r.imagenes.filter(Boolean).length)
  return (data || []).filter(hayAlgo).map(toRespuesta)
}

function imgsFromExtras(imagenUrl, extras = {}) {
  const imgs = [imagenUrl || '']
  for (let k = 2; k <= 10; k++) imgs.push(extras[`imagenUrl${k}`] || '')
  return imgs.map((s) => String(s || '')).filter((s, i) => i === 0 || s) // conserva pos1 aunque vacía
}
/** Audios de una respuesta rápida. Se aceptan varios por si hicieran falta. */
function audiosFrom(extras = {}) {
  const a = Array.isArray(extras.audios) ? extras.audios : (extras.audioUrl ? [extras.audioUrl] : [])
  return a.map((s) => String(s || '').trim()).filter(Boolean)
}

/**
 * Qué se guarda de los adjuntos: la lista ORDENADA y, en paralelo, la lista vieja
 * de solo fotos.
 *
 * La doble escritura es a propósito: `imagenes` es lo que leen las respuestas
 * creadas antes de esto, y dejar de escribirla las dejaría sin fotos.
 */
function adjuntosParaGuardar(imagenUrl, extras = {}) {
  if (Array.isArray(extras.adjuntos) && extras.adjuntos.length) {
    const g = guardarAdjuntos(extras.adjuntos)
    return { adjuntos: g.adjuntos, imagenes: g.imagenes, audios: g.adjuntos.filter(a => a.tipo === 'audio').map(a => a.url) }
  }
  const imgs = imgsFromExtras(imagenUrl, extras).filter(Boolean)
  const auds = audiosFrom(extras)
  const g = guardarAdjuntos([
    ...imgs.map(url => ({ tipo: 'imagen', url })),
    ...auds.map(url => ({ tipo: 'audio', url })),
  ])
  return { adjuntos: g.adjuntos, imagenes: imgsFromExtras(imagenUrl, extras), audios: auds }
}

// El grupo solo se escribe si el llamador lo MANDA: un guardado viejo que no lo mande no debe borrarlo.
// '' o desconocido = sin grupo (null).
function grupoPatch(extras = {}) {
  if (!Object.prototype.hasOwnProperty.call(extras, 'grupo')) return {}
  return { grupo: normalizarGrupo(extras.grupo) || null }
}
// 🛍️ El carrusel solo se escribe si el llamador lo MANDA (como el grupo): la tabla
// es de MANDI e IND, y un guardado que no sabe de carruseles no debe borrarlo.
// Con carrusel, los botones se vacían: Meta no deja botones en un carrusel.
function carruselPatch(extras = {}) {
  if (!Object.prototype.hasOwnProperty.call(extras, 'carrusel')) return {}
  const lista = (Array.isArray(extras.carrusel) ? extras.carrusel : [])
    .filter((p) => p && String(p.retailerId || '').trim())
    .slice(0, 10)
    .map((p) => ({ retailerId: String(p.retailerId).trim(), nombre: String(p.nombre || ''), precio: String(p.precio || ''), foto: String(p.foto || '') }))
  return lista.length >= 2 ? { carrusel: lista, botones: [] } : { carrusel: null }
}
function botonesFrom(extras = {}) {
  const b = Array.isArray(extras.botones) ? extras.botones : (extras.botones ? String(extras.botones).split('|') : [])
  return b.map((s) => String(s).trim()).filter(Boolean).slice(0, 3)
}

export async function addRespuestaSupabase(id, texto, imagenUrl, extras = {}) {
  const sb = getSupabase()
  const fila = {
    cuenta: CUENTA, id, texto,
    ...adjuntosParaGuardar(imagenUrl, extras),
    botones: botonesFrom(extras),
    ...carruselPatch(extras),
    ...grupoPatch(extras),
    activo: true,
  }
  // Una respuesta NUEVA entra PRIMERA: el orden menor que exista, menos uno. Puede
  // quedar negativo y da igual, solo se usa para ordenar; el primer reordenamiento
  // manual renumera desde 0.
  //
  // Si la fila YA existe no se toca el orden. Sin esta comprobacion, editar el texto
  // mandaria la respuesta arriba: corriges una tilde y se te desordena la lista.
  const { data: existe } = await sb
    .from('respuestas_rapidas').select('id')
    .eq('cuenta', CUENTA).eq('id', id).maybeSingle()
  if (!existe) {
    const { data: menor } = await sb
      .from('respuestas_rapidas').select('orden').eq('cuenta', CUENTA)
      .order('orden', { ascending: true }).limit(1).maybeSingle()
    fila.orden = (Number.isFinite(menor?.orden) ? menor.orden : 0) - 1
  }
  const { error } = await sb.from('respuestas_rapidas')
    .upsert(fila, { onConflict: 'cuenta,id' })
  if (error) throw error
  return { ok: true }
}

// Editar NO reordena. Escribe los campos de contenido y deja `orden` como estaba.
export async function editRespuestaSupabase(id, texto, imagenUrl, extras = {}) {
  const sb = getSupabase()
  // Se pide `select` sobre el propio update (no un select aparte antes) para saber
  // en el mismo viaje si la fila existia. Hace falta: la interfaz mete la respuesta
  // nueva en el estado local ANTES de que el alta termine de guardarse (alta
  // optimista), y el boton de editar ya queda activo sobre esa fila. Si el usuario
  // edita y guarda en esa ventana, este `update` no encuentra ninguna fila y, sin
  // este chequeo, seria un no-op silencioso: el alta llegaria despues con el texto
  // ORIGINAL y pisaria la correccion sin que nadie se entere.
  const { data, error } = await sb.from('respuestas_rapidas').update({
    texto,
    ...adjuntosParaGuardar(imagenUrl, extras),
    botones: botonesFrom(extras),
    ...carruselPatch(extras),
    ...grupoPatch(extras),
    activo: true,
  }).eq('cuenta', CUENTA).eq('id', id).select('id')
  if (error) throw error
  if (!data || !data.length) {
    // La fila todavia no existia: crearla es lo correcto (es lo que hacia el
    // upsert de antes) y `addRespuestaSupabase` ya calcula el `orden` de una
    // respuesta nueva (la menor menos uno). No reintroduce el problema del orden:
    // cuando la fila SI existe -el caso normal de editar- este camino no se toma.
    return addRespuestaSupabase(id, texto, imagenUrl, extras)
  }
  return { ok: true }
}
export async function deleteRespuestaSupabase(id) {
  const sb = getSupabase()
  const { error } = await sb.from('respuestas_rapidas').delete().eq('cuenta', CUENTA).eq('id', id)
  if (error) throw error
  return { ok: true }
}

/**
 * Reescribe el orden completo: `ids` en su nuevo orden -> orden = 0,1,2...
 * Se manda la lista entera (y no "intercambia estas dos") a proposito: asi no
 * quedan huecos ni empates, que es lo que volvia impredecible el orden. Con una
 * docena de filas el coste es irrelevante, y repetir la misma llamada deja lo mismo.
 */
export async function reordenarRespuestasSupabase(ids) {
  const sb = getSupabase()
  const lista = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean)
  if (!lista.length) return { ok: true, actualizadas: 0 }
  for (let i = 0; i < lista.length; i++) {
    const { error } = await sb.from('respuestas_rapidas')
      .update({ orden: i }).eq('cuenta', CUENTA).eq('id', lista[i])
    if (error) throw error
  }
  return { ok: true, actualizadas: lista.length }
}

// ─── Entregas fallidas ───────────────────────────────────────────────────────

/**
 * Mensajes que NO le llegaron al cliente desde `desdeISO`, con el motivo real de
 * Meta y el otro número por el que sí se le puede escribir.
 *
 * El código del error NO está en `inbox.mensajes` (ahí solo queda 'failed'): vive
 * dentro del payload crudo del webhook. El cruce lo hace la rpc.
 */
export async function getEntregasFallidasSupabase(desdeISO) {
  const sb = getSupabase()
  const { data, error } = await sb.rpc('entregas_fallidas', {
    p_cuenta: CUENTA,
    p_desde: desdeISO,
  })
  if (error) throw error
  return data || []
}

/**
 * Marca de agua del aviso de fallidos: hasta qué momento ya se avisó.
 *
 * Vive en `inbox.app_config` para que sobreviva a los despliegues. Sin marca, la
 * primera corrida mira solo la última hora: al encender esto por primera vez no
 * tiene sentido avisar de los 14 mensajes que murieron en agosto — eso ya se sabe
 * y llenaría el aviso de historia vieja justo cuando hay que aprender a leerlo.
 */
/**
 * Enfriamiento del aviso de firma sospechosa. Vive en `inbox.app_config` para
 * sobrevivir a los despliegues (una variable en memoria no sirve: cada
 * invocación serverless arranca limpia y avisaría siempre).
 *
 * ⚠️ Sin esto, un atacante que postee en bucle genera un Telegram por request.
 * IND recibe 2.684 webhooks al día: la alarma se volvería ruido en minutos y
 * nadie la miraría cuando importa.
 */
export async function getMarcaAvisoFirmaSupabase() {
  const sb = getSupabase()
  const { data } = await sb.from('app_config').select('valor')
    .eq('clave', `ultimo_aviso_firma_${CUENTA}`).maybeSingle()
  return data?.valor || null
}

export async function setMarcaAvisoFirmaSupabase(iso) {
  const sb = getSupabase()
  const { error } = await sb.from('app_config')
    .upsert({ clave: `ultimo_aviso_firma_${CUENTA}`, valor: String(iso) }, { onConflict: 'clave' })
  if (error) throw error
  return { ok: true }
}

export async function getMarcaAvisoFallidosSupabase() {
  const sb = getSupabase()
  const { data } = await sb.from('app_config').select('valor')
    .eq('clave', `ultimo_aviso_fallidos_${CUENTA}`).maybeSingle()
  return data?.valor || null
}

export async function setMarcaAvisoFallidosSupabase(iso) {
  const sb = getSupabase()
  const { error } = await sb.from('app_config')
    .upsert({ clave: `ultimo_aviso_fallidos_${CUENTA}`, valor: String(iso) }, { onConflict: 'clave' })
  if (error) throw error
  return { ok: true }
}

// ── POSIBLES PAGOS SIN PEDIDO ──────────────────────────────────────────────
// Ver lib/pagos-sin-pedido.js para el porqué y los números. La consulta vive en
// la base (`inbox.pagos_sin_pedido`) porque cruza `inbox.mensajes` con
// `crm.pedidos` y eso no se arma con el cliente de Supabase.
export async function getPagosSinPedidoSupabase(desdeIso) {
  const sb = getSupabase()
  const { data, error } = await sb.rpc('pagos_sin_pedido', {
    p_cuenta: CUENTA,
    p_desde: desdeIso,
  })
  if (error) throw error
  return data || []
}

// Hasta cuándo se avisó. Sin esto el aviso repetiría los mismos casos cada día y
// se aprendería a ignorarlo — que es como muere un aviso.
export async function getMarcaAvisoPagosSupabase() {
  const sb = getSupabase()
  const { data } = await sb.from('app_config').select('valor')
    .eq('clave', `ultimo_aviso_pagos_${CUENTA}`).maybeSingle()
  return data?.valor || null
}

export async function setMarcaAvisoPagosSupabase(iso) {
  const sb = getSupabase()
  const { error } = await sb.from('app_config')
    .upsert({ clave: `ultimo_aviso_pagos_${CUENTA}`, valor: String(iso) }, { onConflict: 'clave' })
  if (error) throw error
  return { ok: true }
}

// ════════════════════════════════════════════════════════════════════════
// FLUJOS — puerto desde MANDI el 15-sep-2026 (mismas tablas, separadas por
// `cuenta`). La marca de 24 h reutiliza `conversaciones.ultima_receta_at`.
// ════════════════════════════════════════════════════════════════════════

// ── Tope de un disparo de flujo por cliente cada 24 h ────────────────────────────────────────
// Marca "a este cliente ya le salió una receta" ANTES de enviar, con guardia en el
// WHERE: si Meta reentrega el mismo webhook (pasa: ver lib/reentrega.js), el
// segundo proceso no encuentra fila que tocar y NO manda el paquete otra vez.
export async function marcarRecetaSupabase(telefono, ahoraIso = new Date().toISOString()) {
  const sb = getSupabase()
  const tel = canonTel(telefono) || String(telefono)
  const limite = new Date(Date.parse(ahoraIso) - 24 * 3600 * 1000).toISOString()
  const { data, error } = await sb
    .from('conversaciones')
    .update({ ultima_receta_at: ahoraIso })
    .eq('cuenta', CUENTA).eq('telefono', tel)
    .or(`ultima_receta_at.is.null,ultima_receta_at.lt.${limite}`)
    .select('conversacion_id')
  if (error) throw error
  return { ok: true, marcado: (data || []).length > 0 }
}

export async function getAnunciosResumenSupabase() {
  const sb = getSupabase()
  const { data, error } = await sb.rpc('anuncios_resumen', { p_cuenta: CUENTA })
  if (error) throw error
  return data || []
}

// ── FLUJOS (creador visual de nodos) ────────────────────────────────────────
// Ver docs/superpowers/specs/2026-09-15-flujos-lienzo-design.md. `grafo` es el
// borrador que se edita; `grafo_vivo` es la copia que corre (solo cambia al
// Publicar/Despublicar, nunca al Guardar).
export async function getFlujosSupabase() {
  const sb = getSupabase()
  const { data, error } = await sb.from('flujos')
    .select('flujo_id, nombre, publicado, grafo, grafo_vivo, creado_at, actualizado_at')
    .eq('cuenta', CUENTA).order('actualizado_at', { ascending: false })
  if (error) throw error
  return data || []
}

// Solo lo que el motor necesita para elegir y correr un flujo (el webhook no
// tiene por qué cargar el borrador de cada uno).
export async function getFlujosPublicadosSupabase() {
  const sb = getSupabase()
  // ☠️ `publicado` VA en el select aunque el WHERE ya filtre por él: tanto
  // `elegirFlujo` como `choquesDeDisparador` (lib/flujo.js) descartan la fila que
  // no traiga `f.publicado`. Sin la columna, esta consulta devuelve filas que el
  // motor tira TODAS y ningún flujo corre — en silencio, porque no hay error.
  const { data, error } = await sb.from('flujos')
    .select('flujo_id, nombre, publicado, grafo_vivo')
    .eq('cuenta', CUENTA).eq('publicado', true)
  if (error) throw error
  return data || []
}

// Upsert por flujo_id: con id -> update (la fila tiene que ser de esta cuenta);
// sin id -> insert. `publicado`/`grafo_vivo` nunca se tocan acá: eso es Publicar.
export async function guardarFlujoSupabase({ flujo_id, nombre, grafo }) {
  const sb = getSupabase()
  if (flujo_id) {
    const { data, error } = await sb.from('flujos')
      .update({ nombre, grafo })
      .eq('cuenta', CUENTA).eq('flujo_id', flujo_id)
      .select('flujo_id, nombre, publicado, grafo, grafo_vivo, creado_at, actualizado_at')
      .single()
    if (error) throw error
    return data
  }
  const { data, error } = await sb.from('flujos')
    .insert({ cuenta: CUENTA, nombre, grafo })
    .select('flujo_id, nombre, publicado, grafo, grafo_vivo, creado_at, actualizado_at')
    .single()
  if (error) throw error
  return data
}

// publicado=true copia grafo -> grafo_vivo (lo que corre pasa a ser lo último
// guardado); false limpia grafo_vivo (despublicar deja el borrador intacto).
export async function setPublicadoFlujoSupabase(flujo_id, publicado) {
  const sb = getSupabase()
  if (publicado) {
    const { data: fila, error: errLectura } = await sb.from('flujos')
      .select('grafo').eq('cuenta', CUENTA).eq('flujo_id', flujo_id).single()
    if (errLectura) throw errLectura
    const { error } = await sb.from('flujos')
      .update({ publicado: true, grafo_vivo: fila.grafo })
      .eq('cuenta', CUENTA).eq('flujo_id', flujo_id)
    if (error) throw error
  } else {
    const { error } = await sb.from('flujos')
      .update({ publicado: false, grafo_vivo: null })
      .eq('cuenta', CUENTA).eq('flujo_id', flujo_id)
    if (error) throw error
  }
  return { ok: true }
}

export async function borrarFlujoSupabase(flujo_id) {
  const sb = getSupabase()
  const { error } = await sb.from('flujos').delete()
    .eq('cuenta', CUENTA).eq('flujo_id', flujo_id)
  if (error) throw error
  return { ok: true }
}

// ── FLUJOS Fase B: estado por cliente + bitácora ────────────────────────────
// Un cliente está en UN flujo a la vez: PK (cuenta, telefono). El teléfono se
// guarda canónico, igual que conversaciones.telefono, para que el mismo cliente
// escrito con o sin 593 caiga en la misma fila.
const telEstado = (telefono) => canonTel(telefono) || String(telefono || '')
const COLS_ESTADO = 'telefono, flujo_id, nodo_id, esperando, puerto_tiempo, vence_at, ultimo_wamid, actualizado_at'

export async function getFlujoEstadoSupabase(telefono) {
  const sb = getSupabase()
  const { data, error } = await sb.from('flujo_estado').select(COLS_ESTADO)
    .eq('cuenta', CUENTA).eq('telefono', telEstado(telefono)).maybeSingle()
  if (error) throw error
  return data || null
}

export async function setFlujoEstadoSupabase({ telefono, flujo_id, nodo_id, esperando, puerto_tiempo = null, vence_at, ultimo_wamid = '' }) {
  const sb = getSupabase()
  const { error } = await sb.from('flujo_estado').upsert({
    cuenta: CUENTA, telefono: telEstado(telefono), flujo_id, nodo_id, esperando,
    puerto_tiempo: puerto_tiempo || null, vence_at, ultimo_wamid: ultimo_wamid || null,
  }, { onConflict: 'cuenta,telefono' })
  if (error) throw error
  return { ok: true }
}

export async function borrarFlujoEstadoSupabase(telefono) {
  const sb = getSupabase()
  const { data, error } = await sb.from('flujo_estado').delete()
    .eq('cuenta', CUENTA).eq('telefono', telEstado(telefono)).select('telefono')
  if (error) throw error
  return { ok: true, borrado: (data || []).length > 0 }
}

// Esperas en la línea que ya se cumplieron (las mira el cron). Con tope: si un
// día hay cientos, mejor varias pasadas de 5 min que una función que se muere.
export async function getFlujoEstadosVencidosSupabase(ahoraIso, limite = 200) {
  const sb = getSupabase()
  const { data, error } = await sb.from('flujo_estado').select(COLS_ESTADO)
    .eq('cuenta', CUENTA).eq('esperando', 'tiempo').lte('vence_at', ahoraIso)
    .order('vence_at', { ascending: true }).limit(limite)
  if (error) throw error
  return data || []
}

// Un cliente que nunca tocó el botón ni contestó: pasada la ventana ya no hay
// flujo que seguir (el chat sigue en PENDIENTES para una persona).
export async function borrarFlujoEstadosCaducadosSupabase(ahoraIso) {
  const sb = getSupabase()
  const { data, error } = await sb.from('flujo_estado').delete()
    .eq('cuenta', CUENTA).in('esperando', ['boton', 'respuesta']).lt('vence_at', ahoraIso).select('telefono')
  if (error) throw error
  return { ok: true, borrados: (data || []).length }
}

export async function registrarPasosFlujoSupabase({ telefono, flujo_id, nodoIds }) {
  const ids = (Array.isArray(nodoIds) ? nodoIds : []).filter(Boolean)
  if (!ids.length) return { ok: true }
  const sb = getSupabase()
  const tel = telEstado(telefono)
  const { error } = await sb.from('flujo_pasos').insert(ids.map((nodo_id) => ({ cuenta: CUENTA, telefono: tel, flujo_id, nodo_id })))
  if (error) throw error
  return { ok: true }
}

// Clientes DISTINTOS que pasaron por cada nodo desde `desdeIso` (función SQL de
// la migración inbox_flujo_estado_fase_b; PostgREST no agrupa solo).
export async function contarPasosFlujoSupabase(flujo_id, desdeIso) {
  const sb = getSupabase()
  const { data, error } = await sb.rpc('flujo_pasos_contar', { p_cuenta: CUENTA, p_flujo_id: flujo_id, p_desde: desdeIso })
  if (error) throw error
  const out = {}
  for (const fila of data || []) out[fila.nodo_id] = Number(fila.n) || 0
  return out
}

/**
 * Recordatorio de 12 h tras un FLUJO (lib/recordatorio-flujo.js, port de MANDI).
 * La regla de quién es candidato vive en la función SQL
 * inbox.candidatos_recordatorio_flujo (compartida, recibe la cuenta).
 */
export async function getCandidatosRecordatorioFlujoSupabase(horas = 12) {
  const sb = getSupabase()
  const { data, error } = await sb.rpc('candidatos_recordatorio_flujo', { p_cuenta: CUENTA, p_horas: Number(horas) || 12 })
  if (error) throw error
  return Array.isArray(data) ? data : []
}

/**
 * RESERVA atómica, ANTES de mandar (o de anotarlo como control): solo gana si
 * nunca se le asignó y si nadie escribió desde que se leyó el candidato — ni el
 * cliente (`ultimo_entrante_at`) ni una persona (`ultimo_humano_at`). Dos
 * corridas a la vez: solo una ve `true`.
 */
export async function reclamarRecordatorioFlujoSupabase(tel, { grupo, ultimoEntranteAt, ultimoHumanoAt }) {
  const sb = getSupabase()
  let q = sb.from('conversaciones')
    .update({ recordatorio_flujo_at: new Date().toISOString(), recordatorio_flujo_grupo: grupo })
    .eq('cuenta', CUENTA).eq('telefono', String(tel)).is('recordatorio_flujo_at', null)
  q = ultimoEntranteAt ? q.eq('ultimo_entrante_at', ultimoEntranteAt) : q.is('ultimo_entrante_at', null)
  q = ultimoHumanoAt ? q.eq('ultimo_humano_at', ultimoHumanoAt) : q.is('ultimo_humano_at', null)
  const { data, error } = await q.select('conversacion_id')
  if (error) throw error
  return Array.isArray(data) && data.length === 1
}
