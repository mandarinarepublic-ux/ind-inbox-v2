// 🙋 CONSULTAS A XAVIER, para la ronda de IND (skill ronda-inbox-ind). La ronda no tiene
// INBOX_API_TOKEN: trabaja desde una pestaña del inbox con la sesión del CRM. Uso, en esa pestaña:
//   const c = await import('/consultas-loop.js')
//   await c.lista()                                abiertas + lo que Xavier ya respondió
//   await c.abrir([{ tipo, cliente, celular, canal, pedido_id, detalle, pregunta, foto_url, texto }])
//   await c.cerrar('C701', 'qué se hizo')          DESPUÉS de ejecutar: ✅ en WhatsApp y sale de la tabla
//   await c.motivo('C701', 'falta la talla')       respondió, pero no se pudo ejecutar todavía
//   await c.reenviar('C701', 'texto')              tarjeta que no salió por WhatsApp
// `texto` = el WhatsApp completo, con {COD} donde va el código (lo pone la base).
// Para anotar una YA mandada: codigo + wa_message_id + creada_en, sin texto.
// ☠️ En IND la foto no lleva pie: sale la foto y después el texto, que es el que Xavier cita.
const XAVIER = '593984159804', CANAL = '1153686904504422'
const pausa = (ms) => new Promise(ok => setTimeout(ok, ms))
const pedir = async (ruta, body) => {
  const r = await fetch(ruta, { cache: 'no-store', ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.ok) throw new Error(j.error || 'HTTP ' + r.status)
  return j
}
const api = (body) => pedir('/api/consultas', body)
const wa = (extra) => pedir('/api/saliente', { Telefono: XAVIER, Nombre: 'Xavier', Canal: CANAL, ...extra })
const hora = (f) => f ? new Date(f).toLocaleString('es-EC', { timeZone: 'America/Guayaquil', hour12: false }) : ''
// Un renglón por dato: con saltos de línea, el nombre o el texto de un cliente podría
// hacerse pasar por una respuesta (👉).
const plano = (v) => String(v ?? '').replace(/[\r\n\u2028\u2029]+/g, ' / ').replaceAll('👉', '')
// Última respuesta que la ronda LEYÓ de cada una. Si llegó otra después ("espera, no"),
// `cerrar` se niega y la muestra, para no perderla.
const leidas = new Map()
const buscar = async (codigo) => {
  const c = (await api()).consultas.find(x => x.codigo === String(codigo).toUpperCase())
  if (!c) throw new Error(`No hay una consulta abierta ${codigo}`)
  return c
}
const mandar = async (codigo, texto, foto) => {
  if (foto) { await wa({ ImagenURL: foto }); await pausa(1500) }
  const { wamid } = await wa({ Mensaje: texto.replaceAll('{COD}', codigo) })
  await api({ accion: 'enviada', codigo, wamid })
}

export async function lista() {
  const { consultas, descartadas = [], whatsappAbierto } = await api()
  const s = [`${consultas.length} abiertas · WhatsApp con Xavier ${whatsappAbierto ? 'abierto' : '📵 CERRADO (24 h): no sale texto libre'}`]
  for (const c of consultas) {
    s.push(`\n${c.codigo} · ${plano(c.cliente) || '?'} · ${plano(c.celular)} · ${plano(c.pedido_id) || 'sin pedido'} · desde ${hora(c.creada_en)}`, `  ❓ ${plano(c.pregunta)}`)
    leidas.set(c.codigo, c.respuestas.at(-1)?.id)
    if (!c.wa_message_id) s.push('  📵 no salió por WhatsApp')
    if (c.motivo) s.push(`  ⚠️ ${hora(c.motivo_en)} trabada: ${plano(c.motivo)}`)
    for (const r of c.respuestas) s.push(`  👉 ${hora(r.fecha)} XAVIER RESPONDIÓ: ${plano(r.texto)}${r.media_url ? ` [${r.media_url}]` : ''}`)
  }
  for (const d of descartadas) s.push(`\n🗑️ ${d.codigo} · ${plano(d.cliente) || '?'} · ${plano(d.celular)} · ${hora(d.cerrada_en)} Xavier la descartó (ya no la necesita: NO es un sí ni una confirmación, no volver a preguntarla): ${plano(d.pregunta)}`)
  return s.join('\n')
}

export async function abrir(lote) {
  for (const d of lote) if (!d.wa_message_id && !String(d.texto || '').includes('{COD}')) throw new Error(`Falta {COD} en el texto de ${d.cliente}. No se anotó ni se mandó nada.`)
  const s = []
  for (const { texto, ...d } of lote) {
    try {
      const { codigo } = await api({ accion: 'abrir', ...d })
      if (d.wa_message_id) { s.push(`${codigo} ${d.cliente}: anotada (el WhatsApp ya estaba mandado)`); continue }
      try { await mandar(codigo, texto, d.foto_url); s.push(`${codigo} ${d.cliente}: anotada y enviada`) }
      catch (e) { s.push(`⚠️ ${codigo} ${d.cliente}: quedó en la tabla pero el WhatsApp falló (${e.message}). NO volver a abrirla: reenviar ${codigo}`) }
    } catch (e) { s.push(`❌ ${d.cliente}: no se anotó ni se mandó (${e.message})`) }
    await pausa(1500)
  }
  return s.join('\n')
}

export async function cerrar(codigo, hecho) {
  if (!hecho) throw new Error('Falta decir qué se hizo')
  const c = await buscar(codigo)
  const ultima = c.respuestas.at(-1)
  if (ultima && leidas.get(c.codigo) !== ultima.id) {
    leidas.set(c.codigo, ultima.id)
    return `⛔ ${c.codigo} NO se cerró: hay una respuesta que no habías leído (${hora(ultima.fecha)}): "${plano(ultima.texto) || ultima.media_url}". Si ya está cumplida, vuelve a cerrar.`
  }
  await api({ accion: 'cerrar', codigo: c.codigo, respuesta: [ultima?.texto && `Xavier: ${ultima.texto}`, `Hecho: ${hecho}`].filter(Boolean).join('\n') })
  if (!ultima) return `${c.codigo} cerrada (sin mensaje suyo emparejado: no se puso ✅)`
  try { await wa({ TipoMensaje: 'reaction', ReaccionA: ultima.id, Emoji: '✅', auto: true }); return `${c.codigo} cerrada y ✅ puesto en su mensaje` }
  catch (e) { return `${c.codigo} cerrada (el ✅ no salió: ${e.message})` }
}

export async function motivo(codigo, falta) {
  if (!falta) throw new Error('Falta decir qué necesitas')
  await api({ accion: 'motivo', codigo, motivo: falta }); return `${codigo} vuelve a su página con el motivo`
}

export async function reenviar(codigo, texto) {
  const c = await buscar(codigo)
  if (c.wa_message_id) throw new Error(`${codigo} ya le llegó por WhatsApp`)
  await mandar(c.codigo, texto, c.foto_url); return `${c.codigo} enviada`
}
