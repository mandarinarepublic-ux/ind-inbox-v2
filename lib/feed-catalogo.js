// lib/feed-catalogo.js — 🛍️ La lista de productos que Meta puede leer sola cada día
// para el catálogo de WhatsApp de IND (1522125412466684, el del 3326). Port de MANDI
// (wa-inbox-next, 13/19-oct-2026) el 30-nov-2026. Módulo PURO.
//
// Con esta lista como "fuente de datos programada" en Commerce Manager, lo que se
// publica en indlovers.com aparece en WhatsApp al día siguiente sin tocar nada.
// ⚠️ La fuente la crea una PERSONA en Commerce Manager (la API no puede: el usuario
// del sistema no tiene "Administrar catálogo"). Hasta entonces esta ruta existe pero
// Meta no la lee; la revisión diaria (/api/cron/catalogo) igual compara.
//
// El `id` es el id de PRODUCTO de Shopify: el mismo que ya usa el catálogo de IND (sus
// retailer_id son ids de Shopify, lib/canales.js) y el que el inbox resuelve en los
// pedidos (crm.productos_shopify, tienda INDSTORE). La fuente es /products.json de la
// tienda, que es público: solo trae lo publicado en la tienda online.
//
// ☠️ En modo REEMPLAZAR Meta borra todo lo que falte en la lista: una lista corta por
// un error de Shopify vaciaría el catálogo de WhatsApp. Por eso existe MINIMO_PRODUCTOS.

/** Debajo de esto la lista se considera rota y la ruta responde error (Meta no toca nada).
 *  indlovers.com tiene 644 publicados (30-nov-2026). Si un día se baja a propósito, bajar esto. */
export const MINIMO_PRODUCTOS = 300

export const COLUMNAS = ['id', 'title', 'description', 'availability', 'condition', 'price', 'sale_price',
  'link', 'image_link', 'additional_image_link', 'brand', 'product_type']

const sinHtml = (h) => String(h || '')
  .replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|li|div|h\d)>/gi, ' ')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/\s+/g, ' ').trim()

const precio = (n) => `${Number(n).toFixed(2)} USD`

/** Un producto de /products.json → fila del feed, o null si no se puede publicar (sin foto o sin precio). */
export function filaDeProducto(p, dominio = 'https://indlovers.com') {
  const fotos = (p?.images || []).map((i) => i?.src).filter(Boolean)
  const variantes = (p?.variants || []).filter((v) => Number(v?.price) > 0)
  if (!p?.id || !p?.handle || !fotos.length || !variantes.length) return null
  const disponibles = variantes.filter((v) => v.available)
  // El precio que ve el cliente: la variante más barata de las que hay en stock.
  const base = (disponibles.length ? disponibles : variantes)
    .reduce((a, v) => (Number(v.price) < Number(a.price) ? v : a))
  const antes = Number(base.compare_at_price)
  const conDescuento = antes > Number(base.price)
  const titulo = String(p.title || '').trim().slice(0, 200)
  return {
    id: String(p.id),
    title: titulo,
    // Meta exige descripción: sin texto en Shopify, va el título.
    description: (sinHtml(p.body_html) || titulo).slice(0, 5000),
    availability: disponibles.length ? 'in stock' : 'out of stock',
    condition: 'new',
    price: precio(conDescuento ? antes : base.price),
    sale_price: conDescuento ? precio(base.price) : '',
    link: `${dominio}/products/${p.handle}`,
    image_link: fotos[0],
    additional_image_link: fotos.slice(1, 10).join(','),
    brand: String(p.vendor || 'IND').trim() || 'IND',
    product_type: String(p.product_type || '').trim(),
  }
}

const celda = (v) => {
  const s = String(v ?? '')
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** Filas publicables del feed, o error si son tan pocas que REEMPLAZAR vaciaría el catálogo. */
export function filasSeguras(productos, dominio, minimo = MINIMO_PRODUCTOS) {
  const filas = (productos || []).map((p) => filaDeProducto(p, dominio)).filter(Boolean)
  if (filas.length < minimo) throw new Error(`solo ${filas.length} productos publicables (mínimo ${minimo}): no se entrega la lista`)
  return filas
}

/** Productos de Shopify → CSV con encabezado, listo para Meta. */
export function csvDelFeed(productos, dominio, minimo = 0) {
  const filas = filasSeguras(productos, dominio, minimo)
  return [COLUMNAS.join(','), ...filas.map((f) => COLUMNAS.map((c) => celda(f[c])).join(','))].join('\n') + '\n'
}
