// lib/asegurar-media.js — Un archivo del cliente queda GUARDADO al llegar, o se avisa.
//
// ☠️ POR QUÉ EXISTE (21-dic-2026). El webhook intentaba guardar cada archivo UNA sola
// vez. Si esa vez fallaba (un .ai pesado, un tropiezo de Meta o del bucket) nadie lo
// volvía a intentar y nadie se enteraba: "Sabi regalo.ai" (IND, 5-dic) quedó colgando
// del media_id y Meta lo borró antes de que alguien lo abriera.
//
// Ahora, en el MISMO momento en que llega el mensaje: hasta 5 intentos con esperas
// crecientes. Si aun así no queda guardado, el chat muestra un aviso interno para
// pedirle el archivo al cliente mientras todavía está hablando. Nada corre por reloj.
//
// Módulo PURO: recibe `archivar` (archivarMediaDetalle) y `dormir`, para probarlo.

// Esperas ANTES de cada intento. Total ~1:45 min, dentro del maxDuration del webhook.
export const ESPERAS_MS = [0, 3000, 10000, 30000, 60000]

// Sin estos datos no hay intento que valga: reintentar solo gasta tiempo.
const SIN_ARREGLO = new Set(['sin_media_id', 'sin_token'])

/**
 * @returns {Promise<{ url: string|null, motivo: string|null, intentos: number }>}
 */
export async function asegurarMedia({ mediaId, wamid, archivar, dormir = esperar, esperas = ESPERAS_MS }) {
  let ultimo = { url: null, motivo: 'sin_intentar' }
  let intentos = 0
  for (const ms of esperas) {
    if (ms) await dormir(ms)
    intentos += 1
    try {
      ultimo = await archivar({ mediaId, wamid })
    } catch (e) {
      ultimo = { url: null, motivo: `error: ${String(e?.message || e).slice(0, 120)}` }
    }
    if (ultimo?.url) return { url: ultimo.url, motivo: null, intentos }
    if (SIN_ARREGLO.has(ultimo?.motivo)) break
    console.warn('[asegurar-media] intento', intentos, 'falló', wamid, ultimo?.motivo)
  }
  return { url: null, motivo: ultimo?.motivo || 'desconocido', intentos }
}

/** Texto del aviso interno que ve quien atiende cuando el archivo no se pudo guardar. */
export function textoAvisoArchivo({ nombreArchivo, tipo, motivo }) {
  const que = nombreArchivo ? `"${nombreArchivo}"` : (tipo === 'documento' ? 'un documento' : `un archivo (${tipo || 'adjunto'})`)
  return [
    `⚠️ No se pudo guardar ${que} que mandó el cliente.`,
    'WhatsApp lo borra en unos días: ábrelo ya desde el chat, o pídele que lo reenvíe (si pesa mucho, por correo o link de Drive).',
    `Motivo técnico: ${motivo || 'desconocido'}`,
  ].join('\n')
}

function esperar(ms) {
  return new Promise((r) => setTimeout(r, ms))
}
