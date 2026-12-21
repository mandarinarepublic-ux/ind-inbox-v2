// Las ÚNICAS rutas del inbox de IND que nunca piden sesión, porque quien las
// llama no puede tener una. Salen del inventario MEDIDO del 8-ago-2026
// (docs/INVENTARIO-RUTAS-IND-2026-08-08.md), no de la memoria de nadie.
//
// Cada una se defiende sola:
//   /api/webhook           → firma de Meta con META_APP_SECRET (7.880 llamadas en 3 días)
//   /api/cron/seguimientos → CRON_SECRET (3 llamadas en 3 días)
//   /api/cron/pendientes   → CRON_SECRET (recordatorio de pendientes por Telegram,
//                            cada 5 min — puerto desde MANDI el 13-ago-2026)
//   /api/pago-dlocal       → secreto compartido en la URL (mismo mecanismo que en
//                            MANDI, verificado ahí: 401 sin él)
//
// ⚠️ DECISIÓN DEL DUEÑO, 15-ago-2026: hasta acá esta lista decía "IND no tiene
// SOCIAL ni dLocal, no copies la lista de MANDI" — y era cierto. El dueño pidió
// explícitamente sumar dLocal reutilizando la cuenta de MANDI (ver
// lib/dlocal.js). `/api/pago-dlocal` se agrega a propósito, no por copiar de
// memoria: SOCIAL sigue sin existir en IND y sigue afuera.
//
// ⚠️ Agregar algo acá es abrir una puerta al internet entero. Si alguna vez hay
// que hacerlo, que sea con tráfico medido en la mano, como se hizo con esta lista.
export const RUTAS_PUBLICAS = [
  '/api/webhook',
  '/api/cron/seguimientos',
  '/api/cron/pendientes',
  // Aviso de mensajes que NO le llegaron al cliente, cada 30 min. Se sumó el
  // 21-ago junto con el cron: en MANDI se desplegó SIN esto y el cron nació
  // muerto — Vercel lo llamaba y el candado lo mandaba al login.
  '/api/cron/entregas',
  // Aviso diario de posibles pagos sin pedido. Va acá por lo MISMO que los de
  // arriba: un cron detrás del candado devuelve 401 y se ve igual que uno sano —
  // la tarea no corre nunca y nadie se entera. Ya pasó con `entregas` en MANDI.
  '/api/cron/pagos',
  // Esperas de los FLUJOS, cada 5 min (puerto desde MANDI, 15-sep-2026). Mismo
  // motivo que los crons de arriba: detrás del candado no correría nunca.
  '/api/cron/flujos',
  // 🛍️ Revisión diaria del catálogo de WhatsApp contra indlovers.com (30-nov-2026).
  '/api/cron/catalogo',
  // 📎 Reintento automático de archivos entrantes sin guardar (21-dic-2026), CRON_SECRET.
  '/api/cron/media',
  // 🛍️ Lista de productos para la fuente programada del catálogo en Commerce Manager.
  // La lee Meta, sin sesión. Solo trae lo que la tienda ya publica en /products.json.
  '/api/feed-catalogo',
  '/api/pago-dlocal',
  // 💳 Aviso de pago aprobado de Payphone (10-nov-2026, port de MANDI). Lo llama
  // Payphone, sin sesión. Se defiende con PAYPHONE_NOTIFY_SECRET en la URL
  // (sin él rechaza todo) y re-consultando la transacción a Payphone.
  '/api/pago-payphone',
  // 🎁 Código de acceso del club de premios (15-oct-2026). Lo llama el SERVIDOR del
  // club, sin sesión. Se defiende con su propia llave (FIDELIDAD_OTP_TOKEN) y solo
  // manda un código de 6 dígitos a un celular de Ecuador (lib/codigo-acceso.js).
  '/api/codigo-acceso',
]

/**
 * ¿Esta ruta queda fuera del candado?
 *
 * Compara la ruta completa o una subruta con separador, NUNCA con `startsWith`
 * a secas: si no, `/api/webhook-falso` pasaría por ser `/api/webhook`.
 */
export function esRutaPublica(pathname) {
  const p = String(pathname || '')
  return RUTAS_PUBLICAS.some((r) => p === r || p.startsWith(r + '/'))
}
