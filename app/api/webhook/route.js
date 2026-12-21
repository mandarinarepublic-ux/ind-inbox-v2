import { NextResponse } from 'next/server'
import { esAvisoCambioNumero } from '@/lib/bandeja'
import { waitUntil } from '@vercel/functions'
import { registrarContactoEntrante, getModoIA, getContactos, marcarPush, updateEtapa, updateDeuda, marcarReceta, derivarAPersona, updateModoIA } from '@/lib/contactos'
import { medioParaVendedor } from '@/lib/foto-al-vendedor'
import { enviarPush, avisoDeEntrante } from '@/lib/push'
import { archivoRechazadoDeEstado } from '@/lib/archivo-rechazado'
import { enviarConMaquina } from '@/lib/auth-maquina'
import { usaSupabaseLectura, CUENTA } from '@/lib/supabase'
import { existeWamidSupabase, guardarMensajeSupabase, guardarEventoCrudoSupabase, actualizarEstadoEntregaSupabase, asegurarConversacionSalienteSupabase, getFlujosPublicadosSupabase } from '@/lib/inbox-supabase'
import { archivarMedia, guardarMediaAlLlegar } from '@/lib/media-archive'
import { getAutomatizaciones } from '@/lib/automatizaciones'
import { decidirIA, contactoCallado } from '@/lib/ia-canal'
import { extraer } from '@/lib/wa-mensaje'
import { observarFirmaMeta, evaluarFirmaMeta, debeAvisar } from '@/lib/firma-meta'
import { enviarAlerta, telegramConfigurado } from '@/lib/telegram'
import { procesarEstadosCuenta } from '@/lib/bloqueo-cuenta'
import { getMarcaAvisoFirmaSupabase, setMarcaAvisoFirmaSupabase } from '@/lib/inbox-supabase'
import { extraerEchoes } from '@/lib/echoes'
import { capturarCtwaClid, revisarLeadAutomatico, revisarVentaEnProceso } from '@/lib/capi'
import { elegirFlujo, caminoLineal, decidirEntranteEnFlujo } from '@/lib/flujo'
import { correrTanda } from '@/lib/flujo-motor'
import { mandarEscribiendo } from '@/lib/escribiendo'
import { getEstadoFlujo, guardarEstadoFlujo, borrarEstadoFlujo, registrarPasos } from '@/lib/flujos'
import { getRespuestas } from '@/lib/respuestas'
import { cargarPedidosParaIndi, conTope } from '@/lib/pedidos-indi'
import { enviosDeRespuesta, pasarAPersona, traspasoPendiente } from '@/lib/respuesta-indi'
import { identificadorEntrante, perfilesDeContactos } from '@/lib/cliente-sin-telefono'

const tail9 = (s) => String(s || '').replace(/\D/g, '').slice(-9)

// FLUJOS publicados, cacheados 30 s por instancia. IND es la ruta con más
// invocaciones de los dos inbox: sin esto, cada mensaje de texto costaría una
// lectura de inbox.flujos aunque no haya ningún flujo. Precio: publicar o
// despublicar tarda hasta 30 s en notarse acá.
let cacheFlujos = { t: 0, filas: null }
async function flujosPublicadosCache() {
  if (cacheFlujos.filas && Date.now() - cacheFlujos.t < 30 * 1000) return cacheFlujos.filas
  try {
    const filas = await getFlujosPublicadosSupabase()
    cacheFlujos = { t: Date.now(), filas }
    return filas
  } catch (e) {
    console.error('[/api/webhook] no pude leer los flujos publicados:', e.message)
    return cacheFlujos.filas || []
  }
}

export const dynamic = 'force-dynamic'
export const revalidate = 0
// FLUJOS: una tanda con fotos puede tardar (una llamada a /api/saliente por pieza,
// dentro de waitUntil). Mismo margen que MANDI. Solo se cobra lo que de verdad dura.
// 300 (21-dic-2026): el archivo de un cliente se guarda AL LLEGAR con reintentos de hasta
// ~1:45 min más la descarga de un .ai/.psd pesado (lib/asegurar-media.js).
export const maxDuration = 300

// ── Webhook de Meta/WhatsApp — RECEPCIÓN directa (reemplaza a Make) ────────────
// Meta llama aquí con cada mensaje entrante. Escribimos la fila en MENSAJES y
// hacemos upsert del contacto en CONTACTOS. El inbox sigue leyendo por polling.
//
// En Meta → WhatsApp → Configuration, apunta la Callback URL a:
//   https://<tu-app>.vercel.app/api/webhook
// y usa como Verify Token el valor de WHATSAPP_VERIFY_TOKEN.
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || ''

// ── Auto-respuesta IA (indx-agent) — APAGADA por defecto ──────────────────────
// Candados para responder automáticamente, en serie:
//   1) master switch  IA_AUTORESPUESTA='on'  (default OFF → nada auto-responde)
//      Este switch NO se toca acá: sigue siendo el interruptor de arriba de todo.
//   2) el CORTAFUEGOS por número (config.ia.principal/secundario, lib/ia-canal.js)
//   3) el chat en ModoIA='IA'  (se enciende por conversación desde el inbox)
// Los puntos 2 y 3 los resuelve `decidirIA` (lib/ia-canal.js); `agenteResponde`
// de abajo es el único lugar que junta eso con el master switch.
// El agente DEVUELVE el texto; nosotros lo enviamos por /api/saliente (que lo manda
// a Meta y lo registra en inbox.mensajes → así Indi tiene memoria del hilo).
// Tolerante a BOM/espacios/mayúsculas (el `vercel env add` por PowerShell mete BOM).
const IA_ON     = String(process.env.IA_AUTORESPUESTA || '').replace(/[^a-z]/gi, '').toLowerCase() === 'on'
const AGENT_URL = process.env.INDX_AGENT_URL || 'https://indx-agent.vercel.app/api/agent'
// ⚠️ SIN respaldo quemado, a propósito. Acá vivía `|| 'mandi_republic_2024'`, y
// como este repo es PÚBLICO esa era la clave de producción del agente publicada
// en GitHub — la MISMA que abría también el agente de MANDI. Rotada el 8-ago-2026.
//
// Si la variable falta, el valor queda vacío y el agente responde 401: la IA deja
// de contestar, pero NO se abre la puerta. Es la falla correcta de las dos.
const AGENT_KEY = String(process.env.INDX_AGENT_KEY || '').replace(/[^\x21-\x7E]/g, '')

// `auto: true` marca que el envío NO lo hizo un humano (IA, saludo automático).
// /api/saliente lo usa para no reiniciar el enfriamiento del aviso push: si la IA
// está llevando el chat, no hay que empezar a interrumpir al humano.
//
// `Canal` es OBLIGATORIO: hay que responder por el MISMO número al que el cliente
// escribió. Sin él /api/saliente cae al número principal, y como el cliente nunca
// escribió a ese número la ventana de 24 h está cerrada → el envío FALLA y el
// cliente no recibe nada. Paso el 28-jul: 57 de 69 saludos perdidos.
// ☠️ Al encender el candado (`AUTH_MODO=bloquear`) esta llamada queda SIN
// credencial: `/api/saliente` no es ruta pública, así que devuelve 401 y se
// mueren EN SILENCIO todos los envíos automáticos — los saludos
// (saludo_nuevo/saludo_reactivacion). Esta lista decía antes "mensaje de
// espera y LINKPAGO", pero IND nunca tuvo esas dos cosas (son de MANDI:
// acá una foto la ve un humano, sin auto-respuesta, y LINKPAGO no se dispara
// por chat — ver app/api/linkpago/route.js). Corregido el 15-ago-2026: un
// comentario falso es el mismo bug que esto documenta. En MANDI sí pasó
// exactamente esto el 7-ago-2026 y tardó 7 días en verse: 4 LINKPAGO
// ese día, CERO los siguientes.
//
// Y fue invisible porque el `.catch` de antes solo miraba errores de RED. Un 401
// NO es un error de red: `fetch` lo devuelve como respuesta normal con `ok:false`.
// Por eso ahora se mira `res.ok` — sin eso, el próximo rechazo vuelve a callarse.
//
// La credencial y el "no te calles si te rechazan" viven en lib/auth-maquina.js,
// que explica por qué existen. Acá solo se usa.
async function enviarSaliente(origin, body) {
  return enviarConMaquina(`${origin}/api/saliente`, { ...body, auto: true }, 'saliente automático')
}

// Tope para leer los pedidos antes de llamar a Indi (el agente tiene sus 28 s aparte).
const PEDIDOS_TOPE_MS = 8000

async function responderConIA(origin, phone, name, message, canal, idVenta = '') {
  try {
    // Pedidos del cliente para Indi. Si la lectura falla o se pasa del tope va
    // `null` (no `[]`): "no pude leer" no puede parecer "no tiene pedidos". Nunca
    // bloquea la respuesta ni se come el tiempo de la función.
    let pedidos = null
    try { pedidos = await conTope(cargarPedidosParaIndi({ telefono: phone, idVenta }), PEDIDOS_TOPE_MS, 'leer los pedidos') }
    catch (e) { console.error('[webhook IA] no pude leer los pedidos:', e.message) }

    // Si el agente no responde (error, caída, timeout o respuesta vacía) el cliente
    // se quedaría sin respuesta con la IA prendida y nadie se enteraría: se pasa a una persona.
    const pasar = (nota) => pasarAPersona({ telefono: phone, nota, updateModoIA, derivarAPersona })
    let data
    try {
      const r = await fetch(AGENT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-mandi-key': AGENT_KEY },
        body: JSON.stringify({ phone, name: name || '', message, source: 'webhook', pedidos }),
        signal: AbortSignal.timeout(28000),
      })
      data = await r.json().catch(() => ({}))
      if (!r.ok) { console.error('[webhook IA] agente', r.status, data?.error || ''); await pasar('🧠 Indi no pudo responder'); return }
    } catch (e) {
      console.error('[webhook IA] agente falló:', e.message)
      await pasar('🧠 Indi no pudo responder')
      return
    }

    const { texto, imagenes, derivar } = enviosDeRespuesta(data)
    if (derivar) { await pasar('🧠 Indi no pudo leer su base'); return }
    if (!texto && !imagenes.length) { await pasar('🧠 Indi no pudo responder'); return }

    if (texto) await enviarSaliente(origin, { Telefono: phone, Nombre: name || '', Mensaje: texto, Canal: canal })
    for (const url of imagenes) {
      await enviarSaliente(origin, { Telefono: phone, Nombre: name || '', ImagenURL: url, Canal: canal })
    }

    // Indi pidió pasar el chat pero su traspaso no se hizo (p. ej. 401 del inbox):
    // sin esto el cliente queda con el "te confirmo enseguida" y nadie lo sigue.
    const notaTraspaso = traspasoPendiente(data)
    if (notaTraspaso) await pasar(notaTraspaso)
  } catch (e) {
    console.error('[webhook IA] agente falló:', e.message)
  }
}

// ── Verificación del webhook (GET) ────────────────────────────────────────────
export async function GET(req) {
  const { searchParams } = new URL(req.url)
  const mode      = searchParams.get('hub.mode')
  const token     = searchParams.get('hub.verify_token')
  const challenge = searchParams.get('hub.challenge')

  if (mode === 'subscribe' && token && token === VERIFY_TOKEN) {
    // Meta espera el challenge en texto plano
    return new NextResponse(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }
  return new NextResponse('Forbidden', { status: 403 })
}

// ── Recepción de mensajes (POST) ──────────────────────────────────────────────
// Read receipts: procesa los value.statuses[] de Meta (sent/delivered/read/failed)
// y actualiza estado_entrega del mensaje saliente por wamid. Solo en modo supabase.
async function procesarStatuses(statuses) {
  if (!usaSupabaseLectura()) return
  for (const s of statuses) {
    await actualizarEstadoEntregaSupabase(s.wamid, s.estado)
      .catch(e => console.error('[webhook status]', e.message))
  }
}

// Echoes: lo que se responde DESDE EL CELULAR llega de vuelta por el webhook.
// Carril MÍNIMO a propósito: guardar el mensaje y archivar el medio. Nada de
// saludos, IA, push ni cambios de estado — un echo no es un cliente escribiendo,
// es nuestra propia respuesta. Por eso no pasa por el bucle de arriba, que es
// donde vive todo eso: así no hay nada que acordarse de excluir.
// Un echo que falle no debe tumbar el resto del lote (try/catch por fila).
async function procesarEchoes(echoes) {
  for (const e of echoes) {
    try {
      if (await existeWamidSupabase(e.wamid).catch(() => false)) continue
      await asegurarConversacionSalienteSupabase(e.telefono)
      await guardarMensajeSupabase({
        id: e.wamid, telefono: e.telefono, nombre: '', tipo: e.tipo,
        mensaje: e.contenido, mediaUrl: '', timestamp: e.fecha,
        direccion: 'SALIENTE', mediaId: e.mediaId, contextoId: e.contextoId,
        raw: e.raw, phoneId: e.phoneId,
      })
      // Escrito desde el CELULAR = una persona contestó → se retira el flujo. Solo si
      // hay flujos publicados: IND manda muchos ecos y sin flujos no hay qué borrar.
      if ((await flujosPublicadosCache()).length) await borrarEstadoFlujo(e.telefono).catch(() => {})
      if (e.mediaId) await archivarMedia({ mediaId: e.mediaId, wamid: e.wamid }).catch(() => {})
    } catch (err) {
      console.error('[/api/webhook echo]', e.wamid, err.message)
    }
  }
}

// 📎 Archivo que el cliente mandó y WhatsApp no pudo entregar (lib/archivo-rechazado.js).
// Carril MÍNIMO, como los ecos: se guarda como ENTRANTE (el chat vuelve a Pendientes)
// y suena el push. Sin saludos, flujos ni IA: no hay nada que contestar en automático,
// hay que pedirle al cliente que lo mande de otra forma.
async function procesarArchivosRechazados(lista) {
  for (const r of lista) {
    try {
      if (await existeWamidSupabase(r.wamid).catch(() => false)) continue
      await guardarMensajeSupabase({
        id: r.wamid, telefono: r.telefono, nombre: '', tipo: 'texto',
        mensaje: r.contenido, mediaUrl: '', timestamp: r.fecha,
        direccion: 'ENTRANTE', raw: r.raw, phoneId: r.phoneId,
      })
      await enviarPush({ ...avisoDeEntrante({ telefono: r.telefono, tipo: 'texto', contenido: r.contenido }, null, Date.now()),
        titulo: `📎 Archivo que no llegó · ${r.telefono}` })
    } catch (err) {
      console.error('[/api/webhook archivo rechazado]', r.wamid, err.message)
    }
  }
}

export async function POST(req) {
  try {
    // ⚠️ El cuerpo se lee UNA SOLA VEZ, como texto. NO se puede hacer `req.text()`
    // y después `req.json()`: el cuerpo se consume y el segundo se queda sin nada,
    // o sea que el webhook dejaría de procesar mensajes de clientes. Se lee crudo
    // porque la firma de Meta se calcula sobre esos bytes EXACTOS —re-serializar
    // el JSON cambia espacios y orden de claves y el sello ya no cuadraría— y de
    // ahí se parsea el objeto que usa todo lo de abajo.
    //
    // El comportamiento ante basura es idéntico al de antes: `req.json()` fallaba
    // a `{}`, y acá un texto vacío o no-JSON también termina en `{}`.
    const crudo = await req.text().catch(() => '')
    let body = {}
    try { body = crudo ? JSON.parse(crudo) : {} } catch { body = {} }

    // Solo ANOTA si la firma habría coincidido. NO rechaza nada, a propósito: es
    // la misma decisión que en MANDI desde el 8-ago, y es de Rodrigo —
    // "EXCLUSIVAMENTE modo observación, BAJO NINGÚN CONCEPTO vas a modificar nada
    // que implique dejar de recibir o enviar mensajes por 1 segundo".
    //
    // Y tiene razón: si el sello se calculara mal (secreto equivocado, otra app,
    // el cuerpo alterado en el camino) y esto rechazara, IND dejaría de recibir
    // clientes. Ya pasó una vez por otra causa: 22 horas sin despachar.
    //
    // ⚠️ Mientras `META_APP_SECRET` no esté configurado en este proyecto, el
    // veredicto será `sin-secreto`. Eso es esperado y NO rompe nada.
    //
    // Envuelto por si acaso, aunque la función ya se traga sus propios errores:
    // nada acá puede tumbar la recepción de un mensaje.
    const cabeceraFirma = req.headers.get('x-hub-signature-256')
    try { observarFirmaMeta(cabeceraFirma, crudo) } catch {}

    // ── Aviso por Telegram si algo huele mal ────────────────────────────────
    // Sin META_APP_SECRET no se puede comparar la firma, pero SÍ se detecta lo
    // más grave: Meta manda siempre la cabecera, así que un POST sin ella casi
    // con certeza no es Meta. Eso es justo lo que un atacante NO puede fingir
    // sin el secreto.
    //
    // ⚠️ Va en `waitUntil`: el aviso no puede demorar el 200 que espera Meta —
    // si tardamos, Meta reintenta y se duplican mensajes. Y no puede ir suelto
    // sin waitUntil, porque la función serverless se congela al responder y el
    // aviso moriría a medio camino, que es como se pierden los registros.
    try {
      const veredicto = evaluarFirmaMeta({
        secreto: process.env.META_APP_SECRET, crudo, cabecera: cabeceraFirma,
      })
      if (debeAvisar(veredicto) && telegramConfigurado()) {
        waitUntil((async () => {
          try {
            // Enfriamiento de 1 hora: un atacante en bucle no puede convertir
            // la alarma en ruido. La marca vive en la base, no en memoria.
            const previo = await getMarcaAvisoFirmaSupabase()
            const hace = previo ? Date.now() - Date.parse(previo) : Infinity
            if (!(hace > 60 * 60 * 1000)) return
            await setMarcaAvisoFirmaSupabase(new Date().toISOString())
            // ⚠️ Se registra el RESULTADO del envío. Un aviso que no se sabe si
            // llegó no es un aviso: el `TELEGRAM_BOT_TOKEN` de IND ya estuvo
            // vacío una vez y se dio por bueno solo porque la variable existía.
            const envio = await enviarAlerta(
              `🔐 <b>IND · webhook sospechoso</b>

` +
              `Veredicto: <b>${veredicto}</b>
` +
              `Meta SIEMPRE firma sus llamadas, así que esto probablemente NO vino de Meta.

` +
              `No se rechazó nada: el inbox sigue recibiendo normal.
` +
              `Aviso único por hora — puede estar repitiéndose.`
            )
            console.log('[firma] aviso telegram:', envio?.ok ? 'entregado' : `FALLO ${envio?.motivo || '?'}`)
          } catch { /* el aviso jamás puede tumbar la recepción */ }
        })())
      }
    } catch { /* idem */ }

    const entries = body?.entry || []
    const _host  = req.headers.get('x-forwarded-host') || req.headers.get('host')
    const _proto = req.headers.get('x-forwarded-proto') || 'https'
    const origin = `${_proto}://${_host}`

    // Respaldo crudo (histórico tipo Make): guarda el POST COMPLETO tal cual llegó,
    // antes de parsear. En background: Meta recibe su 200 al instante. Best-effort.
    if (usaSupabaseLectura() && (body?.entry || []).length) {
      waitUntil(guardarEventoCrudoSupabase(body))
    }

    // Recolecta los mensajes entrantes + los statuses de entrega (✓✓)
    const nuevos = []
    const statuses = [] // read receipts: {wamid, estado}
    const estadosCrudos = [] // tal como los manda Meta: traen el código de error y la hora
    const echoes = []
    const rechazados = [] // archivos del cliente que Meta no pudo entregar (131052)
    for (const entry of entries) {
      for (const change of entry?.changes || []) {
        const value    = change?.value || {}

        // Lo que se manda desde el CELULAR viene en value.message_echoes, no en
        // value.messages, y con `to`/`from` al revés. Carril aparte: el `continue`
        // garantiza que no toque nada del camino de los entrantes (si siguiera de
        // largo, el echo se guardaría con el teléfono equivocado: en un echo,
        // `from` somos nosotros, no el cliente).
        if (change?.field === 'smb_message_echoes') {
          echoes.push(...extraerEchoes(value))
          continue
        }

        // Por cuál de NUESTROS números entró esto. Con un solo número daba igual;
        // con dos es lo único que permite separar las bandejas y saber por dónde
        // responder. Meta ya lo manda en cada evento y hasta ahora lo tirábamos.
        const phoneId  = value?.metadata?.phone_number_id || ''
        const contacts = value?.contacts || []
        // Por teléfono (wa_id) o, si el cliente escribe con nombre de usuario y sin
        // número, por su BSUID (user_id). Ver lib/cliente-sin-telefono.js.
        const perfiles = perfilesDeContactos(contacts)

        // Estados de entrega (✓✓) de mensajes que ENVIAMOS.
        for (const st of value?.statuses || []) {
          if (st?.id && st?.status) statuses.push({ wamid: String(st.id), estado: String(st.status).toLowerCase() })
          estadosCrudos.push(st)
          // 📎 Un `failed` 131052 NO es de algo nuestro: es un archivo que el CLIENTE
          // mandó y Meta no pudo bajar (p. ej. >100 MB). Ver lib/archivo-rechazado.js.
          const rechazado = archivoRechazadoDeEstado(st, phoneId)
          if (rechazado) rechazados.push(rechazado)
        }

        for (const msg of value?.messages || []) {
          const telefono = identificadorEntrante(msg)   // teléfono, o BSUID si no dio número
          const { tipo, contenido, mediaId, contextoId, referral } = extraer(msg)
          nuevos.push({
            wamid: msg.id || '',
            telefono,
            nombre: perfiles[telefono]?.nombre || '',
            username: perfiles[telefono]?.username || '',
            tipo, contenido, mediaId, contextoId, referral, phoneId,
            raw: msg, // respaldo: objeto crudo del mensaje tal cual de Meta
            fecha: msg.timestamp ? new Date(Number(msg.timestamp) * 1000).toISOString() : new Date().toISOString(),
          })
        }
      }
    }

    if (nuevos.length) {
      // Dedup por wamid: Meta reintenta la entrega, evita filas duplicadas.
      // Se consulta por wamid en Supabase.
      const vistos = null

      // ── Saludos automáticos: config + SNAPSHOT de contactos leído ANTES de
      // guardar los mensajes de este lote (para detectar "nuevo" y "reactivación").
      const auto = await getAutomatizaciones().catch(() => null)
      // `null` = TODOS los números. El webhook NO es una bandeja: atiende lo que
      // entre por cualquier canal, así que su agenda tiene que ser completa.
      //
      // Con el default (solo el 3326) un contacto del 9804 no aparecía nunca en
      // esta lista y esNuevoDe() daba siempre true: lo saludaba como nuevo EN CADA
      // MENSAJE. El 28-jul un solo cliente recibió 11 saludos seguidos — spam puro,
      // con riesgo de que Meta bloquee el número.
      const contactosSnap = await getContactos(null).catch(() => [])
      const contactoDe = (phone) => contactosSnap.find(c => tail9(c.telefono) === tail9(phone))
      const esNuevoDe = (phone) => !contactoDe(phone)
      const ultimoEntranteAtDe = (phone) => { const c = contactoDe(phone); return c?.ultimoEntranteAt ? new Date(c.ultimoEntranteAt).getTime() : 0 }
      // ¿el bot va a contestar por este número/chat? `phoneId` = por cuál canal
      // entro (reja del cortafuegos); `decidirIA` aplica canal Y chat, en ese orden.
      // IA_ON manda primero: si el master switch está OFF, nada de lo de abajo importa.
      const agenteResponde = (phone, phoneId) => IA_ON && decidirIA({ config: auto, phoneId, contacto: contactoDe(phone) })
      const saludados = new Set()

      // ── FLUJOS (lienzo de nodos) — puerto desde MANDI, 15-sep-2026 ───────────
      // Ver lib/flujo.js, lib/flujo-motor.js y docs/HANDOFF-2026-09-15-flujos-ind.md.
      //
      // ☠️ DIFERENCIA CON MANDI: acá el loop de abajo es el camino SÍNCRONO del 200 a
      // Meta, así que todo lo de flujos corre en BACKGROUND. Y corre EN COLA POR
      // CLIENTE (una promesa encadenada por teléfono), no en paralelo: si el cliente manda dos
      // mensajes en el mismo lote (tocar un botón y escribir), el segundo tiene que
      // encontrar el estado que dejó el primero. El saludo entra en la misma cola
      // porque un flujo lo reemplaza.
      const recetados = new Set()
      // Una cola por cliente (tail9): ordena los mensajes de UN cliente sin hacer
      // esperar a los demás. Con las pausas en segundos, una cola por lote haría que
      // la tanda de un cliente atrasara el saludo o el flujo de otro.
      const colasAutomaticos = new Map()
      let respuestasCache = null
      const respuestasRapidas = async () => {
        if (!respuestasCache) respuestasCache = await getRespuestas().catch(() => [])
        return respuestasCache
      }
      // ¿Hay una PERSONA atendiendo este chat? Si el último mensaje (del snapshot,
      // de ANTES de este lote) fue NUESTRO y de hace menos de 24 h, sí. Solo calla
      // los disparadores por PALABRA: un flujo no se mete a media conversación.
      const humanoAtendiendo = (phone) => {
        const c = contactoDe(phone)
        const ultimo = c?.ultimoMensajeAt ? Date.parse(c.ultimoMensajeAt) : NaN
        if (!Number.isFinite(ultimo)) return false
        const entrante = c?.ultimoEntranteAt ? Date.parse(c.ultimoEntranteAt) : 0
        // `>` y no `>=`: si las dos marcas coinciden, el que habló fue el CLIENTE.
        if (!(ultimo > (Number.isFinite(entrante) ? entrante : 0))) return false
        return Date.now() - ultimo < 24 * 3600 * 1000
      }
      // Lo que el motor (lib/flujo-motor.js) necesita del mundo. `enviarSaliente`
      // ya manda auto:true: NO reinicia el push ni borra el estado del flujo.
      const depsFlujo = {
        enviar: (p) => enviarSaliente(origin, p),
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
      const contactoParaFlujo = (m) => {
        const c = contactoDe(m.telefono)
        return {
          telefono: m.telefono, nombre: m.nombre, alias: c?.alias || '', phoneId: m.phoneId,
          etapa: c?.etapa || '', tieneVenta: Boolean(c?.idVenta), estado: c?.estado || 'pendiente',
          // El snapshot es de ANTES de este mensaje: el último entrante es ESTE, ahora.
          ultimoEntranteAt: new Date().toISOString(),
        }
      }

      // El cliente YA está dentro de un flujo → avanzar. Va ANTES de los
      // disparadores: el que está gana.
      async function flujoEnCursoSiCorresponde(m) {
        if (!auto?.flujos?.activo) return false
        const flujos = await flujosPublicadosCache()
        if (!flujos.length) return false
        const estado = await getEstadoFlujo(m.telefono)
          .catch(e => { console.error('[/api/webhook] estado de flujo:', e.message); return null })
        if (!estado) return false
        const flujo = flujos.find(f => String(f.flujo_id) === String(estado.flujo_id)) || null
        // ☠️ Un botón tocado llega como tipo 'texto' con el TÍTULO; el id (rc_N ↔
        // btn_N) está en el crudo. Una foto o un audio no traen texto (trampa 8).
        const tipoCrudo = m.raw?.type
        const entrante = {
          botonId: m.raw?.interactive?.button_reply?.id || '',
          texto: ['text', 'interactive', 'button'].includes(tipoCrudo) ? m.contenido : '',
          esFoto: tipoCrudo === 'image',
        }
        const d = decidirEntranteEnFlujo({ estado, flujo, entrante, ahora: new Date() })
        if (d.accion === 'borrar') {
          console.log('[/api/webhook] flujo en curso se retira:', d.motivo, m.telefono)
          await borrarEstadoFlujo(m.telefono).catch(() => {})
          return false
        }
        if (d.accion === 'ignorar') {
          // Esperando un reloj: su mensaje va a PENDIENTES y ningún OTRO flujo entra.
          recetados.add(tail9(m.telefono))
          return false
        }
        // Si el bot tomó el chat mientras tanto, el flujo no compite con él.
        if (agenteResponde(m.telefono, m.phoneId)) {
          await borrarEstadoFlujo(m.telefono).catch(() => {})
          return false
        }
        await correrTanda(depsFlujo, {
          flujo, desde: d.desde, esDisparo: false, contacto: contactoParaFlujo(m),
          wamidEntrante: m.wamid, ultimoWamid: m.wamid, respuestas: await respuestasRapidas(),
        })
        return true
      }

      // ¿A este entrante le toca un flujo publicado (anuncio > palabra > orgánico)?
      async function flujoSiCorresponde(m) {
        if (!auto?.flujos?.activo) return false
        const tieneReferral = Boolean(m.referral?.source_id)
        const esNuevo = esNuevoDe(m.telefono)
        if (!tieneReferral && !esNuevo && m.tipo !== 'texto') return false
        const flujos = await flujosPublicadosCache()
        if (!flujos.length) return false
        const sourceId = String(m.referral?.source_id || '').trim()
        // Solo la PALABRA usa el texto, y es la peligrosa: solo si ESCRIBIÓ
        // (`raw.type === 'text'`, no un botón ni una ubicación) y nadie lo atiende.
        const textoPalabra = (m.raw?.type === 'text' && !humanoAtendiendo(m.telefono)) ? m.contenido : ''
        const flujo = elegirFlujo({ flujos, sourceId, esNuevo, texto: textoPalabra })
        if (!flujo) return false
        if (agenteResponde(m.telefono, m.phoneId)) return false
        const t = tail9(m.telefono)
        if (recetados.has(t)) return false
        // Guardia de forma: un flujo roto antes del primer mensaje no marca al cliente.
        const forma = caminoLineal(flujo.grafo_vivo)
        if (forma.motivo === 'huerfano' && !forma.mensajes.length) {
          console.warn('[/api/webhook] flujo', flujo.nombre, 'arranca roto, no se marca', m.telefono)
          return false
        }
        // Un disparo por cliente cada 24 h, marcado ANTES de enviar (reentregas de Meta).
        const { marcado } = await marcarReceta(m.telefono)
          .catch(e => { console.error('[/api/webhook] marcar flujo:', e.message); return { marcado: false } })
        if (!marcado) return false
        recetados.add(t)
        const disparador = flujo.grafo_vivo.nodos.filter(Boolean).find(n => n.tipo === 'disparador')
        await correrTanda(depsFlujo, {
          flujo, desde: { nodoId: disparador.id, puerto: 'siguiente' }, esDisparo: true,
          contacto: contactoParaFlujo(m), wamidEntrante: m.wamid, ultimoWamid: m.wamid,
          respuestas: await respuestasRapidas(),
        })
        return true
      }

      // Flujo en curso → flujo nuevo → saludo. Nunca lanza.
      async function automaticosDe(m) {
        // Internos y 🤫: ni flujo en curso, ni flujo nuevo, ni saludo.
        if (contactoCallado(contactoDe(m.telefono))) return
        let conFlujo = await flujoEnCursoSiCorresponde(m)
          .catch(e => { console.error('[/api/webhook] flujo en curso:', e.message); return false })
        if (!conFlujo) {
          conFlujo = await flujoSiCorresponde(m)
            .catch(e => { console.error('[/api/webhook] flujo:', e.message); return false })
        }
        if (conFlujo) { saludados.add(tail9(m.telefono)); return }
        await saludarSiCorresponde(m.telefono, m.nombre, m.phoneId)
          .catch(e => console.error('[/api/webhook] saludo:', e.message))
      }

      // ── Aviso push de mensaje nuevo ──────────────────────────────────────────
      // Último aviso enviado por conversación (del snapshot de este ciclo).
      const ultimoPushAtDe = (phone) => {
        const c = contactosSnap.find(c => tail9(c.telefono) === tail9(phone))
        return c?.ultimoPushAt || null
      }
      // Anti doble-aviso dentro del mismo lote: el snapshot no se entera de lo que
      // acabamos de mandar hace dos mensajes.
      const avisados = new Set()

      // Se manda SIEMPRE. Lo único que se modera es el sonido, como WhatsApp: si ya
      // avisamos de esta conversación hace menos de un minuto, el aviso se actualiza
      // callado en vez de volver a sonar (ver debeSonar en lib/push.js). `avisados`
      // sigue evitando dos avisos por el mismo lote de webhook.
      //
      // ⚠️ Antes había un `if (!debeNotificar(...)) return` acá mismo: esa guarda
      // era el bug. Una conversación que ya había gastado su único aviso (porque el
      // cliente escribió una vez y esperó) no volvía a avisar nunca más, aunque el
      // chat siguiera sin contestar horas después. Nunca lanza: un fallo acá no
      // puede tocar el webhook. Sin claves VAPID, enviarPush es un no-op silencioso.
      async function avisarSiCorresponde(m) {
        const t = tail9(m.telefono)
        if (avisados.has(t)) return
        avisados.add(t)
        await enviarPush(avisoDeEntrante(m, ultimoPushAtDe(m.telefono), Date.now()))
        await marcarPush(m.telefono)
      }
      async function saludarSiCorresponde(phone, name, canal) {
        if (!auto || agenteResponde(phone, canal)) return // si el bot responde, él saluda → evita doble msg
        const t = tail9(phone)
        if (saludados.has(t)) return
        if (esNuevoDe(phone)) {
          const s = auto.saludo_nuevo
          if (s?.activo && String(s.texto || '').trim()) { saludados.add(t); await enviarSaliente(origin, { Telefono: phone, Nombre: name || '', Mensaje: s.texto.trim(), Canal: canal }) }
          return
        }
        const s = auto.saludo_reactivacion
        if (s?.activo && String(s.texto || '').trim()) {
          const horas = Number(s.horas) || 12
          const prevMs = ultimoEntranteAtDe(phone)
          if (prevMs && Date.now() - prevMs >= horas * 3600 * 1000) { saludados.add(t); await enviarSaliente(origin, { Telefono: phone, Nombre: name || '', Mensaje: s.texto.trim(), Canal: canal }) }
        }
      }

      for (const m of nuevos) {
        if (m.wamid) {
          const dup = vistos ? vistos.has(m.wamid) : await existeWamidSupabase(m.wamid)
          if (dup) continue
          if (vistos) vistos.add(m.wamid)
        }
        // Escribe el mensaje entrante en el backend activo (+ espejo best-effort).
        // MENSAJES: A=ID B=Telefono C=Nombre D=Tipo E=Contenido F=MediaURL
        //           G=Fecha H=Direccion I=MediaID J=RespuestaIA K=FotoIA L=ContextoID
        await guardarMensajeSupabase({
          id: m.wamid, telefono: m.telefono, nombre: m.nombre, tipo: m.tipo,
          mensaje: m.contenido, mediaUrl: '', timestamp: m.fecha,
          direccion: 'ENTRANTE', mediaId: m.mediaId, contextoId: m.contextoId,
          referral: m.referral, raw: m.raw, phoneId: m.phoneId,
        })
        // Archivar el adjunto entrante a Supabase Storage (URL estable en media_url).
        // En background (no frena el 200 a Meta). Solo en modo supabase, donde la
        // fila ya quedó insertada por guardarMensajeSupabase arriba.
        // CUALQUIER media, no solo fotos: antes esto era `imagen || sticker` y por
        // eso los audios y videos se quedaron colgando del media_id de Meta. Cuando
        // el número se rompió (27-jul) su API de media empezó a devolver 500 y esos
        // archivos se perdieron para siempre. Lo que no está en nuestro Storage no
        // es nuestro.
        if (usaSupabaseLectura() && m.mediaId) {
          waitUntil(guardarMediaAlLlegar({ mediaId: m.mediaId, wamid: m.wamid }))
        }

        // Aviso de CAMBIO DE NÚMERO: lo manda Meta, no el cliente. Ya quedó guardado
        // (y archivado, sin sacarlo de PENDIENTE: lib/bandeja.js). Acá se corta TODO
        // lo demás: ni push, ni flujo, ni saludo, ni IA. El 12-nov-2026 el saludo
        // automático le mandó "Bienvenid@" al número VIEJO, que la persona ya no usa.
        // ☠️ Va ANTES de registrarContactoEntrante (20-nov-2026): ese registro pone
        // `conversaciones.estado='PENDIENTE'`, y el aviso dejaba la bandeja en
        // ARCHIVADO y la conversación en PENDIENTE: dos estados que no coincidían.
        // La conversación ya existe (la crea el guardado), no hace falta registrarla.
        if (esAvisoCambioNumero(m.raw)) continue

        // Upsert del contacto (no pisa nombre/alias editados a mano)
        try { await registrarContactoEntrante(m.telefono, m.nombre, m.telefono, m.username) }
        catch (e) { console.error('[/api/webhook] contacto:', e.message) }

        // ── Señales a Meta (Conversions API) ─────────────────────────────────
        // 1) Guardar de qué anuncio vino, si vino de uno. Va DESPUÉS de
        //    registrarContactoEntrante: la conversación tiene que existir para
        //    poder escribirle el clid.
        // 2) Avisarle a Meta cuando el chat ya se ganó el nombre de Lead.
        // Ninguna de las dos lanza nunca (ver lib/capi.js): Meta tiene que
        // recibir su 200 pase lo que pase, o reintenta y nos mete en rate
        // limit (#131056).
        await capturarCtwaClid({ telefono: m.telefono, referral: m.referral, phoneId: m.phoneId })
          .catch(e => console.error('[/api/webhook] ctwa:', e.message))
        await revisarLeadAutomatico(m.telefono)
          .catch(e => console.error('[/api/webhook] lead capi:', e.message))
        await revisarVentaEnProceso(m.telefono)
          .catch(e => console.error('[/api/webhook] venta capi:', e.message))

        // Aviso al equipo. Va DESPUÉS de registrarContactoEntrante para que la
        // conversación exista y se le pueda escribir ultimo_push_at.
        //
        // En background (13-ago-2026): esto era `await` en el camino SÍNCRONO del
        // webhook — bloqueaba el 200 a Meta. Con el enfriamiento reescrito a
        // "el aviso se manda siempre" (lib/push.js, ver su propio historial), el
        // costo -una consulta a push_subs + un POST HTTPS por aparato suscrito- se
        // paga en CADA mensaje de CADA ráfaga, no una vez cada 5 min como antes.
        // IND ya está medido (auditoría IND vs MANDI, 11-ago-2026) como el lado
        // LENTO para recibir de los dos inbox justamente por tener el webhook
        // síncrono; frenar más el 200 a Meta es empeorar a propósito un problema
        // ya documentado, porque una respuesta lenta es lo que dispara reentregas.
        // MANDI no tiene este problema porque allá TODO corre dentro de
        // `waitUntil`; acá se hace lo mismo que ya hace `saludarSiCorresponde`
        // dos líneas más abajo.
        waitUntil(avisarSiCorresponde(m).catch(e => console.error('[/api/webhook] aviso push:', e.message)))

        // FLUJOS (el que está en curso o uno que le toque) y, si no salió ninguno,
        // el saludo automático. En background y EN COLA: ver el bloque FLUJOS arriba.
        {
          const t = tail9(m.telefono)
          const cola = (colasAutomaticos.get(t) || Promise.resolve()).then(() => automaticosDe(m))
          colasAutomaticos.set(t, cola)
          waitUntil(cola)
        }

        // ── Auto-respuesta IA — solo TEXTO; media la ve un humano ──
        // `agenteResponde` ya aplica master switch + cortafuegos por canal + chat
        // (con el snapshot de contactos de este ciclo). `getModoIA` de abajo es un
        // SEGUNDO candado que relee la base ahora mismo: no se saca, es la
        // protección que ya existía contra que el snapshot quede desactualizado.
        if (agenteResponde(m.telefono, m.phoneId) && m.tipo === 'texto' && String(m.contenido || '').trim()) {
          const encendida = await getModoIA(m.telefono).catch(() => false)
          if (encendida) {
            // En segundo plano: Meta recibe su 200 al instante, la IA responde detrás.
            waitUntil(responderConIA(origin, m.telefono, m.nombre, m.contenido, m.phoneId, contactoDe(m.telefono)?.idVenta || ''))
          }
        }

        // ── Foto, audio, video o documento con Indi prendida → pasa al vendedor ──
        // Indi no procesa medios. Misma estructura que arriba: `agenteResponde`
        // primero y `getModoIA` como segundo candado. pasarAPersona apaga la IA
        // PRIMERO y luego deriva, cada paso con su catch: nunca lanza.
        const notaMedio = medioParaVendedor(m)
        if (notaMedio && agenteResponde(m.telefono, m.phoneId)) {
          const encendida = await getModoIA(m.telefono).catch(() => false)
          if (encendida) {
            waitUntil(pasarAPersona({ telefono: m.telefono, nota: notaMedio, updateModoIA, derivarAPersona }))
          }
        }
      }
    }

    // Read receipts (✓✓): actualizar estado de entrega en background.
    if (statuses.length) waitUntil(procesarStatuses(statuses))
    // ¿Meta frenó toda la cuenta, o ya volvió? No espera al cron de cada 30 min.
    if (estadosCrudos.length) waitUntil(procesarEstadosCuenta(estadosCrudos))
    // Echoes (respuesta desde el celular): guardar + archivar medio, en background.
    if (echoes.length && usaSupabaseLectura()) waitUntil(procesarEchoes(echoes))
    // Archivo del cliente que WhatsApp no entregó: aviso en el chat + push.
    if (rechazados.length && usaSupabaseLectura()) waitUntil(procesarArchivosRechazados(rechazados))

    // Meta exige 200 rápido o reintenta
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[/api/webhook]', err)
    // Devolvemos 200 igual para que Meta no reintente en bucle por un fallo nuestro
    return NextResponse.json({ ok: false, error: err.message })
  }
}
