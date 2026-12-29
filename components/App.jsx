'use client'
import { imagenParaWhatsapp } from '@/lib/imagen-whatsapp'
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { prefillPedido as prefillDeFormulario } from '@/lib/formularios'
import { sendReaction, fetchInboxSync, fetchHilo, buscarEnMensajes, sendReply, sendImageUrl as sendImageUrlApi, updateContact, updateEtapa, updateDeuda, updateSinAutomaticos, updateTipoContacto, fetchPedidosChat, isDemo, sendInteractiveButtons, sendFormulario, toggleIAMode, sendVideo, sendDocumento, sendAudio, enviarAudioUrl, enviarDocumentoUrl, sendImageFile, precacheMedia, setCanalActivo, getCanalActivo, reenviarPieza, hayVersionNueva, fetchEtiquetas, crearEtiquetaApi, editarEtiquetaApi, ponerEtiquetaApi, quitarEtiquetaApi, sendCarrusel, getAutomatizaciones } from '@/lib/api-client'
import { CANALES, CANAL_POR_DEFECTO, canalDePhoneId, phoneIdDeCanal } from '@/lib/canales'
import { ETAPAS, chipsDeChat, alertaVentanaCierra, necesitaConfirmarAtendido } from '@/lib/gestion'
import { FILTRO_INICIAL, prepararVista, alternar, pasaFiltro, conteos, compararEspera, compararEsperaNuevos, compararConPuntaje } from '@/lib/filtro-chats'
import { sumarOverride, aplicarOverrides } from '@/lib/overrides'
import FiltrosLista from '@/components/FiltrosLista'
import { motivoIASinResponder } from '@/lib/ia-motivo'
import { MenuEtiquetas, AdminEtiquetas, ChipEtiqueta } from '@/components/Etiquetas'
import { expandirEtiquetas } from '@/lib/etiquetas-mapa'
import CarruselModal from '@/components/CarruselModal'
import { guardadoCarrusel } from '@/lib/carrusel'
import { etiquetaPedido, etapaVigente, tail9 } from '@/lib/etiqueta-crm'
import { puntajeChat, valorOrden } from '@/lib/puntaje'
import { queBuscar as queBuscarPedido } from '@/lib/buscar-pedido'
import { avisoDeFormato } from '@/lib/audio-nota-voz'
import { adjuntosDeRespuesta } from '@/lib/adjuntos-respuesta'
import { citaUnaVez } from '@/lib/cita'
import { claveRespuesta, decidirRespuestaRapida, haceTexto } from '@/lib/respuesta-repetida'
import { debePausar, hayNovedad, EVENTOS_ACTIVIDAD } from '@/lib/inactividad'
import { pestanaGuardada } from '@/lib/pestana'
import { fusionarHilo } from '@/lib/hilo-historico'
import { pedidosPorResolver } from '@/lib/pedido-en-vivo'
import { tramosPorMes } from '@/lib/meses-chat'
import { claveSalto, tramoDelCitado, estaCargado } from '@/lib/ir-a-cita'
import { estadoVisible } from '@/lib/bandeja'
import { buildConvs, fmtDate, parseDate as _parseDate } from '@/lib/utils'
import { pautaAbierta, etiquetaVencePauta } from '@/lib/bandeja'
import { vecinoEnLista, siguienteTrasAtender, hayLogroPendientes } from '@/lib/siguiente-chat'
import { reaccionesNuestras, reaccionesDelCliente, seMuestraComoBurbuja, puedeReaccionar, siguienteReaccion } from '@/lib/reacciones'
import { Spinner, Avatar, ContactRow, MessageBubble, Toast } from '@/components/Components'
import RightPanel from '@/components/RightPanel'
import Contactos, { PlantillaModal } from '@/components/Contactos'
import Automatizaciones from '@/components/Automatizaciones'
import Indi from '@/components/Indi'
import PendientesMandi from '@/components/PendientesMandi'
import PushToggle from '@/components/PushToggle'
import AvisoSesion from '@/components/AvisoSesion'
import AvisoBloqueoCuenta from '@/components/AvisoBloqueoCuenta'
import { actualizarNoLeidos, notificar } from '@/lib/notif'
import { hayQueConfirmarDescarte, AVISO_DESCARTAR_PEDIDO, anchoPanelPedido, anchoPanelMinimo, bytesDeDataUrl, MAX_HOJA_BYTES, TOPE_ENVIO_HOJA_MS, MSG_HOJA_SIN_CONFIRMAR } from '@/lib/pedido-manual'
import { decidirArrastre } from '@/lib/arrastre'
import { decidirPegado, decidirAdjuntos, TOPE_FOTOS } from '@/lib/adjuntos'
import { piezasDeReenvio, destinosParaReenviar, resumenDeReenvio } from '@/lib/reenvio'
import nextDynamic from 'next/dynamic'
import { etiquetaTelefono } from '@/lib/cliente-sin-telefono'
import { useCerrarConEsc } from '@/lib/cerrar-con-esc'
import { explicarError } from '@/lib/error-con-paso'

// ☠️ FLUJOS SE CARGA APARTE Y SOLO AL ENTRAR. React Flow pesa ~150 kB gz: metido
// en el bundle principal, lo pagaría cada vendedor en cada carga del inbox aunque
// nunca abra la pestaña. (Puerto desde MANDI, 15-sep-2026.)
const Flujos = nextDynamic(() => import('@/components/flujos/Flujos'), { ssr: false })

// ⚡ Las pestañas ocultas (Contactos, Autos, INDI, Flujos) viven SIEMPRE montadas y se
// redibujaban con cada letra de la caja de texto (port de MANDI 1c23d78). Con memo solo
// se redibujan si cambian sus propiedades: `active` y funciones estables.
const ContactosMemo = React.memo(Contactos)
const AutomatizacionesMemo = React.memo(Automatizaciones)
const IndiMemo = React.memo(Indi)
const FlujosMemo = React.memo(Flujos)
const PendientesMandiMemo = React.memo(PendientesMandi)

// ── Ancho del panel derecho: UNA sola fuente ──────────────────────
// Lo usan el asa de arrastre, la restauración de localStorage y el ensanchado
// automático del PEDIDO MANUAL. Tienen que salir del mismo lado: si el máximo
// del asa quedara MENOR que el ancho al que se abre el formulario, el primer
// arrastre devolvería el panel de un salto hacia atrás y se sentiría como que el
// asa "se queda aplastada".
const ANCHO_MIN = 260
const ANCHO_MAX = 680

// Con el formulario abierto el panel mide lo que mide el formulario, ni más ni
// menos: si sobra, el vacío se reparte a los lados y el panel le roba pantalla
// al chat para nada. Y el PISO sube, porque por debajo de cierto ancho el CRM se
// pasa solo a su diseño de celular. Los dos números se DERIVAN de `ESCALA_PEDIDO`
// (ver lib/pedido-manual.js): si alguien toca la escala, se mueven con ella.
const ANCHO_PEDIDO     = anchoPanelPedido()   // hoy 560 → 800 px internos
const ANCHO_MIN_PEDIDO = anchoPanelMinimo()   // hoy 538 → 769 px internos, justo sobre el corte

// Paleta IND
const C = {
  bg:        '#0A0A0A',
  surface:   '#0D0D0D',
  surface2:  '#111111',
  border:    '#1F1F1F',
  border2:   '#2A2A2A',
  cream:     '#F4F1EC',
  creamDim:  '#A09A90',
  creamFaint:'#3A3530',
}

// ── Capas de gestión (diseño 2026-09-22: docs/superpowers/specs/2026-09-22-gestion-chats-ind-design.md) ──
// Bandeja 🔴🟢⚫ (de quién es el turno) · temperatura AUTOMÁTICA (lib/temperatura.js,
// cuánto hace que habló el cliente) · etapa 💬💳🛒🔁 · 📌 le debemos · 🤫 · tipo de contacto.
// Un mensaje del cliente SOLO mueve la bandeja: nunca borra etapa, 📌, 🤫 ni tipo.
const VENTANA_MS = 24 * 60 * 60 * 1000

// Al RESPONDER una persona, la bandeja pasa a 'atendido'. Siempre: SOPORTE ya no es
// bandeja (la derivación de la IA es 🔴 + 📌 🎧, ver lib/gestion.js).
const estadoAlResponder = () => 'atendido'

const BANDEJAS = [
  { key:'pendiente', icon:'🔴', label:'Pendiente', color:'#f87171' },
  { key:'atendido',  icon:'🟢', label:'Atendido',  color:'#4ade80' },
  { key:'archivado', icon:'⚫', label:'Archivar',  color:C.creamDim },
]
const cortoBoton = (s, n = 18) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s))

// Botón de la cabecera del chat (bandeja, etapa, 📌, 🤫, 🏷️): mismo estilo para todos.
function BotonEje({ on, color, onClick, title, icon, label }) {
  return (
    <button onClick={onClick} title={title} style={{
      padding:'4px 6px', fontWeight: on ? 800 : 600, flexShrink:0,
      background: on ? `${color}22` : 'transparent',
      border: `${on ? 2 : 1}px solid ${on ? color : C.border2}`,
      color: on ? color : C.creamMuted,
      borderRadius:7, cursor:'pointer', fontFamily:'inherit', transition:'all .15s',
      boxShadow: on ? `0 0 8px ${color}44` : 'none',
    }}>
      <span className="hide-mobile" style={{ fontSize:11 }}>{icon} {label}</span>
      {/* En el celular no hay "pasar el mouse" para ver el title: el nombre va
          debajo del emoji, si no hay que saberse los botones de memoria. */}
      <span className="show-mobile eje-mob">
        <span style={{ fontSize:15, lineHeight:1 }}>{icon}</span>
        <span className="eje-mob-lbl">{label}</span>
      </span>
    </button>
  )
}
// Etapa de la venta en UN selector (20-nov-2026): eran 4 botones sueltos en el
// encabezado, que ya tenía 12 controles del mismo peso. El <select> nativo va
// invisible encima, así abre la lista propia del teléfono. Hace lo MISMO que los
// botones: elegir otra etapa la pone, "Sin etapa" quita la actual.
function SelectorEtapa({ etapas, actual, onElegir }) {
  const e = actual ? etapas[actual] : null
  const on = Boolean(e)
  const color = e?.color || C.creamMuted
  return (
    <label className="sel-etapa" title={on ? `Etapa: ${e.label} — cambiar o quitar` : 'Marcar la etapa de la venta'} style={{
      position:'relative', display:'inline-flex', alignItems:'center', flexShrink:0,
      padding:'4px 6px', fontWeight: on ? 800 : 600,
      background: on ? `${color}22` : 'transparent',
      border: `${on ? 2 : 1}px solid ${on ? color : C.border2}`,
      color: on ? color : C.creamMuted,
      borderRadius:7, cursor:'pointer', fontFamily:'inherit', transition:'all .15s',
      boxShadow: on ? `0 0 8px ${color}44` : 'none',
    }}>
      <span className="hide-mobile" style={{ fontSize:11 }}>{on ? `${e.icon} ${e.label}` : '🗂️ Etapa'} ▾</span>
      <span className="show-mobile eje-mob">
        <span style={{ fontSize:15, lineHeight:1 }}>{on ? e.icon : '🗂️'}</span>
        <span className="eje-mob-lbl">{on ? e.label : 'Etapa'} ▾</span>
      </span>
      <select aria-label="Etapa de la venta" value={actual || ''} onChange={(ev) => onElegir(ev.target.value)}
        style={{ position:'absolute', inset:0, width:'100%', height:'100%', opacity:0, cursor:'pointer', fontSize:16 }}>
        <option value="">— Sin etapa —</option>
        {Object.entries(etapas).map(([k, x]) => <option key={k} value={k}>{x.icon} {x.label}</option>)}
      </select>
    </label>
  )
}

const Separador = () => <span style={{ width:1, alignSelf:'stretch', background:C.border2, margin:'2px 2px', flexShrink:0 }} />

async function toJpeg(file) {
  return new Promise((resolve) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight
      canvas.getContext('2d').drawImage(img, 0, 0)
      URL.revokeObjectURL(url)
      canvas.toBlob(blob => resolve(new File([blob], 'imagen.jpg', { type: 'image/jpeg' })), 'image/jpeg', 0.92)
    }
    // Si el navegador no sabe dibujar esa imagen (un HEIC del iPhone, un archivo
    // a medio copiar), sin esto la promesa no se resuelve NUNCA: la vista se
    // queda esperando para siempre y no aparece ni la miniatura ni un error. Se
    // sigue con el archivo tal cual y que decida el envío.
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file) }
    img.src = url
  })
}

/**
 * Un `data:image/jpeg;base64,…` convertido en el mismo tipo de archivo que
 * entrega el 📎 de adjuntar, para que pueda seguir el camino de fotos de
 * siempre sin ningún trato especial.
 *
 * Nada de `fetch(dataUrl)`, que sería lo corto: acá el dato viene de otro
 * dominio por `postMessage` y pasarlo por la red —aunque sea "la red" de un
 * data URL— es darle a un string ajeno un camino que no necesita. `atob` no
 * sale del proceso, y si el base64 viene roto tira acá, antes de tocar nada.
 */
function archivoDesdeDataUrl(dataUrl, nombre) {
  const s = String(dataUrl)
  const crudo = atob(s.slice(s.indexOf(',') + 1))
  const bytes = new Uint8Array(crudo.length)
  for (let i = 0; i < crudo.length; i++) bytes[i] = crudo.charCodeAt(i)
  return new File([bytes], nombre, { type: 'image/jpeg' })
}

// ── EMOJI PICKER ──────────────────────────────────────────────────
const EMOJI_CATS = [
  { label:'😊', title:'Expresiones', emojis:['😊','😄','😂','🤣','😍','🥰','😘','😎','🤩','😜','😅','😭','😢','😡','🤔','🙏','👍','👎','❤️','🔥','💯','✅','⭐','🎉','🎊','💪','👏','🙌','💰','💸','🤝','😏','🫶','😋','🤑'] },
  { label:'👕', title:'Ropa',        emojis:['👕','👔','🧥','🧣','🧤','👗','👖','👟','👠','👜','🛍️','📦','🚚','💳','🏷️','📸','✂️','🎨','🖼️','📐','🧵','🪡','👒','🎒','💎','🪄','🎭','🎪'] },
  { label:'✍️', title:'Negocio',     emojis:['✍️','📝','📋','📌','📍','🔍','🔎','💡','⚡','🌟','💫','✨','🎯','📊','📈','📉','🗓️','⏰','🔔','📣','📲','💬','🗣️','📞','📧','🤖','🏆','🥇','💼','🔐'] },
  { label:'🌎', title:'Lugares',     emojis:['🌎','🇪🇨','🏠','🏪','📍','🗺️','✈️','🚗','🛵','🚴','🌤️','☀️','🌙','🌈','🌊','🌺','🌸','🍀','🎋','🏔️','🌴','🏖️','🌆','🏡','🛒'] },
]

function EmojiPicker({ onSelect, onClose }) {
  const [cat,    setCat]    = useState(0)
  const [search, setSearch] = useState('')
  const allEmojis = EMOJI_CATS.flatMap(c => c.emojis)
  const displayed = search.trim() ? allEmojis.filter(e => e.includes(search)) : EMOJI_CATS[cat].emojis
  return (
    <div style={{ position:'absolute', bottom:'100%', left:0, right:0, marginBottom:8, background:C.surface2, border:`1px solid ${C.border2}`, borderRadius:14, zIndex:60, overflow:'hidden', boxShadow:'0 8px 32px rgba(0,0,0,.8)' }}>
      <div style={{ padding:'8px 10px 6px', borderBottom:`1px solid ${C.border}`, display:'flex', gap:6, alignItems:'center' }}>
        <span style={{ fontSize:13, color:C.creamMuted }}>🔍</span>
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar emoji…" autoFocus
          style={{ flex:1, background:'transparent', border:'none', outline:'none', color:C.cream, fontSize:12, fontFamily:'Outfit,sans-serif' }} />
        <button onClick={onClose} style={{ background:'transparent', border:'none', color:C.creamMuted, cursor:'pointer', fontSize:15, padding:0, lineHeight:1 }}>✕</button>
      </div>
      {!search.trim() && (
        <div style={{ display:'flex', borderBottom:`1px solid ${C.border}` }}>
          {EMOJI_CATS.map((c,i) => (
            <button key={i} onClick={() => setCat(i)} title={c.title}
              style={{ flex:1, padding:'7px 0', background: cat===i ? `rgba(244,241,236,.06)` : 'transparent', border:'none', borderBottom: cat===i ? `2px solid ${C.cream}` : '2px solid transparent', cursor:'pointer', fontSize:18, transition:'all .15s' }}>
              {c.label}
            </button>
          ))}
        </div>
      )}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(9,1fr)', gap:1, padding:'8px', maxHeight:190, overflowY:'auto' }}>
        {displayed.map((emoji, i) => (
          <button key={i} onClick={() => onSelect(emoji)}
            style={{ background:'transparent', border:'none', borderRadius:7, cursor:'pointer', fontSize:22, padding:'5px 2px', lineHeight:1 }}
            onMouseEnter={e => e.currentTarget.style.background=`rgba(244,241,236,.08)`}
            onMouseLeave={e => e.currentTarget.style.background='transparent'}
          >{emoji}</button>
        ))}
        {displayed.length === 0 && <div style={{ gridColumn:'1/-1', textAlign:'center', padding:'20px 0', color:C.creamMuted, fontSize:12 }}>Sin resultados</div>}
      </div>
    </div>
  )
}

// Persistencia del "visto" por conversación → alimenta el badge de no leídos.
const SEEN_KEY  = 'ind_seen_v1'
const loadSeen  = () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') } catch { return {} } }
const saveSeen  = (m) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(m)) } catch {} }

export default function App() {
  const [vista,        setVista]        = useState('CHAT') // 'CHAT' | 'CONTACTOS' | 'AUTO' | 'FLUJOS' | 'INDI' | 'CONSULTAS'
  const [consultas,    setConsultas]    = useState(0) // contador de la pestaña 🙋
  // ☠️ FLUJOS NO SE MONTA HASTA QUE ALGUIEN ENTRA, y una vez montado queda vivo
  // (oculto) al cambiar de pestaña: desmontarlo tiraría un flujo a medio dibujar.
  const [flujosVisitado, setFlujosVisitado] = useState(false)
  useEffect(() => { if (vista === 'FLUJOS') setFlujosVisitado(true) }, [vista])
  // Canal = qué número se está atendiendo. La vista de chat es UNA sola y se
  // reutiliza; lo único que cambia es de dónde salen los datos y por dónde sale
  // la respuesta. Ver lib/canales.js.
  const [canal,        setCanal]        = useState(CANAL_POR_DEFECTO)
  const [pendientes,   setPendientes]   = useState({})   // { phoneId: nº pendientes }
  const [showTplModal, setShowTplModal] = useState(false)  // plantilla desde el chat (fuera de 24h)
  const [plantillaContacto, setPlantillaContacto] = useState(null) // {telefono, nombre}: contacto compartido sin chat
  // Reenviar: el mensaje elegido, el buscador de destino y el candado del envío.
  const [reenviando, setReenviando] = useState(null)
  const [buscaReenvio, setBuscaReenvio] = useState('')
  const [reenviandoAhora, setReenviandoAhora] = useState(false)
  // ⎋ Esc cierra «Reenviar a otro chat», igual que tocar el fondo (lib/cerrar-con-esc.js).
  useCerrarConEsc(() => setReenviando(null), !!reenviando)
  const [tplToast,     setTplToast]     = useState(null)
  const [convs,        setConvs]        = useState([])
  const [contacts,     setContacts]     = useState({})
  const [active,       setActive]       = useState(null)
  const [input,        setInput]        = useState('')
  // Envíos en fila por chat: { telefono: cuántos esperan turno o están saliendo }.
  // Reemplaza al viejo booleano `sending`, que había quedado muerto (nadie lo
  // encendía desde que handleSend dejó de bloquear).
  const [colaLen,      setColaLen]      = useState({})
  const [loading,      setLoading]      = useState(true)

  // ── Pausa por inactividad ───────────────────────────────────────
  // La pantalla encendida pero abandonada polleaba toda la noche: 1.177
  // llamadas de 4,36 MB entre la 1 y las 5 de la mañana, para 2 mensajes.
  // Los refs (y no estado) son a propósito: el tick los lee sin obligar a
  // meter nada en las dependencias del useEffect del polling, que es donde
  // vive el riesgo de dejar intervalos huérfanos.
  const actividadRef = useRef(Date.now())
  const pausadoRef   = useRef(false)
  const basePendRef  = useRef(null)      // contador al momento de pausar
  const [pausado, setPausado] = useState(false)
  const [novedadEnPausa, setNovedadEnPausa] = useState(false)
  const [lastSync,     setLastSync]     = useState(null)
  const [search,       setSearch]       = useState('')
  const [searchMode,   setSearchMode]   = useState('contacto') // 'contacto' | 'mensaje' | 'pedido'
  // Búsqueda por ID de pedido (lib/buscar-pedido.js): { [t9]: { pedido_id, estado_pedido, cliente } }
  const [pedidoHits,   setPedidoHits]   = useState(null)
  const [toast,        setToast]        = useState(null)
  // Reacciones que acabamos de mandar y todavía no vuelven del sync: wamid → emoji.
  const [reaccionLocal, setReaccionLocal] = useState({})
  const [versionNueva, setVersionNueva] = useState(false)
  // 🔖 Etiquetas (lib/etiquetas.js, port desde MANDI 13-oct-2026): el catálogo y
  // { telefono: [ids] }. El mapa llega en cada inbox-sync; el catálogo, al abrir y al editar.
  const [etiquetas, setEtiquetas] = useState([])
  const [etiquetasChat, setEtiquetasChat] = useState({})
  const [menuEtiquetas, setMenuEtiquetas] = useState(false)
  const [adminEtiquetas, setAdminEtiquetas] = useState(false)
  const [etiquetaOcupada, setEtiquetaOcupada] = useState(null)
  const [showCarrusel, setShowCarrusel] = useState(false)   // 🛍️ lib/carrusel.js
  // Cambios recién hechos en ESTA pestaña: un poll que salió antes del clic traería
  // el mapa viejo y la etiqueta "rebotaría". Se respetan 20 s.
  const etiquetasLocalRef = useRef({})   // telefono → { ids, hasta }
  const etiquetasRef = useRef([])
  const [showSidebar,  setShowSidebar]  = useState(true)
  const [showRight,    setShowRight]    = useState(false)
  // 🧾 "Crear pedido" desde la respuesta de un formulario de WhatsApp: el panel
  // derecho (escritorio o cajón) abre el PEDIDO MANUAL con estos datos.
  // { telefono, datos: prefillPedido(...), n: marca de tiempo del clic }.
  const [prefillPedido, setPrefillPedido] = useState(null)
  // 📌 Una foto del cliente elegida como PAGO o PRODUCTO en la burbuja:
  // { telefono, destino, url, n }. RightPanel la mete en el PEDIDO MANUAL (lo
  // abre con ella, o la suma al que ya está abierto).
  const [fotoPedido, setFotoPedido] = useState(null)
  const [rightWidth,   setRightWidth]   = useState(300) // ancho del panel derecho (px), redimensionable
  const [imgFiles,     setImgFiles]     = useState([]) // array de { file, preview }
  const [imgUploading, setImgUploading] = useState(false)
  const [imgProgress,  setImgProgress]  = useState(0)  // cuántas enviadas
  const [imgResult,    setImgResult]    = useState(null)
  const [isVideo,      setIsVideo]      = useState(false)
  // Un audio seleccionado. Va aparte de `isVideo` porque se manda por otro camino
  // (`sendAudio`, que además CONVIERTE a OGG/Opus para que salga como nota de voz).
  const [isAudio,      setIsAudio]      = useState(false)
  // Un DOCUMENTO ocupa la tanda entero, igual que el video y el audio: no se
  // mezcla con fotos ni se manda de a varios.
  const [isDoc,        setIsDoc]        = useState(false)
  // Aviso de qué va a pasar con el archivo: "se convertirá" o "ya está listo". Se
  // muestra ANTES de mandar — enterarse por el chat del cliente de que salió como
  // adjunto en vez de nota de voz es la pantalla mintiendo.
  const [avisoAudio,   setAvisoAudio]   = useState('')
  // Aviso corto de los adjuntos ("eso no es una foto", "ya no caben más"). Sin
  // esto, pegar algo que no sirve no hace NADA en pantalla y parece un bug.
  const [avisoAdjunto, setAvisoAdjunto] = useState('')
  // Solo para pintar la capa de "suelta la foto acá" mientras se arrastra un
  // archivo por encima del chat. Ojo: NO es `arrastrandoAsa`, que es el del asa
  // del panel derecho.
  const [soltarAqui,   setSoltarAqui]   = useState(false)
  const [filtro,       setFiltro]       = useState(FILTRO_INICIAL)
  // 📤 La hoja del pedido saliendo: { tel, id, estado:'enviando'|'ok'|'error', msg? }
  // o null. Es el ÚNICO aviso de "se está enviando" en el chat, venga del 📤 del
  // historial o del botón de adentro de VER PEDIDO (23-nov-2026: con dos burbujas
  // titilando a la vez parecía que salían dos fotos). Y no se apaga hasta que la
  // foto ya se ve en el hilo: un hueco entre "enviando" y la foto deja la
  // impresión de que no salió.
  const [hojaEnviando, setHojaEnviando] = useState(null)
  const hojaTimerRef = useRef(null)
  useEffect(() => () => clearTimeout(hojaTimerRef.current), [])
  /** Lo llaman el envío (`handleEnviarHojaPedido`) y RightPanel (`onEnviandoHoja`). */
  const avisarHoja = (v) => {
    clearTimeout(hojaTimerRef.current)
    if (!v) {
      // RightPanel apaga al cancelar (cambio de chat): solo si seguía "enviando".
      // Un resultado ya pintado (✅ / ❌) se queda hasta su propio tiempo.
      setHojaEnviando(h => (h?.estado === 'enviando' ? null : h))
      return
    }
    setHojaEnviando(h => (v.estado === 'enviando' && h?.id === v.id && h?.tel === v.tel && h.estado !== 'enviando') ? h : v)
    if (v.estado === 'error' || v.estado === 'duda') {
      hojaTimerRef.current = setTimeout(() => setHojaEnviando(h => (h?.id === v.id && h?.estado === v.estado ? null : h)), v.estado === 'duda' ? 20000 : 12000)
    }
  }
  // Botón ⇅ de 🔴, tres posiciones que se recorren con cada clic:
  //   'antiguos' = la regla de siempre (compararEspera)
  //   'nuevos'   = el que escribió último arriba
  //   'puntaje'  = 🎯 probabilidad de compra (lib/puntaje.js): ⭐ y verdes arriba
  // Se recuerda en ESTE navegador. La clave vieja (`ind_pend_nuevos_arriba`) se
  // sigue leyendo para no cambiarle el orden a nadie al desplegar.
  const [ordenPend, setOrdenPend] = useState('antiguos')
  useEffect(() => {
    try {
      const v = localStorage.getItem('ind_pend_orden')
      if (v === 'antiguos' || v === 'nuevos' || v === 'puntaje') setOrdenPend(v)
      else if (localStorage.getItem('ind_pend_nuevos_arriba') === '1') setOrdenPend('nuevos')
    } catch { /* modo privado */ }
  }, [])
  const alternarOrdenPend = () => setOrdenPend(v => {
    const sig = v === 'antiguos' ? 'nuevos' : v === 'nuevos' ? 'puntaje' : 'antiguos'
    try { localStorage.setItem('ind_pend_orden', sig) } catch { /* modo privado */ }
    return sig
  })
  const pendNuevosArriba = ordenPend === 'nuevos'
  const [showBtnPanel, setShowBtnPanel] = useState(false)
  const [btnTexts,     setBtnTexts]     = useState(['', '', ''])
  const [sendingBtns,  setSendingBtns]  = useState(false)
  const [showEmoji,    setShowEmoji]    = useState(false)
  const [togglingIA,   setTogglingIA]   = useState(false)
  const localIARef = useRef({})

  const endRef     = useRef(null)
  const pollRef    = useRef(null)
  const fileRef    = useRef(null)
  const msgsRef    = useRef(null)
  // 📱 Mismo corte que el CSS (767px). Solo para textos que el CSS no puede
  // cambiar, como el placeholder: el diseño de celular vive en el <style>.
  const [esCelular, setEsCelular] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 767px)')
    if (!mq) return
    const alCambiar = () => setEsCelular(mq.matches)
    alCambiar()
    mq.addEventListener?.('change', alCambiar)
    return () => mq.removeEventListener?.('change', alCambiar)
  }, [])
  const autoScroll = useRef(true)
  const prevMsgLen = useRef(0)
  // ⚡ Las funciones MÁS RECIENTES para filas y burbujas memorizadas (ver el final de
  // components/Components.jsx): una fila que no se redibujó llama por acá, nunca a una
  // versión vieja con otro chat en su cierre.
  const ultimasRef = useRef({})
  // Estable para ContactosMemo: abrir un chat desde el directorio es un clic inmediato.
  const abrirDesdeContactos = useCallback((tel) => ultimasRef.current.abrirChatDesdeContactos?.(tel), [])
  const avisoRef   = useRef(null)  // temporizador del aviso de adjuntos
  const taRef      = useRef(null)  // caja de texto del compositor (para enfocarla al citar)
  // Mensaje que se está citando al responder (null = ninguno).
  const [citando, setCitando] = useState(null)
  const [cargandoMas, setCargandoMas] = useState(false)

  // ── Cuántas filas se DIBUJAN de la lista ────────────────────────────────
  // ⚠️ Es un tope de DIBUJADO, no de carga. Los datos siguen completos: el
  // buscador encuentra a todos y los contadores de cada bandeja cuentan sobre
  // el total. Esconder conversaciones es el bug que más ha vuelto en este
  // inbox; recortar lo que React tiene que pintar no esconde nada.
  //
  // Medido el 28-ago: la bandeja ATENDIDOS de IND tiene 4.011 conversaciones
  // contra 43 de PENDIENTES. Sin tope, CADA LETRA que se escribe en la caja
  // vuelve a construir esas 4.011 filas —el texto vive en el estado de este
  // componente— y por eso las letras aparecían con retraso. No era la red.
  const [tope, setTope] = useState(100)

  const [refreshKey, setRefreshKey] = useState(0)
  const [refrescando, setRefrescando] = useState(false)
  const localStatusRef = useRef({})
  const localCamposRef = useRef({}) // overrides optimistas de etapa/📌/🤫/tipo (lib/overrides.js)
  const alertadosRef   = useRef(new Set()) // leads calientes ya notificados (1 aviso por ventana)
  const pendingRef     = useRef({}) // mensajes optimistas por teléfono, hasta que Make los registre
  // Fila de salida POR CONVERSACIÓN. Como los envíos ya no bloquean la interfaz, el
  // vendedor puede disparar una respuesta rápida de 4 fotos y, encima, mandar la foto
  // de otro producto: sin fila, esa foto se colaba ENTRE las de la respuesta rápida y
  // al cliente le llegaba todo mezclado. Acá lo que se clickea primero sale primero y
  // COMPLETO antes de que empiece lo siguiente. Chats distintos no se esperan entre sí.
  const colaRef        = useRef({})
  // Respuestas rápidas por "cliente|respuesta": { estado: 'enviando'|'enviada'|'fallida', at }.
  // Es un ref y NO estado a propósito: el candado tiene que cerrarse en el MISMO
  // clic, sin esperar a que React vuelva a pintar. Ver lib/respuesta-repetida.js.
  const rapidasRef     = useRef({})
  const seenRef        = useRef(null) // { telefono: epochMs } — última vez que se vio cada chat
  // Hilos completos ya descargados, por teléfono (carga por chat: /api/hilo).
  // La lista lateral solo trae el ÚLTIMO mensaje de cada conversación, así que el
  // historial vive aquí y se re-inyecta en cada poll para que no se recorte.
  const hilosRef       = useRef({})
  const activeRef      = useRef(null)
  const backGuardRef   = useRef(false) // móvil: entrada de historial empujada al abrir un chat (el "atrás" del celu vuelve a la lista en vez de salir de la app)
  const [msgHits,  setMsgHits]  = useState([])   // resultados de /api/buscar (modo Mensajes)
  const [buscando, setBuscando] = useState(false)

  // ── Panel derecho redimensionable (arrastra el borde izquierdo) ──
  const rightWidthRef = useRef(300)
  const resizingRef   = useRef(false)
  // Espejo en estado de `resizingRef`: solo sirve para pintar la capa que tapa
  // el iframe mientras se arrastra (ver más abajo).
  const [arrastrandoAsa, setArrastrandoAsa] = useState(false)
  useEffect(() => { rightWidthRef.current = rightWidth }, [rightWidth])

  // El ancho anterior va en una REF, no en estado, a propósito: hay que leerlo y
  // escribirlo dentro del mismo callback, y meter un `setRightWidth` dentro del
  // actualizador de un `useState` es un efecto secundario en un updater — React
  // los ejecuta dos veces en modo estricto y el ancho quedaría mal guardado.
  const anchoPrevioRef = useRef(null)

  // Qué panel tiene el formulario abierto. Son DOS y no un booleano suelto: el
  // panel de escritorio se pinta con `{activeConv && …}`, y `activeConv` sale de
  // un `find` sobre `convs` que se recalcula en CADA sondeo. Si un ciclo deja
  // fuera el chat activo, ese panel se desmonta y remonta, y su limpieza manda un
  // "false" mientras el cajón sigue con el formulario abierto. Con un booleano,
  // ese "false" apagaba el guard y volvíamos a descartar pedidos sin preguntar.
  const manualesRef = useRef({ escritorio: false, cajon: false })
  // Espejo en estado del mapa de arriba. El ref es el que manda en el guard
  // (hay que leerlo dentro del click, sin esperar a un render), pero un efecto no
  // puede reaccionar a un ref: esto es solo para enganchar y soltar el aviso de
  // `beforeunload` de las navegaciones duras.
  const [hayManualAbierto, setHayManualAbierto] = useState(false)

  // Qué panel está MIRANDO un pedido (VER PEDIDO, solo lectura). Va en un mapa
  // aparte del de arriba y NO entra en `hayQueConfirmarDescarte` a propósito:
  // ahí no hay nada escrito que perder, así que preguntar "¿lo descartas?" al
  // cerrarlo o al cambiar de chat sería molestar de gusto — y un aviso que
  // molesta de gusto se aprende a ignorar, que es como se pierde el que sí
  // importa. Lo ÚNICO que comparte con el formulario es el ancho del panel.
  const veresRef = useRef({ escritorio: false, cajon: false })
  // Espejo en estado de los DOS mapas: es lo que sube el piso del asa, y ese
  // piso hace falta con cualquiera de las dos vistas (el CRM se pasa a diseño de
  // celular por debajo de 768 px internos, mire uno o llene el otro). El aviso
  // de `beforeunload` NO usa este: ese sigue atado solo al formulario.
  const [hayAnchoPedido, setHayAnchoPedido] = useState(false)

  const recalcularAncho = useCallback(() => {
    setHayAnchoPedido(
      Object.values(manualesRef.current).some(Boolean) ||
      Object.values(veresRef.current).some(Boolean)
    )
  }, [])

  const anotarManuales = useCallback((mapa) => {
    manualesRef.current = mapa
    setHayManualAbierto(Object.values(mapa).some(Boolean))
    recalcularAncho()
  }, [recalcularAncho])

  const anotarVeres = useCallback((mapa) => {
    veresRef.current = mapa
    recalcularAncho()
  }, [recalcularAncho])

  // El ancho del panel, compartido por las dos vistas del CRM. Se llama DESPUÉS
  // de anotar el mapa correspondiente, porque para decidir si devolver el ancho
  // necesita ver el estado ya actualizado.
  const ajustarAnchoDelCrm = useCallback((abierto) => {
    if (abierto) {
      if (anchoPrevioRef.current === null) anchoPrevioRef.current = rightWidthRef.current
      // El ancho EXACTO del formulario, no "el que había si era mayor": si el
      // panel venía ancho, quedaba vacío a los lados y era justo la queja.
      setRightWidth(ANCHO_PEDIDO)
      return
    }
    // Si otro panel —o la otra vista— todavía tiene algo del CRM abierto, el
    // ancho se queda como está.
    if (Object.values(manualesRef.current).some(Boolean)) return
    if (Object.values(veresRef.current).some(Boolean)) return
    if (anchoPrevioRef.current !== null) {
      setRightWidth(anchoPrevioRef.current)
      anchoPrevioRef.current = null
      return
    }
    // Sin ancho guardado (lo abrió el otro panel): al menos volver al techo
    // normal, que si no el panel se queda más ancho de lo que el asa permite.
    setRightWidth(w => Math.min(ANCHO_MAX, w))
  }, [])

  // 📱 En el celular el cajón derecho mide 300 px: el formulario del CRM ahí no
  // entra. Con algo del CRM abierto EN EL CAJÓN, el cajón pasa a pantalla completa.
  const [crmEnCajon, setCrmEnCajon] = useState(false)
  const recalcularCrmEnCajon = () => setCrmEnCajon(!!(manualesRef.current.cajon || veresRef.current.cajon))

  const alPedidoManual = useCallback((donde, abierto) => {
    anotarManuales({ ...manualesRef.current, [donde]: abierto })
    ajustarAnchoDelCrm(abierto)
    recalcularCrmEnCajon()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anotarManuales, ajustarAnchoDelCrm])

  // El camino de VER PEDIDO: ensancha igual y no toca `manualesRef`, o sea que
  // el guard ni se entera. Esa separación es todo el punto.
  const alVerPedido = useCallback((donde, abierto) => {
    anotarVeres({ ...veresRef.current, [donde]: abierto })
    ajustarAnchoDelCrm(abierto)
    recalcularCrmEnCajon()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anotarVeres, ajustarAnchoDelCrm])

  // Una por instancia, y ESTABLES: `RightPanel` las tiene como dependencia de un
  // efecto, así que una función nueva en cada render lo dispararía a cada rato y
  // le pelearía el ancho al que esté arrastrando el asa.
  const alPedidoManualEscritorio = useCallback((abierto) => alPedidoManual('escritorio', abierto), [alPedidoManual])
  const alPedidoManualCajon      = useCallback((abierto) => alPedidoManual('cajon', abierto), [alPedidoManual])
  const alVerPedidoEscritorio    = useCallback((abierto) => alVerPedido('escritorio', abierto), [alVerPedido])
  const alVerPedidoCajon         = useCallback((abierto) => alVerPedido('cajon', abierto), [alVerPedido])

  /**
   * ¿Se puede soltar la conversación abierta? Decisión de Rodrigo: el asistente
   * del CRM son 4 pasos y un clic distraído en el chat de al lado no puede
   * tirarlos sin aviso. Devuelve false = quedarse donde estaba.
   *
   * Cuando el pedido se crea bien, `RightPanel` ya cerró el formulario antes de
   * esto, así que ahí no pregunta nada.
   */
  const puedoDejarLaConversacion = useCallback((destino) => {
    if (!hayQueConfirmarDescarte(manualesRef.current, activeRef.current, destino)) return true
    if (!window.confirm(AVISO_DESCARTAR_PEDIDO)) return false
    // Descartado: se limpia acá porque si el panel se DESMONTA (cerrar el chat,
    // cambiar de bandeja o de canal) no queda nadie que avise que se cerró.
    anotarManuales({ escritorio: false, cajon: false })
    return true
  }, [anotarManuales])

  // La ✕ del cajón móvil (y tocar fuera, que hace lo mismo) cierra el panel
  // derecho entero y con él el formulario. No es "cambiar de conversación", pero
  // para quien lo usa es el mismo gesto y se pierde lo mismo: pasa por el mismo
  // guard. Decisión de Rodrigo — preguntar en un caso y no en el otro se sentía
  // arbitrario.
  const cerrarCajonDerecho = useCallback(() => {
    if (!puedoDejarLaConversacion(null)) return
    setShowRight(false)
  }, [puedoDejarLaConversacion])

  // Las navegaciones DURAS —el 📊 que es un `<a href="/dashboard">` y el ↻ que
  // hace `location.reload()`, justo al pie de la lista de chats— se llevan la
  // página entera, y un `confirm` nuestro no las puede atrapar. El único que
  // llega a tiempo ahí es el aviso propio del navegador. Se engancha SOLO
  // mientras haya un formulario abierto: el resto del tiempo no molesta y no le
  // quita el bfcache a la app.
  useEffect(() => {
    if (!hayManualAbierto) return
    const alSalir = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', alSalir)
    return () => window.removeEventListener('beforeunload', alSalir)
  }, [hayManualAbierto])

  // Los límites del asa, en una ref: el efecto de abajo se suscribe UNA vez (si
  // se volviera a montar, repetiría la restauración de localStorage y pisaría el
  // ancho), así que no puede leer el estado — los lee de acá en cada movimiento.
  //
  // Con el formulario abierto sube el PISO, no el techo: angostar de más metería
  // el ancho interno por debajo de 768 y el CRM se pasaría a su diseño de
  // celular a mitad de un pedido. Ensanchar no rompe nada (solo agrega vacío a
  // los lados), así que el techo sigue siendo el de siempre.
  const limitesRef = useRef({ min: ANCHO_MIN, max: ANCHO_MAX })
  useEffect(() => {
    limitesRef.current = hayAnchoPedido
      ? { min: ANCHO_MIN_PEDIDO, max: ANCHO_MAX }
      : { min: ANCHO_MIN,        max: ANCHO_MAX }
  }, [hayAnchoPedido])

  // Botón "atrás" del celular: al abrir un chat empujamos una entrada de historial
  // (en openConv) y acá la consumimos para VOLVER A LA LISTA en vez de salir de la app.
  // Solo actúa si nosotros empujamos la entrada (backGuardRef); en desktop el back navega normal.
  useEffect(() => {
    const onPop = () => {
      if (backGuardRef.current) {
        backGuardRef.current = false
        setShowSidebar(true)   // muestra la lista de chats (no sale de la app)
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  useEffect(() => {
    try {
      const v = parseInt(localStorage.getItem('ind_right_width') || '', 10)
      if (v >= ANCHO_MIN && v <= ANCHO_MAX) setRightWidth(v)
    } catch {}
    const clamp = (w) => Math.min(limitesRef.current.max, Math.max(limitesRef.current.min, w))
    const onMove = (e) => {
      const que = decidirArrastre({ arrastrando: resizingRef.current, botones: e.buttons })
      if (que === 'nada') return
      if (que === 'soltar') { onUp(); return }   // el mouseup se perdió: cortar acá
      const x = e.touches ? e.touches[0].clientX : e.clientX
      setRightWidth(clamp(window.innerWidth - x)) // panel pegado al borde derecho
    }
    const onUp = () => {
      if (!resizingRef.current) return
      resizingRef.current = false
      setArrastrandoAsa(false)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      try { localStorage.setItem('ind_right_width', String(rightWidthRef.current)) } catch {}
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('touchmove', onMove, { passive: false })
    window.addEventListener('touchend', onUp)
    // Cinturones: el puntero se va de la página, la ventana pierde el foco
    // (alt+tab a mitad de arrastre) o el sistema cancela el toque. En los tres
    // casos el `mouseup`/`touchend` puede no llegar nunca.
    document.addEventListener('mouseleave', onUp)
    window.addEventListener('blur', onUp)
    window.addEventListener('touchcancel', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onUp)
      document.removeEventListener('mouseleave', onUp)
      window.removeEventListener('blur', onUp)
      window.removeEventListener('touchcancel', onUp)
    }
  }, [])
  const startResize = () => {
    resizingRef.current = true
    setArrastrandoAsa(true)
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
  }
  if (seenRef.current === null) seenRef.current = loadSeen()

  // `sinCache: true` salta el caché compartido del edge. Se usa justo después de
  // cambiar algo (estado, temperatura) para no leer una respuesta vieja que
  // "deshaga" en pantalla lo que el vendedor acaba de hacer.
  const load = useCallback(async ({ sinCache = false } = {}) => {
    // Tres fuentes que se combinan (buildConvs deduplica por id de mensaje):
    //  · lista  → ÚLTIMO mensaje de cada conversación, sobre TODO el historial
    //             (hace que aparezcan también los chats viejos).
    //  · rows   → ventana reciente de la cuenta: mantiene el hilo abierto al día
    //             y da el conteo real de no leídos.
    //  · hilos  → historiales completos ya descargados al abrir cada chat.
    // UN request por ciclo (antes 3: lista+mensajes+contactos → /api/inbox-sync).
    // null (error) → se conservan los datos previos, no parpadea a blanco.
    const sync   = await fetchInboxSync({ sinCache })
    // Versión nueva: sin chat abierto, sin borrador y sin envíos en vuelo → se
    // recarga SOLA. Si estás trabajando, queda un chip chico en la esquina.
    if (hayVersionNueva()) {
      const libre = !activeRef.current && !String(taRef.current?.value || '').trim() &&
        Object.keys(pendingRef.current).length === 0 && Object.keys(colaRef.current).length === 0
      if (libre) { window.location.reload(); return }
      setVersionNueva(true)
    }
    const lista  = sync?.lista ?? null
    const rows   = sync?.rows ?? null
    const ctList = sync?.contactos ?? null
    // Pendientes de TODOS los canales (incluido el que no se está mirando).
    if (sync?.pendientes) setPendientes(sync.pendientes)
    // 🔖 `null` = la lectura falló → se conserva el mapa anterior (no se borran etiquetas).
    if (sync?.etiquetasCompacto && typeof sync.etiquetasCompacto === 'object') {
      const mapa = expandirEtiquetas(sync.etiquetasCompacto)
      const ahoraMs = Date.now()
      for (const [tel, o] of Object.entries(etiquetasLocalRef.current)) {
        if (o.hasta > ahoraMs) { if (o.ids.length) mapa[tel] = o.ids; else delete mapa[tel] }
        else delete etiquetasLocalRef.current[tel]
      }
      setEtiquetasChat(mapa)
      // Una etiqueta que no está en el catálogo la creó otra pestaña: se recarga.
      const conocidas = new Set(etiquetasRef.current.map(e => e.id))
      if (Object.values(mapa).some(ids => ids.some(id => !conocidas.has(id)))) {
        fetchEtiquetas().then(l => { if (l) { etiquetasRef.current = l; setEtiquetas(l) } })
      }
    }

    // null → hubo ERROR (no "vacío"): conservar lo previo, no parpadear a blanco
    if (Array.isArray(lista) || Array.isArray(rows)) {
      const hilos = Object.values(hilosRef.current).flat()
      // ORDEN IMPORTANTE: buildConvs deduplica por id y se queda con el PRIMERO que
      // ve. `lista` es la fuente más pobre (sale de una vista con menos columnas), así
      // que va al FINAL: si un mensaje viene por dos lados, gana la versión completa.
      // Con `lista` primero, el último mensaje de cada chat perdía la cita y la pauta.
      const todo  = [...(rows || []), ...hilos, ...(lista || [])]
      let next = buildConvs(todo, seenRef.current)
      // Re-inyectar mensajes optimistas que aún no están en la hoja
      const now = Date.now()
      const pend = pendingRef.current
      Object.keys(pend).forEach(tel => {
        const conv = next.find(c => c.telefono === tel)
        pend[tel] = (pend[tel] || []).filter(pm => {
          // Los fallidos NO expiran: son la única prueba en pantalla de que ese
          // mensaje no salió. Los demás sí, a los 90s.
          if (!pm._fallido && now - pm._pendingAt > 90000) return false
          // dropear cuando ya aparece un SALIENTE real con el mismo texto
          const yaEsta = conv?.msgs.some(m => m.direccion === 'SALIENTE' && !String(m.id).startsWith('tmp_') && String(m.mensaje).trim() === String(pm.mensaje).trim())
          return !yaEsta
        })
        if (pend[tel].length && conv) {
          next = next.map(c => c.telefono === tel
            ? { ...c, msgs: [...c.msgs, ...pend[tel]], last: pend[tel][pend[tel].length - 1] }
            : c)
        }
        if (!pend[tel].length) delete pend[tel]
      })
      setConvs(next)
    }

    if (Array.isArray(ctList)) {
      const ctMap = {}
      ctList.forEach(c => { ctMap[c.telefono] = c })
      const now = Date.now()
      Object.entries(localStatusRef.current).forEach(([tel, override]) => {
        if (override.expiresAt > now && ctMap[tel]) ctMap[tel] = { ...ctMap[tel], estado: override.estado }
      })
      // Igual para etapa/📌/🤫/tipo: que el poll no pise un cambio recién hecho.
      setContacts(aplicarOverrides(ctMap, localCamposRef.current, now))
    }

    // Solo si el servidor contestó: con `null` (error) marcar la hora de AHORA decía
    // "al día" cuando no lo estaba (y el 🎉 0 pendientes festejaría un fallo).
    if (sync) setLastSync(new Date())
    setLoading(false)
  }, [])

  // Refresco SUAVE: vuelve a pedir el sync sin recargar la pagina, asi el chat
  // abierto no se pierde ni se vuelve a descargar el bundle.
  //
  // El unico boton de refrescar (el simbolo del pie del sidebar) hace
  // `window.location.reload()` y vive al fondo del SIDEBAR, que en movil es un
  // cajon oculto: estando dentro de un chat no se ve, y la unica salida era
  // cerrar y reabrir la app. De ahi el boton `mob-refresh` de la cabecera.
  const manualRefresh = async () => {
    if (refrescando) return          // dos toques seguidos no disparan dos cargas
    setRefrescando(true)
    setRefreshKey(k => k + 1)
    try { await load() } finally { setRefrescando(false) }
  }

  useEffect(() => {
    // Polling de DOS velocidades para no castigar al vendedor:
    //  · chat abierto (active) → 10s: la conversación que está atendiendo se
    //    siente casi en vivo (mensajes entrantes aparecen rápido).
    //  · sin chat abierto      → 25s: solo lista/contactos, mucho más barato.
    // Y SOLO con la pestaña visible; en segundo plano se pausa (al volver refresca).
    const ms = active ? 10000 : 25000

    // Despertar: cualquier gesto deliberado reanuda y refresca al instante.
    const despertar = () => {
      actividadRef.current = Date.now()
      if (!pausadoRef.current) return
      pausadoRef.current = false
      basePendRef.current = null
      setPausado(false)
      setNovedadEnPausa(false)
      load()
    }

    // El intervalo NO cambia: sigue latiendo (es local y gratis). Lo que decide
    // este tick es QUÉ se pide — el ciclo completo o solo el contador.
    const tick = async () => {
      if (!debePausar(actividadRef.current, Date.now())) {
        if (pausadoRef.current) { pausadoRef.current = false; setPausado(false); setNovedadEnPausa(false); basePendRef.current = null }
        return load()
      }

      if (!pausadoRef.current) { pausadoRef.current = true; setPausado(true) }

      // EN PAUSA: unos bytes en vez de 4,36 MB. Este latido es lo que impide
      // que la pausa deje al equipo sin aviso — ver lib/inactividad.js.
      let datos = null
      try {
        const res = await fetch('/api/inbox-sync?solo=pendientes', { cache: 'no-store' })
        // ⚠️ res.ok: fetch NO lanza con 4xx/5xx. Sin esto, una sesión vencida
        // devolvería el HTML del login y se leería como "no pasa nada".
        if (res.ok) datos = await res.json()
      } catch { /* red caída: se reintenta al siguiente tick */ }
      if (!datos) return

      if (basePendRef.current === null) { basePendRef.current = datos.pendientes; return }

      if (hayNovedad(basePendRef.current, datos.pendientes)) {
        // Llegó algo. Se hace UNA carga completa para que la pantalla quede al
        // día, y se sigue en pausa: no hubo gesto humano, así que el próximo
        // tick vuelve al latido barato.
        basePendRef.current = datos.pendientes
        setNovedadEnPausa(true)
        load()
      }
    }

    const start = () => { if (!pollRef.current) pollRef.current = setInterval(tick, ms) }
    const stop  = () => { clearInterval(pollRef.current); pollRef.current = null }
    const onVisibility = () => { if (document.hidden) stop(); else { despertar(); start() } }
    load()
    // Si la app se abrió ya oculta, no se arranca el poll hasta que se vea.
    if (!document.hidden) start()
    document.addEventListener('visibilitychange', onVisibility)
    for (const ev of EVENTOS_ACTIVIDAD) window.addEventListener(ev, despertar, { passive: true })
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
      for (const ev of EVENTOS_ACTIVIDAD) window.removeEventListener(ev, despertar)
    }
  }, [load, active])

  useEffect(() => {
    const activeConv = convs.find(c => c.telefono === active)
    if (!activeConv) return
    // Chat abierto = visto: mueve el marcador para que lo entrante no quede "no leído".
    if (document.visibilityState === 'visible') { seenRef.current[active] = Date.now(); saveSeen(seenRef.current) }
    const newLen = activeConv.msgs.length
    const hadNewMsg = newLen > prevMsgLen.current
    prevMsgLen.current = newLen
    // `anclaScrollRef` puesta = el hilo creció porque se agregó historial ARRIBA.
    // Eso no es un mensaje nuevo y no debe mandar al vendedor al final.
    if (!anclaScrollRef.current && (autoScroll.current || hadNewMsg)) endRef.current?.scrollIntoView({ behavior: hadNewMsg ? 'smooth' : 'instant' })
  }, [active, convs])

  const handleMsgsScroll = () => {
    const el = msgsRef.current
    if (!el) return
    autoScroll.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
    // Cerca del tope: traer el tramo anterior. 120px de margen para que llegue
    // antes de que el vendedor choque con el borde.
    if (el.scrollTop < 120 && !primerMesPlegadoRef.current) cargarMasHistorial()
  }

  const vistosRef         = useRef(null)
  const totalEntrantesRef = useRef(0)

  useEffect(() => {
    const total = convs.reduce((s, c) => s + (c.msgs?.filter(m => m.direccion === 'ENTRANTE').length || 0), 0)
    totalEntrantesRef.current = total
    if (vistosRef.current === null) vistosRef.current = total
    if (document.visibilityState === 'visible') { vistosRef.current = total; actualizarNoLeidos(0) }
    else actualizarNoLeidos(Math.max(0, total - vistosRef.current))
  }, [convs])

  useEffect(() => {
    const alVolver = () => { vistosRef.current = totalEntrantesRef.current; actualizarNoLeidos(0) }
    const onVis = () => { if (document.visibilityState === 'visible') alVolver() }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', alVolver)
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('focus', alVolver) }
  }, [])

  // El service worker avisa cuando llegó un push: refrescamos al instante en vez de
  // dejar el polling corriendo en segundo plano (que costaría llamadas de más). Sin
  // esto el contador de la pestaña nunca alcanzaba a subir, porque con la pestaña
  // oculta el polling está detenido y `convs` no cambia.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    const onMsg = (ev) => { if (ev.data?.tipo === 'push-recibido') load() }
    navigator.serviceWorker.addEventListener('message', onMsg)
    return () => navigator.serviceWorker.removeEventListener('message', onMsg)
  }, [load])

  // ── Abrir un chat puntual desde un aviso push ────────────────────────────────
  // Lo pide el service worker al tocar la notificación, o viene en ?tel= cuando el
  // aviso tuvo que abrir una ventana nueva.
  const pedidoRef = useRef(null)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const tel = new URLSearchParams(window.location.search).get('tel')
    if (tel) {
      pedidoRef.current = tel
      // Se consume UNA vez: si se queda en la URL, cada recarga vuelve a saltar.
      const u = new URL(window.location.href)
      u.searchParams.delete('tel')
      window.history.replaceState(window.history.state, '', u.toString())
    }
    if (!('serviceWorker' in navigator)) return
    const onMsg = (ev) => {
      if (ev.data?.tipo === 'abrir-chat' && ev.data.tel) pedidoRef.current = ev.data.tel
    }
    navigator.serviceWorker.addEventListener('message', onMsg)
    return () => navigator.serviceWorker.removeEventListener('message', onMsg)
  }, [])

  useEffect(() => {
    const pedido = pedidoRef.current
    if (!pedido || !convs.length) return
    // El formato del webhook y el canónico de la base pueden diferir → últimos 9.
    const t9 = String(pedido).replace(/\D/g, '').slice(-9)
    const conv = convs.find(c => String(c.telefono).replace(/\D/g, '').slice(-9) === t9)
    if (!conv) return          // aún no llegó en este ciclo: reintenta al siguiente
    pedidoRef.current = null
    openConv(conv.telefono)
  }, [convs])

  // Cambiar de bandeja CIERRA el chat abierto: si no, al terminar de escribirle a un
  // cliente y pasar a "Pendientes" quedaba en pantalla la conversación anterior, que
  // ya no pertenece a esa bandeja. Se deja el panel del medio en blanco para elegir.
  const cambiarFiltro = (dim, valor) => {
    // Cierra el chat abierto → el PEDIDO MANUAL se perdería igual que al saltar
    // a otro cliente. Sin el formulario abierto esto no pregunta nada.
    if (!puedoDejarLaConversacion(null)) return
    setFiltro(f => alternar(f, dim, valor))
    setActive(null)
    activeRef.current = null
    setCitando(null)
  }

  /**
   * Cambiar de número. Se limpia TODO lo que pertenece a la bandeja anterior:
   * si quedara el chat abierto o los hilos en memoria, se vería una conversación
   * del otro número y la respuesta saldría por el canal equivocado.
   */
  // Devuelve true si el canal terminó activo (ya lo estaba, o se cambió de
  // verdad); false si el guard del PEDIDO MANUAL canceló el salto. Quien llama
  // desde el buscador lo necesita: si esto da false, no hay que esperar un
  // chat que nunca va a llegar en el canal nuevo (porque el canal no cambió).
  const cambiarCanal = (id) => {
    // Cambiar de número cierra el chat abierto y desmonta el panel derecho: el
    // formulario se pierde. Volver a tocar el número que YA estás atendiendo no
    // pierde nada, así que el guard solo corre cuando el canal cambia de verdad.
    if (id !== canal && !puedoDejarLaConversacion(null)) return false
    // ☠️ Los envíos en fila leen el número de salida AL SALIR, no al encolar:
    // cambiar de número a mitad de una respuesta rápida con fotos mandaba las que
    // faltaban por el OTRO número. Mientras haya envíos en vuelo, no se cambia.
    if (id !== canal && Object.keys(colaRef.current).length > 0) {
      setToast({ ok: false, error: 'Espera a que termine de enviarse antes de cambiar de número' })
      setTimeout(() => setToast(null), 3500)
      return false
    }
    setVista('CHAT')
    if (id === canal) return true
    setCanalActivo(id)        // manda a api-client: lecturas y envíos van por acá
    setCanal(id)
    setActive(null); activeRef.current = null
    setCitando(null)
    setConvs([]); setContacts({})
    hilosRef.current = {}     // hilos cargados del canal anterior
    pendingRef.current = {}   // burbujas optimistas del canal anterior
    setTimeout(load, 0)       // recarga ya, sin esperar al siguiente poll
    return true
  }

  // ── Traer más historial al subir, como WhatsApp Web ──────────────────────
  // El hilo abre con los últimos 800. Al llegar arriba se piden los 800
  // anteriores, y así hasta el primer mensaje del cliente. Antes no había forma
  // de pedir más: lo anterior quedaba en la base sin que nadie lo mirara.
  const cargandoMasRef = useRef(false)
  const sinMasRef      = useRef({})   // teléfono → ya no queda historial
  const anclaScrollRef = useRef(null) // para no saltar al agregar arriba
  // 🖼️ Una foto o un video que TERMINA de cargar estira el hilo sin que nadie deslice,
  // y el último mensaje quedaba fuera de la pantalla (revisión web-design-guidelines,
  // 21-nov-2026; opción elegida por Rodrigo: no tocar las fotos, arreglar el salto).
  // Si estabas ABAJO (autoScroll, que mide handleMsgsScroll), se vuelve a bajar. Si
  // subiste a leer, no se mueve. "load" no burbujea: se escucha en captura.
  useEffect(() => {
    const el = msgsRef.current
    if (!el) return
    const alCargar = (e) => {
      const t = e.target
      if (!t || !/^(IMG|VIDEO)$/.test(t.tagName)) return
      if (autoScroll.current && !anclaScrollRef.current) endRef.current?.scrollIntoView({ behavior: 'instant' })
    }
    el.addEventListener('load', alCargar, true)
    el.addEventListener('loadedmetadata', alCargar, true)
    return () => { el.removeEventListener('load', alCargar, true); el.removeEventListener('loadedmetadata', alCargar, true) }
  }, [active])

  // 🗓️ Meses del hilo que el vendedor abrió a mano: clave `tel|canal|AAAA-MM`.
  // Abrir uno agrega mensajes ARRIBA de lo que estás leyendo: se ancla el scroll
  // igual que al traer historial, para que la pantalla no salte.
  const [mesesAbiertos, setMesesAbiertos] = useState({})
  // Mientras el mes más viejo esté plegado no se baja más historial al subir: lo
  // que llegara iría a parar a un mes plegado y se descargaría el chat entero.
  const primerMesPlegadoRef = useRef(false)
  const alternarMes = (clave) => {
    const el = msgsRef.current
    anclaScrollRef.current = el ? { alto: el.scrollHeight, top: el.scrollTop } : null
    setMesesAbiertos(prev => ({ ...prev, [clave]: !prev[clave] }))
  }

  const cargarMasHistorial = useCallback(async () => {
    const tel = activeRef.current
    if (!tel || cargandoMasRef.current || sinMasRef.current[tel]) return
    const actuales = hilosRef.current[tel] || []
    if (!actuales.length) return
    const masViejo = actuales[0]?.timestamp
    if (!masViejo) return
    // Misma guardia que en `cargarHilo`: subir por el historial también escribe
    // el caché después de un `await`, y el canal puede haberse movido.
    const canalPedido = getCanalActivo()

    cargandoMasRef.current = true
    setCargandoMas(true)
    // ⚠️ El ancla se toma ANTES de pedir: después del render la altura ya cambió
    // y la pantalla habría saltado.
    const el = msgsRef.current
    anclaScrollRef.current = el ? { alto: el.scrollHeight, top: el.scrollTop } : null

    try {
      const previos = await fetchHilo(tel, 800, masViejo)
      // ☠️ null = la petición FALLÓ (no es "no hay más"). Distinguirlo importa:
      // si se confunden, un 500 pasajero apaga la carga infinita de ese chat
      // PARA SIEMPRE, hasta que alguien recargue la página. Y nadie recarga
      // porque nada se ve roto: simplemente el historial se acaba antes.
      if (previos === null) return
      if (getCanalActivo() !== canalPedido) return
      const fusion = fusionarHilo(previos, actuales)
      // Si no creció, no queda historial: se deja de preguntar. Sin esto, cada
      // scroll hasta arriba dispararía una llamada que nunca trae nada.
      if (fusion.length <= actuales.length) {
        sinMasRef.current[tel] = true
      } else {
        hilosRef.current[tel] = fusion
        setConvs(prev => prev.map(c => {
          if (c.telefono !== tel) return c
          const armado = buildConvs(fusion)[0]
          return armado ? { ...c, msgs: armado.msgs, last: armado.last } : c
        }))
      }
    } catch { /* se reintenta al siguiente scroll */ }
    finally {
      cargandoMasRef.current = false
      setCargandoMas(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ☠️ Restaurar la posición DESPUÉS de pintar los mensajes viejos. Sin esto, el
  // efecto de "scroll inteligente" ve que el hilo creció, lo toma por un mensaje
  // nuevo y manda al vendedor al final del chat — justo cuando estaba leyendo
  // hacia arriba.
  useEffect(() => {
    const ancla = anclaScrollRef.current
    if (!ancla) return
    anclaScrollRef.current = null
    const el = msgsRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight - ancla.alto + ancla.top
  }, [convs, mesesAbiertos])

  // ── Recordar en qué número quedaste ──────────────────────────────────────
  // Antes la pestaña arrancaba siempre en el número principal: estaba fija en el
  // código y no se guardaba. Ahora se recuerda.
  //
  // ⚠️ Se guarda SOLO el número, no la vista. Volver siempre a CHAT es lo
  // correcto: nadie quiere abrir el inbox y aterrizar en Automatizaciones.
  const CANAL_KEY = 'ind_canal'
  // ☠️ LO GUARDADO SE LEE EN EL PRIMER RENDER, no dentro de un efecto.
  //
  // La primera versión leía dentro del efecto de restaurar, y NO FUNCIONABA: los
  // dos efectos corren al montar, el de guardar está declarado antes, y escribía
  // el valor por defecto ANTES de que el de restaurar alcanzara a leer. Se
  // pisaba a sí mismo, así que siempre volvía al número principal.
  //
  // Leerlo acá lo pone a salvo de ese orden y de cualquier reordenamiento futuro.
  const guardadoRef = useRef(undefined)
  if (guardadoRef.current === undefined) {
    let g = ''
    try { g = localStorage.getItem(CANAL_KEY) || '' } catch { /* SSR o modo privado */ }
    guardadoRef.current = g
  }

  // Y el efecto de guardar SALTA su primera corrida: si no, escribiría el valor
  // por defecto encima de lo guardado cuando no hay nada que restaurar.
  // ☠️ Se recuerda SOLO lo que el vendedor eligió con un CLIC. Antes se guardaba
  // cualquier cambio, también los saltos automáticos (aviso push, CONTACTOS): un
  // aviso del otro número dejaba la app arrancando ahí en cada recarga.
  const recordarCanal = (id) => {
    if (!CANALES.map(c => c.id).includes(id)) return
    try { localStorage.setItem(CANAL_KEY, id) } catch { /* modo privado */ }
  }

  // ☠️ La restauración pasa por `cambiarCanal`, NUNCA por `setCanal` a mano.
  // Esa función es la que además mueve el canal del módulo de envíos
  // (`setCanalActivo`) y limpia los hilos del canal anterior. Pintar la pestaña
  // sin eso dejaría la pantalla mostrando un número y los mensajes saliendo por
  // otro — el bug del número equivocado, que ya llegó a producción cinco veces.
  //
  // Y lo guardado se valida contra los canales que existen: un id viejo o basura
  // en el navegador se descarta y se arranca como siempre (ver lib/pestana.js).
  useEffect(() => {
    const valido = pestanaGuardada(guardadoRef.current, CANALES.map(c => c.id))
    if (valido && valido !== canal) cambiarCanal(valido)
    // Solo al montar: después manda el vendedor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openConv = (telefono) => {
    // Único paso obligado para cambiar de chat: lo usan la lista, CONTACTOS y el
    // salto desde un aviso push. Con esto acá, los tres quedan cubiertos.
    if (!puedoDejarLaConversacion(telefono)) return
    setActive(telefono); activeRef.current = telefono
    setShowSidebar(false)
    setCitando(null)   // la cita pertenece al chat que estabas mirando
    // En móvil, empujamos una entrada de historial: así el botón "atrás" del celular
    // vuelve a la lista de chats en vez de salir de la app (una sola entrada mientras
    // navegamos chats; backGuardRef evita duplicar al saltar de chat en chat).
    if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches && !backGuardRef.current) {
      window.history.pushState({ inbox: 'chat' }, '')
      backGuardRef.current = true
    }
    autoScroll.current = true; prevMsgLen.current = 0
    seenRef.current[telefono] = Date.now(); saveSeen(seenRef.current)
    setConvs(prev => prev.map(c => c.telefono === telefono ? { ...c, unread: 0 } : c))
    cargarHilo(telefono)
  }

  // Historial completo del chat, bajo demanda. La lista lateral solo trae el
  // último mensaje de cada conversación, así que sin esto un chat viejo se vería
  // con una sola burbuja (el síntoma de "se borraron los mensajes").
  const cargarHilo = useCallback(async (telefono) => {
    if (!telefono) return
    // ☠️ El canal puede cambiar DURANTE el `await`, y el caché de hilos se
    // escribe después. `cambiarCanal` limpia `hilosRef` al saltar de número,
    // pero esa limpieza corre ANTES de que llegue esta respuesta: el hilo del
    // número viejo repuebla el caché ya estando en la otra pestaña, y el poll
    // siguiente lo mezcla en la bandeja (`hilos` es la única de las tres
    // fuentes que no pasa por el filtro `phone_id` del backend). Resultado: una
    // conversación del OTRO número aparece en la pestaña, con fila y todo,
    // porque el pintado no filtra por canal — confía en el backend.
    //
    // Pasó en MANDI el 9-sep. Acá la puerta es más angosta (`cambiarCanal` es
    // una sola rama y siempre limpia), pero la carrera es la misma.
    const canalPedido = getCanalActivo()
    const msgs = await fetchHilo(telefono)
    if (!Array.isArray(msgs) || !msgs.length) return
    if (getCanalActivo() !== canalPedido) return
    hilosRef.current[telefono] = msgs
    // Solo conservamos los últimos 5 hilos abiertos: se re-inyectan en cada poll
    // (cada 8s) y guardar decenas de historiales completos costaría memoria y CPU.
    const abiertos = Object.keys(hilosRef.current)
    if (abiertos.length > 5) {
      abiertos.slice(0, abiertos.length - 5)
        .filter(t => t !== activeRef.current)
        .forEach(t => { delete hilosRef.current[t] })
    }
    setConvs(prev => prev.map(c => {
      if (c.telefono !== telefono) return c
      const merged = buildConvs([...c.msgs, ...msgs], seenRef.current)[0]
      return merged ? { ...c, msgs: merged.msgs, last: merged.last } : c
    }))
  }, [])

  // 📦 Un pedido del catálogo que llega con el chat ABIERTO entra por el poll, que
  // no trae el crudo de Meta: sin esto se quedaba "1 × $35.00 (8063557763165)"
  // hasta refrescar. Se vuelve a leer el hilo, que es quien le pone nombre y foto.
  // Cada pedido se pide UNA vez (pedidosPedidosRef) aunque no se pueda resolver.
  const pedidosPedidosRef = useRef(new Set())
  useEffect(() => {
    if (!active) return
    const conv = convs.find(c => c.telefono === active)
    const ids = pedidosPorResolver(conv?.msgs, pedidosPedidosRef.current)
    if (!ids.length) return
    ids.forEach(id => pedidosPedidosRef.current.add(id))
    cargarHilo(active)
  }, [active, convs, cargarHilo])

  // Teléfono que quedó esperando a que su canal termine de cargar, para
  // abrirlo apenas aparezca en `convs`. Lo usa SOLO el salto desde un
  // resultado del buscador (ver `irAResultadoBusqueda`).
  const saltoPendienteRef = useRef(null)
  useEffect(() => {
    const tel = saltoPendienteRef.current
    if (!tel) return
    if (!convs.some(c => c.telefono === tel)) return  // aún no llegó el conv de ese canal
    saltoPendienteRef.current = null
    openConv(tel)
  }, [convs])

  /**
   * Abrir un resultado del buscador (contacto o mensaje), sea del canal
   * activo o de OTRO número. Es el único camino que puede mezclar "cambiar de
   * pestaña" con "abrir un chat": primero mueve la pestaña con `cambiarCanal`
   * —que ya deja todo limpio y en orden— y SOLO cuando ese canal nuevo
   * terminó de cargar (arriba) se abre el chat. Nunca al revés: abrir el chat
   * antes de mover la pestaña dejaría el envío armado por el número
   * equivocado.
   *
   * Si el contacto ya es del canal activo, no hay nada que mover: abre
   * directo, igual que un clic común en la lista.
   */
  const irAResultadoBusqueda = (telefono) => {
    // ⚠️ Si esta conversación YA está en la lista de la pestaña donde estás, es
    // de este número: ábrela acá y no saltes a ningún lado.
    //
    // Sin esta línea, el 10-ago pulsar un chat en la pestaña del 9804 te
    // teletransportaba a la del 3326. El motivo: la ficha del contacto guarda el
    // número de su ÚLTIMO mensaje, que para quien escribió a los dos puede ser
    // el otro. Se saltaba aunque la conversación estuviera ahí mismo, delante.
    //
    // El salto es SOLO para los resultados que el buscador trae de otro canal:
    // esos no están en `convs` porque `convs` es de la pestaña activa.
    if (convs.some((c) => c.telefono === telefono)) { openConv(telefono); return }

    const canalDelContacto = canalDePhoneId(contacts[telefono]?.phoneId)
    if (canalDelContacto && canalDelContacto !== canal) {
      if (!cambiarCanal(canalDelContacto)) return  // el guard del pedido canceló el salto
      saltoPendienteRef.current = telefono
      return
    }
    openConv(telefono)
  }

  // 👤 «Abrir chat» en un CONTACTO que compartió el cliente (ContactosCard).
  // Reusa los caminos de siempre, no inventa otro:
  //   1/2. ya existe chat o ficha → irAResultadoBusqueda, que abre acá si está
  //        en esta pestaña o salta con cuidado a la del otro número;
  //   3.   número nuevo → no hay chat que abrir, y a un número que nunca escribió
  //        solo se le puede mandar PLANTILLA: se abre el mismo modal de plantillas
  //        (sale por la pestaña activa, que es por donde nos lo compartieron).
  const abrirContactoCompartido = (telefono, nombre = '') => {
    const t9 = String(telefono).replace(/\D/g, '').slice(-9)
    if (t9.length < 7) return
    const mismo = (t) => String(t).replace(/\D/g, '').slice(-9) === t9
    const existente = convs.find(c => mismo(c.telefono))?.telefono || Object.keys(contacts).find(mismo)
    if (existente) { irAResultadoBusqueda(existente); return }
    setPlantillaContacto({ telefono: String(telefono).replace(/\D/g, ''), nombre })
  }

  // Desde la pestaña CONTACTOS: vuelve al chat y abre la conversación (match por
  // últimos 9 dígitos, por si el formato del directorio difiere).
  const abrirChatDesdeContactos = (telefono) => {
    const t9 = String(telefono).replace(/\D/g, '').slice(-9)
    const conv = convs.find(c => String(c.telefono).replace(/\D/g, '').slice(-9) === t9)
    setVista('CHAT')
    openConv(conv ? conv.telefono : telefono)
  }

  // ── ⏰ Ventana de 24 h por cerrarse en chats con algo en juego (💬 💳 📌) ──
  // Una notificación del navegador por chat y por ventana. El permiso lo pide el
  // botón 🔔 (PushToggle) dentro de su click: Chrome silencia pedidos sin gesto.
  useEffect(() => {
    const now = Date.now()
    Object.entries(contacts).forEach(([tel, c]) => {
      if (!alertaVentanaCierra(c, now)) return
      const ent = new Date(c.ultimoEntranteAt).getTime()
      const key = `${tel}:${ent}` // 1 alerta por ventana (mismo entrante = misma ventana)
      // 🎯 Si la ventana de PAUTA sigue abierta cuando se cierre la de 24 h, avisar
      // "se cierra" es falso: se le puede seguir escribiendo.
      if (pautaAbierta(convs.find(x => x.telefono === tel)?.pautaVenceEn, ent + VENTANA_MS)) return
      if (alertadosRef.current.has(key)) return
      alertadosRef.current.add(key)
      const nombre = c.alias || (convs.find(x => x.telefono === tel)?.nombre) || tel
      const horas  = Math.max(0, Math.ceil((VENTANA_MS - (now - ent)) / 3600000))
      notificar('⏰ Se cierra la ventana de 24 h', `${nombre}: te quedan ~${horas} h para escribirle gratis.`, `ventana-${key}`)
    })
  }, [contacts, convs])

  const activeConv     = convs.find(c => c.telefono === active) || null
  const totalUnread    = convs.reduce((s, c) => s + c.unread, 0)

  // ── ↩️ Tocar una cita lleva al mensaje original (lib/ir-a-cita.js) ─────────
  // Primero se asegura que el original esté DESCARGADO (si es viejo, se traen
  // páginas de historial como al subir con el scroll) y después el efecto de abajo
  // abre su mes si estaba plegado, baja hasta él y lo hace brillar un momento.
  // ⚠️ Acá el caché del hilo va por TELÉFONO solo (en MANDI es `tel|canal`).
  const [saltoA, setSaltoA] = useState(null)   // contextoId del original
  const buscandoCitaRef = useRef(false)
  const avisarCita = (msg) => { setToast({ ok: false, msg }); setTimeout(() => setToast(null), 4000) }
  const irACita = async (contextoId) => {
    if (estaCargado(activeConv?.msgs, contextoId)) { setSaltoA(contextoId); return }
    const tel = activeRef.current
    if (!tel || buscandoCitaRef.current) return
    const canal = getCanalActivo()
    buscandoCitaRef.current = true
    try {
      // Tope: 15 páginas de 800. Una cita más vieja que eso no justifica bajar
      // el chat entero de golpe.
      for (let i = 0; i < 15; i++) {
        if (activeRef.current !== tel || getCanalActivo() !== canal) return   // cambió de chat a mitad
        if (estaCargado(hilosRef.current[tel], contextoId)) { setSaltoA(contextoId); return }
        if (sinMasRef.current[tel]) break
        if (cargandoMasRef.current) { await new Promise(r => setTimeout(r, 300)); continue }
        const antes = (hilosRef.current[tel] || []).length
        await cargarMasHistorial()
        // No creció y tampoco se acabó el historial = la petición falló: no insistir.
        if ((hilosRef.current[tel] || []).length <= antes && !sinMasRef.current[tel]) break
      }
      avisarCita('No encontré el mensaje original en el historial de este chat')
    } finally { buscandoCitaRef.current = false }
  }

  useEffect(() => {
    if (!saltoA) return
    if (!activeConv) { setSaltoA(null); return }
    // Los tramos se arman IGUAL que al pintar el hilo, para que el mes coincida.
    const ids = new Set(activeConv.msgs.map(m => String(m.id)))
    const visibles = activeConv.msgs.filter(m => seMuestraComoBurbuja(m, ids))
    const tramo = tramoDelCitado(tramosPorMes(visibles, m => _parseDate(m.timestamp)), saltoA)
    if (!tramo) { setSaltoA(null); avisarCita('Ese mensaje no se puede mostrar en el hilo'); return }
    const claveMesChat = `${activeConv.telefono}|${getCanalActivo() || ''}|${tramo.clave}`
    if (!tramo.siempreAbierto && !mesesAbiertos[claveMesChat]) {
      // Al pintarse el mes este efecto vuelve a correr y ahí sí encuentra la burbuja.
      setMesesAbiertos(prev => ({ ...prev, [claveMesChat]: true }))
      return
    }
    const el = msgsRef.current?.querySelector(`[data-salto="${CSS.escape(claveSalto(saltoA))}"]`)
    setSaltoA(null)
    if (!el) return
    autoScroll.current = false   // que un poll no lo devuelva al final mientras lee
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.querySelector('[data-burbuja]')?.animate(
      [{ boxShadow: '0 0 0 3px rgba(244,241,236,.85)' }, { boxShadow: '0 0 0 0 rgba(244,241,236,0)' }],
      { duration: 2000, delay: 300, easing: 'ease-out' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saltoA, activeConv, mesesAbiertos])
  // ── El estado de bandeja, POR NÚMERO ────────────────────────────────────
  // Viene PEGADO a la fila de la lista (`estadoBandeja`, vista inbox.lista_bandeja),
  // no en una lectura aparte: si se leyera por separado, el mapa arrancaría vacío
  // y —como "sin fila" significa PENDIENTE— al abrir el inbox TODO se vería
  // pendiente hasta que llegara la respuesta. MANDI ya pagó ese error.
  //
  // Es un mapa y no un `convs.find()` dentro de getStatus a propósito: getStatus
  // se llama una vez por fila al filtrar cada bandeja, y con ~3.900 conversaciones
  // el find anidado sería cuadrático.
  //
  // ⚠️ Cae al estado VIEJO (el de la persona) cuando la fila todavía no trae
  // `estadoBandeja` — por ejemplo mientras carga, o en un chat que solo existe en
  // los hilos. Vacío ≠ pendiente.
  const estadoDeBandeja = useMemo(() => {
    const m = {}
    for (const c of convs) if (c.estadoBandeja) m[c.telefono] = c.estadoBandeja
    return m
  }, [convs])
  // El orden (override → bandeja del canal → persona) vive en `estadoVisible`,
  // como función pura y con pruebas: sin el override, marcar ATENDIDO se revertía
  // solo al siguiente poll, porque el estado de bandeja pasa por un caché de edge
  // de hasta 25 s.
  const getStatus     = (tel) => estadoVisible({
    override:      localStatusRef.current[tel],
    estadoBandeja: estadoDeBandeja[tel],
    estadoPersona: contacts[tel]?.estado,
  })
  // ── Gestión del chat (diseño 2026-09-22) ──────────────────────────────
  // Todo lo que las reglas puras necesitan de un chat. La temperatura NO viene de la
  // base: se calcula con `ahora`, que avanza cada minuto para que los chips se muevan.
  const [ahora, setAhora] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setAhora(Date.now()), 60000)
    return () => clearInterval(id)
  }, [])
  // Etiqueta CRM (🏭 📦 🚚 💳): se pide al cargar y cada 5 min, fuera de la ruta caliente.
  const [pedidosChat, setPedidosChat] = useState({})
  // 🤖 Config de AUTOS + interruptor general, para el aviso "por qué no responde la
  // IA" (lib/ia-motivo.js). Al cargar, al cambiar de pestaña (volver de AUTOS) y cada
  // 5 min. `iaMaestro` null = no se sabe → no se avisa.
  const [cfgAuto, setCfgAuto] = useState(null)
  const [iaMaestro, setIaMaestro] = useState(null)
  useEffect(() => {
    let vivo = true
    const traer = () => fetchPedidosChat().then(p => { if (vivo && p) setPedidosChat(p) })
    fetchEtiquetas().then(l => { if (vivo && l) { etiquetasRef.current = l; setEtiquetas(l) } })
    traer()
    const id = setInterval(traer, 5 * 60 * 1000)
    return () => { vivo = false; clearInterval(id) }
  }, [])
  useEffect(() => {
    let vivo = true
    const traer = () => getAutomatizaciones().then(r => {
      if (!vivo || !r?.ok) return
      if (r.config) setCfgAuto(r.config)
      if (typeof r.iaMaestro === 'boolean') setIaMaestro(r.iaMaestro)
    })
    traer()
    const id = setInterval(traer, 5 * 60 * 1000)
    return () => { vivo = false; clearInterval(id) }
  }, [canal])
  const datosGestion = (tel) => {
    const ct = contacts[tel] || {}
    const pedido = pedidosChat[tail9(tel)] || null
    return {
      telefono: tel, estado: getStatus(tel), ultimoEntranteAt: ct.ultimoEntranteAt,
      // 💬 💳 🛒 se dan por cumplidas si el cliente ya tiene un pedido posterior.
      etapa: etapaVigente(ct.etapa, ct.etapaAt, pedido), etapaPor: ct.etapaPor,
      deudaAt: ct.deudaAt, deudaNota: ct.deudaNota, deudaPor: ct.deudaPor,
      sinAutomaticos: ct.sinAutomaticos, tipoContacto: ct.tipoContacto,
      pedido: etiquetaPedido(pedido, ahora),
      etiquetas: etiquetasChat[tel] || [],
    }
  }
  // 🎯 Probabilidad de compra del chat (lib/puntaje.js). El ⭐ sale del pedido que
  // ya está en `pedidosChat`, así que un pedido recién creado se ve al instante.
  const puntajeDeTel = (tel) => puntajeChat(contacts[tel], pedidosChat[tail9(tel)] || null, ahora)

  // Búsqueda tolerante de teléfono (Ecuador): 0987… == 593987… (últimos 9 díg).
  const soloDig  = (s) => String(s || '').replace(/\D/g, '')
  const telLocal = (s) => soloDig(s).replace(/^593/, '').replace(/^0+/, '')
  const phoneMatch = (telefono, query) => {
    const p = soloDig(telefono), qy = soloDig(query)
    if (!qy) return false
    if (p.includes(qy)) return true
    const pl = telLocal(p), ql = telLocal(qy)
    return ql.length >= 7 && pl.endsWith(ql)
  }

  const q = search.trim().toLowerCase()
  const isSearching = q.length > 0
  const searchingMsgs = isSearching && searchMode === 'mensaje'
  const searchingPedido = isSearching && searchMode === 'pedido'

  // Búsqueda por ID de pedido: el pedido vive en el CRM, así que se pregunta al
  // servidor (lib/buscar-pedido.js) y se cruza con los chats por los últimos 9
  // dígitos. Mismo debounce que la de mensajes.
  useEffect(() => {
    const term = search.trim()
    if (searchMode !== 'pedido' || !queBuscarPedido(term)) { setPedidoHits(null); return }
    let vivo = true
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/buscar-pedido?q=${encodeURIComponent(term)}`, { cache: 'no-store' })
        const d = await r.json().catch(() => ({}))
        if (vivo) setPedidoHits(r.ok ? (d.pedidos || {}) : {})
      } catch { if (vivo) setPedidoHits({}) }
    }, 350)
    return () => { vivo = false; clearTimeout(t) }
  }, [search, searchMode])

  // Buscador por MENSAJE: va al servidor (/api/buscar) y mira TODO el historial.
  // Antes filtraba solo lo que estaba cargado en el navegador, así que no
  // encontraba nada fuera de la ventana reciente.
  useEffect(() => {
    if (!searchingMsgs || q.length < 2) { setMsgHits([]); setBuscando(false); return }
    let cancelado = false
    setBuscando(true)
    const t = setTimeout(async () => {
      const hits = await buscarEnMensajes(q)
      if (cancelado) return
      setMsgHits(Array.isArray(hits) ? hits : [])
      setBuscando(false)
    }, 350) // debounce: no dispara una consulta por tecla
    return () => { cancelado = true; clearTimeout(t) }
  }, [q, searchingMsgs])

  const t9de = (s) => String(s || '').replace(/\D/g, '').slice(-9)
  const hitsPorTel = React.useMemo(() => {
    const m = {}
    msgHits.forEach(h => { (m[t9de(h.telefono)] ||= []).push(h) })
    return m
  }, [msgHits])

  // Fragmento del mensaje más reciente que contiene la búsqueda (modo Mensajes)
  const matchSnippet = (c) => {
    const m = (hitsPorTel[t9de(c.telefono)] || [])[0]
    if (!m) return ''
    const t = String(m.mensaje || '')
    const i = t.toLowerCase().indexOf(q)
    const start = Math.max(0, i - 28), end = i + q.length + 42
    return (start > 0 ? '…' : '') + t.slice(start, end) + (end < t.length ? '…' : '')
  }

  // `contacts` viene SIN filtrar por canal (/api/inbox-sync pide getContactos(null)):
  // trae la ficha de un cliente esté su conversación en 3326 o en 9804. `convs`, en
  // cambio, solo trae las del canal de la pestaña activa. Sin esto, buscar a alguien
  // que escribió por el otro número daba "Sin resultados" aunque tuviera cientos de
  // mensajes — ver el bug medido: 73 conversaciones de IND en este caso.
  const contactoPorTel = (tel) => {
    const t9 = t9de(tel)
    const par = Object.entries(contacts).find(([ctel]) => t9de(ctel) === t9)
    return par ? par[1] : null
  }
  // Fila mínima para pintar un contacto que matchea pero NO está en `convs` (es de
  // otro canal). No hace falta el hilo completo acá: se carga recién al abrir el
  // chat (cargarHilo), igual que cualquier otra conversación.
  const filaMinima = (tel) => {
    const c = contactoPorTel(tel) || {}
    return { telefono: c.telefono || tel, nombre: c.nombre || tel, msgs: [], last: { timestamp: c.ultimoMensajeAt || null }, unread: 0 }
  }
  // A qué número pertenece un teléfono, para la etiqueta del resultado ('3326' / '9804').
  const canalEtiquetaDe = (tel) => {
    const c = contacts[tel] || contactoPorTel(tel)
    const idCanal = canalDePhoneId(c?.phoneId)
    return CANALES.find(x => x.id === idCanal)?.etiqueta || null
  }

  // Lo que se muestra bajo el chat en modo Pedido: "IND-XXX-6558 · EN_FABRICA".
  const snippetPedido = (c) => {
    const h = pedidoHits?.[t9de(c.telefono)]
    return h ? `Pedido ${h.pedido_id}${h.estado_pedido ? ` · ${h.estado_pedido}` : ''}` : ''
  }

  const searched = !isSearching ? convs
    : searchingPedido
      ? (() => {
          // Pedido del CRM → chat por los últimos 9 dígitos. Igual que en Mensajes,
          // el chat puede estar en el OTRO número: se arma con una fila mínima, pero
          // solo si ese cliente tiene conversación (si no, no hay chat que abrir).
          const propios = convs.filter(c => pedidoHits?.[t9de(c.telefono)])
          const vistos  = new Set(propios.map(c => t9de(c.telefono)))
          const deOtros = Object.keys(pedidoHits || {})
            .filter(t9 => !vistos.has(t9) && contactoPorTel(t9))
            .map(t9 => filaMinima(contactoPorTel(t9).telefono))
          return [...propios, ...deOtros]
        })()
    : searchingMsgs
      ? (() => {
          // Teléfonos únicos que trajo /api/buscar (ya busca en TODO el historial,
          // de los dos números). Los que ya están en `convs` (canal activo) se usan
          // tal cual; el resto —de otro canal— se arma con una fila mínima.
          const propios = convs.filter(c => hitsPorTel[t9de(c.telefono)])
          const vistos  = new Set(propios.map(c => t9de(c.telefono)))
          const hitTels = [...new Set(msgHits.map(h => h.telefono))]
          const deOtros = hitTels.filter(tel => !vistos.has(t9de(tel))).map(filaMinima)
          return [...propios, ...deOtros]
        })()
      : (() => {
          const propios = convs.filter(c => {
            const alias = (contacts[c.telefono]?.alias || '').toLowerCase()
            return c.nombre.toLowerCase().includes(q) || alias.includes(q) || phoneMatch(c.telefono, search)
          })
          const vistos = new Set(propios.map(c => c.telefono))
          const deOtros = Object.entries(contacts)
            .filter(([tel]) => !vistos.has(tel))
            .filter(([tel, c]) => {
              const nombre = (c.nombre || '').toLowerCase()
              const alias  = (c.alias  || '').toLowerCase()
              return nombre.includes(q) || alias.includes(q) || phoneMatch(tel, search)
            })
            .map(([tel]) => filaMinima(tel))
          return [...propios, ...deOtros]
        })()
  // Al BUSCAR mostramos TODOS los resultados sin importar la pestaña activa: ni
  // bandeja (estado) ni NÚMERO (canal) — `searched` ya trae contactos del otro
  // canal (arriba). Fuera de la búsqueda, acá se aplica el filtro de siempre:
  // filtros COMBINABLES (bandeja × temperatura × etapa × 📌 × 🎧 × ⏰ × interno), y por canal
  // ya viene recortado `convs`.
  // El tope vuelve a 100 al cambiar de bandeja, de número o al buscar: cada
  // lista empieza de cero y nadie hereda el "ver más" de otra.
  useEffect(() => { setTope(100) }, [filtro, search, canal])

  // Memorizado (revisión I5): con ~5.500 chats, recalcular vistas + 16 conteos en
  // cada render —cada tecla del chat— costaba 15–37 ms en escritorio y más en celular.
  // Solo se recalcula cuando cambian los datos, el filtro o el minuto (`ahora`).
  /* eslint-disable react-hooks/exhaustive-deps -- datosGestion lee exactamente estas dependencias */
  const { filtered, counts, totalPendientes } = useMemo(() => {
    const vistas = searched.map(c => prepararVista(datosGestion(c.telefono), ahora))
    const vistaPorTel = Object.fromEntries(vistas.map(v => [v.telefono, v]))
    let lista = searched
    if (!isSearching) {
      lista = searched.filter(c => pasaFiltro(vistaPorTel[c.telefono], filtro))
      // En 🔴 el que más espera va arriba (dentro de las 24 h); ver lib/filtro-chats.js.
      if (filtro.bandeja === 'pendiente') {
        const base = pendNuevosArriba ? compararEsperaNuevos : compararEspera   // botón ⇅
        const cmp = ordenPend === 'puntaje'
          ? compararConPuntaje(v => valorOrden(puntajeDeTel(v?.telefono)), compararEspera)
          : base
        lista = [...lista].sort((a, b) => cmp(vistaPorTel[a.telefono], vistaPorTel[b.telefono]))
      }
    }
    return {
      filtered: lista,
      counts: conteos(vistas, filtro),
      totalPendientes: vistas.filter(v => v.estado === 'pendiente').length,
    }
  }, [searched, isSearching, contacts, estadoDeBandeja, pedidosChat, ahora, filtro, ordenPend, etiquetasChat])
  /* eslint-enable react-hooks/exhaustive-deps */

  // ⌨️ J / K: siguiente / anterior chat de la lista, sin el mouse (paso 7 de la
  // revisión de UX, 20-nov-2026). Nunca mientras escribes ni con Ctrl/Alt/Cmd.
  // Solo ABRE chats, por el mismo camino que un clic en la fila.
  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
      const t = e.target
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      const k = String(e.key || '').toLowerCase()
      if (k !== 'j' && k !== 'k') return
      const v = vecinoEnLista(filtered, active ? { telefono: active } : null, k === 'j' ? 1 : -1)
      if (!v) return
      e.preventDefault()
      irAResultadoBusqueda(v.telefono)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [filtered, active])  // eslint-disable-line react-hooks/exhaustive-deps

  const lastIncoming = activeConv ? [...activeConv.msgs].reverse().find(m => m.direccion === 'ENTRANTE') : null
  const ventana24    = lastIncoming ? (Date.now() - _parseDate(lastIncoming.timestamp).getTime()) < 24 * 60 * 60 * 1000 : false
  // 🎯 Ventana de PAUTA: si el cliente llegó de un anuncio, Meta deja escribirle
  // texto libre hasta 7 días (probado el 7-oct-2026 en MANDI). El vencimiento lo
  // da Meta, por canal; la lista ya viene filtrada a UN número. Sin dato → nada.
  const enPauta      = !ventana24 && pautaAbierta(activeConv?.pautaVenceEn)
  const windowOpen   = ventana24 || enPauta

  const changingRef = useRef({})
  const changeStatus = async (telefono, status) => {
    // Se compara contra lo que se VE (bandeja de este canal), no contra el estado
    // de la persona: si no, marcar ATENDIDO en un canal donde ya lo estaba la
    // persona salía por este `return` y no escribía nunca la fila del canal.
    const estadoActual = getStatus(telefono)
    if (estadoActual === status) return
    if (changingRef.current[telefono]) return
    changingRef.current[telefono] = true
    setTimeout(() => { delete changingRef.current[telefono] }, 3000)
    // El override tiene que durar MÁS que el caché del edge (s-maxage=5 +
    // stale-while-revalidate=20 = hasta 25 s de respuesta vieja). Con 15 s, al
    // expirar el override el poll podía traer todavía el estado anterior y el
    // botón "se revertía" solo. 35 s cubre la ventana con margen.
    localStatusRef.current[telefono] = { estado: status, expiresAt: Date.now() + 35000 }
    setContacts(prev => ({ ...prev, [telefono]: { ...(prev[telefono] || {}), estado: status } }))
    const conv = convs.find(c => c.telefono === telefono)
    await updateContact(telefono, conv?.nombre || '', status, contacts[telefono]?.alias || '', true)
    // Y se pide una lectura FRESCA saltando el caché: así el estado real llega en
    // segundos en vez de esperar a que el edge revalide.
    load({ sinCache: true }).catch(() => {})
  }

  // ── Gestión: etapa, 📌, 🤫, tipo — optimista con override de 35 s ──────
  // (el poll puede traer una lectura vieja del edge; lib/overrides.js)
  const cambiarCampos = async (telefono, campos, llamada, msgError) => {
    const antes = contacts[telefono] || {}
    localCamposRef.current = sumarOverride(localCamposRef.current, telefono, campos)
    setContacts(prev => ({ ...prev, [telefono]: { ...(prev[telefono] || {}), ...campos } }))
    const res = await llamada()
    if (res && res.ok === false) {
      // Se retiran SOLO los campos de este cambio: otros cambios del mismo chat que
      // siguen en camino conservan su override.
      const o = localCamposRef.current[telefono]
      if (o) {
        const restantes = Object.fromEntries(Object.entries(o.campos).filter(([k]) => !(k in campos)))
        if (Object.keys(restantes).length) localCamposRef.current[telefono] = { ...o, campos: restantes }
        else delete localCamposRef.current[telefono]
      }
      const revertir = Object.fromEntries(Object.keys(campos).map(k => [k, antes[k]]))
      setContacts(prev => ({ ...prev, [telefono]: { ...(prev[telefono] || {}), ...revertir } }))
      setToast({ ok: false, msg: `✗ ${msgError} — reintenta` })
      setTimeout(() => setToast(null), 4000)
    }
  }
  // Clic en la etapa activa la QUITA.
  const cambiarEtapa = (telefono, etapa) => {
    const nueva = datosGestion(telefono).etapa === etapa ? '' : etapa
    cambiarCampos(telefono,
      { etapa: nueva, etapaPor: nueva ? 'humano' : '', etapaAt: nueva ? new Date().toISOString() : null },
      () => updateEtapa(telefono, nueva), 'No se pudo cambiar la etapa')
  }
  // 📌 prendido → preguntar si ya cumpliste; apagado → pedir la nota.
  const cambiarDeuda = (telefono) => {
    const c = contacts[telefono] || {}
    if (c.deudaAt) {
      if (!window.confirm(`¿Ya cumpliste?\n\n📌 ${c.deudaNota || 'Le debemos algo'}`)) return
      cambiarCampos(telefono, { deudaAt: null, deudaNota: '', deudaPor: '' }, () => updateDeuda(telefono, ''), 'No se pudo apagar el 📌')
      return
    }
    const nota = window.prompt('¿Qué le debemos al cliente? (boceto, guía, precio, respuesta…)', '')
    if (!nota || !nota.trim()) return
    cambiarCampos(telefono, { deudaAt: new Date().toISOString(), deudaNota: nota.trim(), deudaPor: 'humano' },
      () => updateDeuda(telefono, nota.trim()), 'No se pudo prender el 📌')
  }
  const cambiarSinAutomaticos = (telefono) => {
    const on = !contacts[telefono]?.sinAutomaticos
    cambiarCampos(telefono, { sinAutomaticos: on }, () => updateSinAutomaticos(telefono, on), 'No se pudo cambiar 🤫')
  }
  // ── 🔖 Etiquetas ──
  const avisarEtiqueta = (msg) => { setToast({ ok: false, msg }); setTimeout(() => setToast(null), 4000) }
  const etiquetasDe = (telefono) => {
    const porId = new Map(etiquetas.map(e => [e.id, e]))
    return (etiquetasChat[telefono] || []).map(id => porId.get(id)).filter(e => e && e.activa)
  }
  const chipsEtiquetas = (telefono) => etiquetasDe(telefono)
    .map(e => ({ key: `et${e.id}`, texto: e.nombre, color: e.color, titulo: `Etiqueta: ${e.nombre}` }))
  const fijarEtiquetasLocal = (telefono, ids) => {
    etiquetasLocalRef.current[telefono] = { ids, hasta: Date.now() + 20000 }
    setEtiquetasChat(prev => {
      const n = { ...prev }
      if (ids.length) n[telefono] = ids; else delete n[telefono]
      return n
    })
  }
  const alternarEtiqueta = async (telefono, e, poner) => {
    const antes = etiquetasChat[telefono] || []
    fijarEtiquetasLocal(telefono, poner ? [...new Set([...antes, e.id])] : antes.filter(id => id !== e.id))
    setEtiquetaOcupada(e.id)
    const r = poner ? await ponerEtiquetaApi(telefono, e.id) : await quitarEtiquetaApi(telefono, e.id)
    setEtiquetaOcupada(null)
    if (!r.ok) { fijarEtiquetasLocal(telefono, antes); avisarEtiqueta(`✗ No se pudo ${poner ? 'poner' : 'quitar'} la etiqueta — ${r.error || 'reintenta'}`) }
  }
  const recargarEtiquetas = async () => {
    const l = await fetchEtiquetas()
    if (l) { etiquetasRef.current = l; setEtiquetas(l) }
  }
  // En AdminEtiquetas el error se muestra en la misma ventana: por eso estas sí lanzan.
  const crearEtiqueta = async ({ nombre, color }) => {
    const r = await crearEtiquetaApi(nombre, color)
    if (!r.ok) throw new Error(r.error)
    await recargarEtiquetas()
  }
  const editarEtiqueta = async (id, cambios) => {
    const r = await editarEtiquetaApi(id, cambios)
    if (!r.ok) throw new Error(r.error)
    await recargarEtiquetas()
  }
  // Si la etiqueta del filtro se desactiva, su chip desaparece y no habría cómo
  // apagar el filtro: la bandeja quedaría vacía sin explicación. Se suelta solo.
  useEffect(() => {
    if (filtro.etiqueta && etiquetas.length && !etiquetas.some(e => e.id === filtro.etiqueta && e.activa)) {
      setFiltro(f => ({ ...f, etiqueta: 0 }))
    }
  }, [filtro.etiqueta, etiquetas])
  const cambiarTipoContacto = (telefono) => {
    const tipo = contacts[telefono]?.tipoContacto === 'interno' ? 'cliente' : 'interno'
    cambiarCampos(telefono, { tipoContacto: tipo }, () => updateTipoContacto(telefono, tipo), 'No se pudo cambiar el tipo de contacto')
  }

  const handleUpdateContact = async ({ alias }) => {
    if (!activeConv) return
    const tel = activeConv.telefono
    const currentStatus = getStatus(tel)
    setContacts(prev => ({ ...prev, [tel]: { ...(prev[tel] || {}), alias } }))
    await updateContact(tel, activeConv.nombre, currentStatus, alias)
  }

  /**
   * Pone `tarea` al final de la fila de ese chat y devuelve su promesa.
   * Si la fila está vacía (el caso normal) arranca al instante: esto no agrega
   * demora, solo impide que dos envíos al MISMO cliente se pisen.
   */
  const encolar = (telefono, tarea) => {
    const anterior = colaRef.current[telefono] || Promise.resolve()
    const actual   = anterior.then(tarea)   // `anterior` nunca rechaza: se guarda ya "atrapada"
    const marca    = actual.catch(() => {}) // un envío que falla no debe trabar la fila
    colaRef.current[telefono] = marca
    setColaLen(p => ({ ...p, [telefono]: (p[telefono] || 0) + 1 }))
    marca.then(() => {
      // Limpiar cuando esta tarea era la última: si no, quedaría una promesa por contacto.
      if (colaRef.current[telefono] === marca) delete colaRef.current[telefono]
      setColaLen(p => {
        const n = (p[telefono] || 1) - 1
        const c = { ...p }
        if (n > 0) c[telefono] = n; else delete c[telefono]
        return c
      })
    })
    return actual
  }

  /**
   * Un envío que Meta rechazó NO puede seguir pintado como enviado. Se marca la
   * burbuja con ⚠ y se queda en el hilo (no expira a los 90 s como las demás
   * optimistas): el vendedor tiene que poder ver EXACTAMENTE cuál no salió, en vez
   * de que el mensaje se evapore solo y el chat quede como atendido.
   */
  const marcarFallido = (telefono, id) => {
    const marcar = (m) => (m.id === id ? { ...m, estadoEntrega: 'failed', _fallido: true } : m)
    setConvs(prev => prev.map(c => c.telefono === telefono
      ? { ...c, msgs: c.msgs.map(marcar), last: marcar(c.last || {}) }
      : c))
    pendingRef.current[telefono] = (pendingRef.current[telefono] || []).map(marcar)
  }

  const handleSend = (text) => {
    const t = (text || input).trim()
    if (!t || !activeConv) return
    const tel = activeConv.telefono, nombre = activeConv.nombre
    const estadoDestino = estadoAlResponder(currentStatus)
    // Se toma la cita ANTES de limpiarla: si el envío espera turno en la fila, la
    // barra ya no está pero el wamid citado tiene que viajar igual.
    const citaId = citando?.id || ''
    // El input se limpia YA aunque el mensaje espere turno: el vendedor sigue
    // escribiendo el siguiente sin quedarse mirando el cursor.
    setInput(''); setToast(null); setCitando(null); autoScroll.current = true
    return encolar(tel, async () => {
      // 1) Burbuja optimista cuando REALMENTE le toca salir, no al hacer clic: así el
      //    hilo en pantalla queda en el mismo orden en que le llega al cliente.
      const tmpMsg = { id: 'tmp_' + Date.now(), telefono: tel, nombre, mensaje: t, direccion: 'SALIENTE', timestamp: new Date().toISOString(), estado: 'enviado', _pendingAt: Date.now(), contextoId: citaId }
      setConvs(prev => prev.map(c => c.telefono === tel ? { ...c, msgs: [...c.msgs, tmpMsg], last: tmpMsg } : c))
      pendingRef.current[tel] = [ ...(pendingRef.current[tel] || []), tmpMsg ]
      // 2) Enviar
      const result = await sendReply(tel, nombre, t, citaId).catch(() => null)
      // 3) El chat pasa a atendido SOLO si el mensaje salió de verdad. Marcarlo antes
      //    de enviar (como se hacía) sacaba de PENDIENTES a clientes que nunca
      //    recibieron nada: el vendedor no los volvía a ver.
      const salio = Boolean(result && result.ok !== false)
      if (salio) changeStatus(tel, estadoDestino)
      else {
        // `result` null = la llamada ni siquiera respondió. Antes ese caso no avisaba
        // nada y el mensaje se perdía en silencio.
        marcarFallido(tel, tmpMsg.id)
        setToast(result || { ok: false })
        // Un error se queda más: ahora dice qué hacer y hay que alcanzar a leerlo.
        setTimeout(() => setToast(null), 9000)
      }
      // El mensaje salió, pero Meta rechazó la cita (mensaje viejo). Se avisa en vez
      // de que el vendedor crea que respondió citando y el cliente vea un texto suelto.
      if (result?.citaOmitida) {
        setToast({ ok: true, msg: '✓ Enviado, pero SIN la cita: WhatsApp ya no reconoce ese mensaje' })
        setTimeout(() => setToast(null), 4000)
      }
      setTimeout(load, 4000)
      // Lo usa el 📤 ENVIAR del link de pago para decir si salió.
      return result || { ok: false }
    })
  }

  const handleSendText = async (text, copyToInput) => {
    if (copyToInput !== undefined) { setInput(copyToInput); return }
    return handleSend(text)   // ya va por la fila del chat
  }

  const handleKey = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); handleSend() } }

  // Recibe teléfono y nombre en vez de leerlos de `activeConv`: los envíos ya no
  // bloquean la interfaz, así que el vendedor puede cambiar de chat mientras una
  // respuesta rápida sigue saliendo — y las fotos que faltaban se irían al chat
  // equivocado si esta función mirara la conversación "actual".
  const sendImageUrl = async (telefono, nombre, imageUrl, mediaId = '') => {
    const res = await sendImageUrlApi(telefono, nombre, imageUrl, mediaId)
    // Si la foto no se pudo enviar (p. ej. pesa más de los 5 MB que acepta
    // WhatsApp), decirlo: antes moría en Meta y nadie se enteraba.
    if (!res.ok) {
      setToast({ ok: false, msg: explicarError(res, 'la foto').texto })
      setTimeout(() => setToast(null), 9000)
    }
    return res.ok
  }

  // Mandar UN archivo de imagen al chat. Es el camino de fotos del inbox, tal
  // cual estaba escrito dentro del bucle de handleSendImage: primero la url
  // permanente en NUESTRO Supabase Storage (para que la burbuja del hilo tenga
  // qué pintar) y después el envío por media id. Si la subida falla NO se
  // cancela: el envío real va por media id igual.
  //
  // Se sacó a una función para poder REUSARLO desde la hoja del pedido que llega
  // del CRM (ver `handleEnviarHojaPedido`). Es el mismo código de siempre, ni
  // una línea distinta: no hay dos formas de mandar una foto en este inbox.
  const subirYEnviarFoto = async (telefono, nombre, file) => {
    // Las DOS subidas van a la vez (23-nov-2026): antes una esperaba a la otra y
    // con datos móviles la foto del pedido tardaba el doble. `sendImageFile`
    // espera esta url recién cuando la necesita, después de subir a Meta.
    const url = (async () => {
      try {
        const fd = new FormData(); fd.append('file', file)
        const res  = await fetch('/api/upload-foto', { method:'POST', body:fd })
        const data = await res.json()
        return res.ok && data.url ? data.url : ''
      } catch { return '' /* seguimos por media id */ }
    })()
    return sendImageFile(telefono, nombre, file, url)
  }

  const avisarAdjunto = (texto) => {
    setAvisoAdjunto(texto || '')
    clearTimeout(avisoRef.current)
    if (texto) avisoRef.current = setTimeout(() => setAvisoAdjunto(''), 5000)
  }
  useEffect(() => () => clearTimeout(avisoRef.current), [])

  /**
   * La ÚNICA puerta de entrada de archivos a la caja de escribir. La usan el 📎,
   * Ctrl+V y arrastrar-y-soltar: las tres traen una lista de File y de acá para
   * abajo el camino es el mismo de siempre (`imgFiles` → `handleSendImage`).
   * Qué se hace con esa lista lo decide `decidirAdjuntos`, que está aparte y
   * probado (ver tests/adjuntos.test.js).
   */
  const agregarAdjuntos = async (entrantes) => {
    const lista = Array.from(entrantes || [])
    if (!lista.length) return
    const plan = decidirAdjuntos({ actuales: imgFiles.length, esVideoActual: isVideo || isAudio || isDoc, entrantes: lista })
    avisarAdjunto(plan.aviso)
    if (plan.accion === 'nada') return
    setImgResult(null)

    if (plan.tipo === 'audio') {
      // El audio NO pasa por `toJpeg` ni genera miniatura: se muestra su nombre y
      // el aviso de formato.
      setIsAudio(true); setIsVideo(false); setIsDoc(false)
      setAvisoAudio(avisoDeFormato(plan.archivos[0]))
      setImgFiles([{ file: plan.archivos[0], preview: '' }])
      return
    }

    if (plan.tipo === 'documento') {
      // Sin miniatura ni conversion: se muestra el nombre del archivo, que es
      // ademas lo que va a ver el cliente en su WhatsApp.
      setIsDoc(true); setIsVideo(false); setIsAudio(false); setAvisoAudio('')
      setImgFiles([{ file: plan.archivos[0], preview: '' }])
      return
    }

    if (plan.tipo === 'video') {
      setIsVideo(true); setIsAudio(false); setIsDoc(false); setAvisoAudio('')
      setImgFiles([{ file: plan.archivos[0], preview: URL.createObjectURL(plan.archivos[0]) }])
      return
    }

    const procesadas = await Promise.all(plan.archivos.map(async f => ({
      file: await toJpeg(f),
      preview: await new Promise(res => { const r = new FileReader(); r.onload = ev => res(ev.target.result); r.readAsDataURL(f) })
    })))
    if (plan.accion === 'reemplazar') {
      setIsVideo(false); setIsAudio(false); setIsDoc(false); setAvisoAudio('')
      setImgFiles(procesadas)
    } else {
      // El `slice` no sobra: procesar es asíncrono y dos pegados seguidos y
      // rápidos deciden los dos contra el mismo `imgFiles.length` viejo. Acá,
      // dentro del updater, se ve el estado de verdad.
      setImgFiles(prev => [...prev, ...procesadas].slice(0, TOPE_FOTOS))
    }
  }

  const handleFileSelect = async (e) => {
    await agregarAdjuntos(e.target.files)
    // El input se limpia siempre: si no, elegir DOS VECES la misma foto no
    // dispara `change` la segunda vez y parece que el 📎 dejó de funcionar.
    if (fileRef.current) fileRef.current.value = ''
  }

  /**
   * Ctrl+V en la caja de escribir, como en WhatsApp Web.
   * Solo se mete cuando lo pegado son archivos de verdad; el pegado de texto de
   * toda la vida NO se toca (ver la trampa de Excel en lib/adjuntos.js).
   */
  const handlePaste = (e) => {
    const dt = e.clipboardData
    if (!dt) return
    const archivos = Array.from(dt.files || [])
    const decision = decidirPegado({ tieneArchivos: archivos.length > 0, texto: dt.getData('text/plain') })
    if (decision !== 'adjuntar') return
    e.preventDefault()
    agregarAdjuntos(archivos)
  }

  /**
   * Ctrl+V con el chat abierto pero SIN el cursor dentro de la caja.
   *
   * Es el caso normal, no el raro: se toma la captura, se vuelve a la pestaña
   * del inbox y se pega. Nadie hace clic en la caja primero. Sin esto el pegado
   * "no funciona" la mitad de las veces y parece un bug.
   *
   * Solo actúa cuando NADIE más reclama el pegado: si el foco está en un campo
   * de texto (la búsqueda, el nombre del contacto, la propia caja de escribir)
   * manda ese campo. La caja tiene su propio `onPaste`.
   */
  const pasteRef = useRef(handlePaste)
  useEffect(() => { pasteRef.current = handlePaste })
  useEffect(() => {
    // Solo con el chat a la vista: en CONTACTOS y AUTOMATIZACIONES el chat sigue
    // montado detrás (se oculta con `display:none`), y pegar ahí dejaría una foto
    // encolada en una conversación que ni se está viendo.
    if (!activeConv || vista !== 'CHAT') return
    const alPegarEnLaPagina = (e) => {
      const el = e.target
      const escribiendo = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      if (escribiendo) return
      pasteRef.current(e)
    }
    window.addEventListener('paste', alPegarEnLaPagina)
    return () => window.removeEventListener('paste', alPegarEnLaPagina)
  }, [activeConv, vista])

  // ── Arrastrar y soltar una foto sobre el chat ──────────────────────
  const traeArchivos = (e) => Array.from(e.dataTransfer?.types || []).includes('Files')

  const alArrastrarEncima = (e) => {
    if (!traeArchivos(e)) return
    e.preventDefault()
    setSoltarAqui(true)
  }
  const alSalirArrastrando = (e) => {
    // `dragleave` también salta al pasar de un hijo a otro dentro del chat: si
    // se apagara siempre, la capa parpadearía todo el rato.
    if (e.currentTarget.contains(e.relatedTarget)) return
    setSoltarAqui(false)
  }
  const alSoltar = (e) => {
    if (!traeArchivos(e)) return
    e.preventDefault()
    setSoltarAqui(false)
    agregarAdjuntos(e.dataTransfer?.files)
  }

  // Red de seguridad del navegador: si una foto se suelta FUERA del chat, por
  // defecto Chrome navega a ese archivo y se pierde el inbox entero (chat
  // abierto, borrador, tanda a medio armar). Esto se lo traga.
  useEffect(() => {
    const tragar = (e) => { if (traeArchivos(e)) e.preventDefault() }
    window.addEventListener('dragover', tragar)
    window.addEventListener('drop', tragar)
    return () => {
      window.removeEventListener('dragover', tragar)
      window.removeEventListener('drop', tragar)
    }
  }, [])

  const handleSendImage = async () => {
    if (!imgFiles.length || !activeConv) return
    const telefono = activeConv.telefono
    const nombre   = activeConv.nombre
    const estadoDestino = estadoAlResponder(currentStatus)
    const archivos = imgFiles
    setImgUploading(true); setImgResult(null); setImgProgress(0)
    try {
      // Toda la tanda entra como UNA sola tarea en la fila: las fotos del computador
      // tampoco deben intercalarse con las de una respuesta rápida en curso.
      await encolar(telefono, async () => {
      let allOk = true
      let sendErr = ''
      if (isAudio) {
        // `onProgreso` mueve la barra durante la CONVERSIÓN, que en un audio largo
        // puede tardar unos segundos. Sin eso el botón se queda mudo y parece colgado.
        const result = await sendAudio(telefono, nombre, archivos[0].file, {
          onProgreso: (pr) => setImgProgress(Math.round(pr * 100) / 100),
        })
        allOk = result.ok
        if (!result.ok) sendErr = result.error || ''
      } else if (isDoc) {
        // El documento SI acepta texto pegado, asi que lo escrito en la caja
        // viaja CON el archivo y sale un solo mensaje. La caja se limpia al
        // final para que ese texto no se mande otra vez.
        const caption = input.trim()
        const result = await sendDocumento(telefono, nombre, archivos[0].file, caption)
        allOk = result.ok
        if (!result.ok) sendErr = result.error || ''
        if (result.ok && caption) setInput('')
      } else if (isVideo) {
        const result = await sendVideo(telefono, nombre, archivos[0].file)
        allOk = result.ok
        if (!result.ok) sendErr = result.error || ''
      } else {
        for (let i = 0; i < archivos.length; i++) {
          // La url permanente en NUESTRO Storage + el envío por media id: los dos
          // pasos viven en `subirYEnviarFoto` (arriba), que es de donde salieron
          // y donde está explicado el porqué de cada uno.
          const { ok } = await subirYEnviarFoto(telefono, nombre, archivos[i].file)
          if (!ok) allOk = false
          setImgProgress(i + 1)
          if (i < archivos.length - 1) await new Promise(r => setTimeout(r, 800))
        }
      }
      setImgResult({ ok: allOk, error: sendErr })
      // Solo si TODAS salieron: si una foto se cayó, el cliente quedó a medias y el
      // chat tiene que seguir en PENDIENTES.
      if (allOk) await changeStatus(telefono, estadoDestino)
      })
      setTimeout(() => { setImgFiles([]); setImgResult(null); setIsVideo(false); setIsAudio(false); setIsDoc(false); setAvisoAudio(''); setImgProgress(0); if (fileRef.current) fileRef.current.value = '' }, 1500)
      setTimeout(load, 4000)
    } catch { setImgResult({ ok: false }) }
    finally  { setImgUploading(false) }
  }

  const cancelImage = () => {
    imgFiles.forEach(f => { if (isVideo) URL.revokeObjectURL(f.preview) })
    setImgFiles([]); setImgResult(null); setIsVideo(false); setIsAudio(false); setIsDoc(false); setAvisoAudio(''); setImgProgress(0); avisarAdjunto('')
    if (fileRef.current) fileRef.current.value = ''
  }

  /**
   * "↩ Responder" sobre una burbuja: además de fijar la cita, deja el cursor
   * DENTRO de la caja. Antes había que dar un clic extra en la caja para poder
   * escribir, y ese clic se olvida (tocas Responder, escribes, y no se escribió
   * nada).
   *
   * El foco va después de pintar y no en la misma línea: al citar aparece la
   * barra de la cita ARRIBA del textarea, que lo mueve; enfocarlo antes de que
   * el navegador lo recoloque deja la vista saltando.
   */
  // ── Reenviar a otro chat ───────────────────────────────────────────────────
  // `piezasDeReenvio` (lib/reenvio.js, con pruebas) decide QUÉ sale según el tipo;
  // acá solo se manda, en orden, al chat elegido. ☠️ El canal es el del DESTINO,
  // no el de la pestaña ni el del chat de origen: escribirle a otra conversación
  // por el número equivocado es un mensaje que Meta rechaza y nadie recibe.
  const destinosReenvio = useMemo(
    () => (reenviando
      ? destinosParaReenviar(convs, {
        excluir: activeConv ? { telefono: activeConv.telefono, phoneId: activeConv.phoneId } : null,
        busqueda: buscaReenvio,
      })
      : []),
    [reenviando, convs, activeConv, buscaReenvio],
  )

  const confirmarReenvio = async (destino) => {
    const msg = reenviando
    if (!msg || !destino?.puede || reenviandoAhora) return
    const piezas = piezasDeReenvio(msg)
    if (!piezas.length) { setReenviando(null); return }
    setReenviandoAhora(true)
    let salieron = 0
    let motivo = ''
    for (const pieza of piezas) {
      const r = await reenviarPieza(destino.telefono, destino.nombre, pieza, destino.phoneId)
      if (r?.ok) salieron++
      else if (!motivo) motivo = explicarError(r, 'el reenvío').texto.replace(/^✗ /, '')
    }
    setReenviandoAhora(false)
    setReenviando(null)
    setBuscaReenvio('')
    setToast(salieron === piezas.length
      ? { ok: true, msg: `↪ Reenviado a ${destino.nombre}` }
      : { ok: false, msg: `✗ A ${destino.nombre}: ${motivo}` })
    setTimeout(() => setToast(null), salieron === piezas.length ? 3500 : 9000)
  }

  // ❤️ Reaccionar a un mensaje del cliente, como en WhatsApp (lib/reacciones.js).
  // Se pinta al instante y se revierte si Meta la rechaza. Sale por el número de
  // la pestaña: en IND la lista siempre es de UN número.
  const reaccionar = async (msg, emoji) => {
    const conv = activeConv
    if (!conv) return
    const antes = Object.prototype.hasOwnProperty.call(reaccionLocal, msg.id)
      ? reaccionLocal[msg.id]
      : (reaccionesNuestras(conv.msgs).get(msg.id) || '')
    const nuevo = siguienteReaccion(antes, emoji)
    setReaccionLocal(r => ({ ...r, [msg.id]: nuevo }))
    const res = await sendReaction(conv.telefono, conv.nombre || '', msg.id, nuevo, getCanalActivo())
    if (!res?.ok) {
      setReaccionLocal(r => ({ ...r, [msg.id]: antes }))
      setToast({ ok: false, msg: explicarError(res, 'la reacción').texto })
      setTimeout(() => setToast(null), 9000)
    }
  }

  const responderA = (msg) => {
    setCitando(msg)
    requestAnimationFrame(() => {
      const ta = taRef.current
      if (!ta) return
      ta.focus()
      // El cursor al FINAL de lo que ya estuviera escrito, no al principio:
      // citar a media frase no debe partir el borrador en dos.
      const fin = ta.value.length
      ta.setSelectionRange(fin, fin)
    })
  }

  // Burbuja optimista + envío de texto. Se usa DENTRO de una tarea ya encolada
  // (NO encola por su cuenta): si acá se llamara a handleSend, que sí encola, la
  // tarea quedaría esperándose a sí misma y no saldría nada.
  const enviarTextoSuelto = async (telefono, nombre, texto, contextoId = '') => {
    const tmpMsg = { id: 'tmp_' + Date.now(), telefono, nombre, mensaje: texto, direccion: 'SALIENTE', timestamp: new Date().toISOString(), estado: 'enviado', _pendingAt: Date.now(), contextoId }
    setConvs(prev => prev.map(c => c.telefono === telefono ? { ...c, msgs: [...c.msgs, tmpMsg], last: tmpMsg } : c))
    pendingRef.current[telefono] = [ ...(pendingRef.current[telefono] || []), tmpMsg ]
    const result = await sendReply(telefono, nombre, texto, contextoId).catch(() => null)
    if (!result || result.ok === false) marcarFallido(telefono, tmpMsg.id)
    return result
  }

  // `onProgress(hechas, total)` deja que el botón muestre "2/5" sin que el panel
  // tenga que esperar a que termine todo.
  const handleQuickReply = async (reply, onProgress) => {
    if (!activeConv) return
    // Se congelan acá: el vendedor puede cambiar de chat mientras esto sale.
    const telefono = activeConv.telefono
    const nombre   = activeConv.nombre
    const estadoDestino = estadoAlResponder(currentStatus)

    // ☠️ Que un clic de más no mande la respuesta DOS veces (lib/respuesta-repetida.js):
    // en 30 días salió 17 veces repetida al mismo cliente, a veces con 10 fotos.
    // Esto corre ANTES de cualquier `await`, así que el candado queda puesto en el
    // mismo clic: un segundo clic, venga del panel o del cajón del celular, ya lo ve.
    // Si se frena, se sale ANTES de tocar la cita: no se mandó nada.
    const clave = claveRespuesta(telefono, reply)
    const decision = decidirRespuestaRapida({
      registro: rapidasRef.current[clave], msgs: activeConv.msgs, reply, ahora: Date.now(),
    })
    if (decision.accion === 'en_vuelo') {
      setToast({ ok: false, msg: 'Esa respuesta ya se está enviando a este cliente' })
      setTimeout(() => setToast(null), 3000)
      return
    }
    if (decision.accion === 'confirmar' &&
        !window.confirm(`Ya le mandaste esta respuesta a este cliente hace ${haceTexto(decision.haceMs)}.\n\n¿Mandarla OTRA VEZ?`)) {
      return
    }
    rapidasRef.current[clave] = { estado: 'enviando', at: Date.now() }

    // La cita se toma ANTES de limpiarla y se congela acá, igual que el teléfono:
    // si el envío espera turno en la fila, la barra ya no está en pantalla pero el
    // wamid citado tiene que viajar igual.
    //
    // `citaUnaVez` la entrega a la PRIMERA pieza que salga y a ninguna más: una
    // respuesta rápida puede ser un texto y cinco fotos, y WhatsApp manda cada una
    // como mensaje aparte — citar en todas le mostraría al cliente su propia
    // pregunta siete veces. Ver lib/cita.js.
    // Se guarda el id en una constante ANTES de limpiar: leer `citando` más abajo
    // funcionaría por el closure, pero depender de eso es la clase de sutileza que
    // se rompe en el próximo refactor sin que nadie lo note.
    const citaOriginal = citando?.id || ''
    const tomarCita = citaUnaVez(citaOriginal)
    setCitando(null)

    // Recoger hasta 10 imágenes
    // Los adjuntos EN ORDEN, mezclando fotos y audios como los cargó el vendedor.
    // WhatsApp entrega cada uno como un mensaje aparte, así que este orden es el
    // que ve el cliente: texto que presenta, foto que muestra, voz que cierra.
    // Ver lib/adjuntos-respuesta.js.
    const adjuntos = adjuntosDeRespuesta(reply)
    // Solo las FOTOS se precachean a media id; el audio va por link, como el video.
    const imgs = adjuntos.filter(a => a.tipo === 'imagen').map(a => a.url)

    const total = (reply.text ? 1 : 0) + adjuntos.length
    let hechas = 0
    const avanzar = () => { hechas += 1; onProgress?.(hechas, total) }

    // Arranca YA la resolución de las fotos a media id, las N en paralelo, y FUERA
    // de la fila a propósito: aunque esta respuesta rápida tenga que esperar turno,
    // sus fotos se van preparando mientras tanto y cuando le toque salir ya están
    // listas. La segunda vez esto responde de la caché y es instantáneo; antes cada
    // foto se descargaba y se subía a Meta recién en su turno.
    const idsPromesa = imgs.length ? precacheMedia(imgs) : Promise.resolve({})

    // Toda la respuesta rápida es UNA tarea: nada puede meterse entre su texto y
    // sus fotos, ni entre una foto y la siguiente.
    // 🛍️ El canal del carrusel se congela acá (el vendedor puede cambiar de chat
    // mientras la respuesta espera turno): en IND el catálogo es POR número.
    const canalRapida = activeConv?.phoneId || getCanalActivo()
    return encolar(telefono, async () => {
      // Si CUALQUIER pieza de la respuesta rápida falla, el chat no puede quedar
      // como atendido: al cliente le llegó media respuesta o ninguna.
      let todoOk = true
      let motivoFallo = ''   // el porqué concreto, si lo hay, para el aviso final
      try {
        const botones = (reply.botones || []).filter(Boolean).slice(0, 3)
        const carrusel = Array.isArray(reply.carrusel) ? reply.carrusel : []
        if (reply.formulario && reply.text) {
          // 📝 Respuesta rápida que abre un FORMULARIO de WhatsApp (lib/formularios.js):
          // el texto sale con el botón "Llenar mis datos". Va primero: el formulario
          // reemplaza a los botones y al carrusel.
          const r = await sendFormulario(telefono, nombre, reply.text, reply.formulario, canalRapida, tomarCita()).catch(e => ({ ok: false, error: e.message }))
          if (r?.ok === false) {
            todoOk = false
            motivoFallo = `📝 El formulario no salió: ${r?.error || 'error al enviar'}`
          } else {
            const tmpMsg = { id: r?.wamid || 'tmp_' + Date.now(), telefono, nombre, mensaje: reply.text, botones: [{ id: 'flow', title: '📝 Llenar mis datos' }], direccion: 'SALIENTE', timestamp: new Date().toISOString(), estado: 'enviado', _pendingAt: Date.now() }
            setConvs(prev => prev.map(c => c.telefono === telefono ? { ...c, msgs: [...c.msgs, tmpMsg], last: tmpMsg } : c))
            pendingRef.current[telefono] = [ ...(pendingRef.current[telefono] || []), tmpMsg ]
          }
          avanzar()
        } else if (carrusel.length >= 2 && reply.text) {
          // 🛍️ Respuesta rápida CON productos → carrusel con el texto encima (lib/carrusel.js).
          // El servidor decide interactivo o plantilla. Productos O botones.
          const r = await sendCarrusel(telefono, nombre, reply.text, carrusel, canalRapida).catch(e => ({ ok: false, error: e.message }))
          if (r?.ok) {
            const tmpMsg = { id: r.wamid || 'tmp_' + Date.now(), telefono, nombre, tipo: 'carrusel', mensaje: reply.text, botones: guardadoCarrusel(carrusel, ''), direccion: 'SALIENTE', timestamp: new Date().toISOString(), estado: 'enviado', _pendingAt: Date.now() }
            setConvs(prev => prev.map(c => c.telefono === telefono ? { ...c, msgs: [...c.msgs, tmpMsg], last: tmpMsg } : c))
            pendingRef.current[telefono] = [ ...(pendingRef.current[telefono] || []), tmpMsg ]
          } else {
            todoOk = false
            // Dice POR QUÉ (producto que no está en el catálogo, el 9804 sin catálogo,
            // ventana cerrada sin plantilla…): sin esto solo se vería "no salió completa".
            motivoFallo = `🛍️ El carrusel no salió: ${r?.error || 'error al enviar'}`
          }
          avanzar()
        } else if (botones.length && reply.text) {
          // Respuesta rápida CON botones interactivos
          const validBtns = botones.map((t, i) => ({ id: `btn_${i + 1}`, title: t }))
          // El servidor guarda SOLO el cuerpo en `mensaje`; los botones van aparte en `botones`
          // (así el texto optimista coincide con lo guardado → la reconciliación descarta el
          // temporal sin duplicar, y la burbuja pinta los botones desde `botones`).
          const tmpMsg = { id: 'tmp_' + Date.now(), telefono, nombre, mensaje: reply.text, botones: validBtns, direccion: 'SALIENTE', timestamp: new Date().toISOString(), estado: 'enviado', _pendingAt: Date.now(), contextoId: citaOriginal }
          setConvs(prev => prev.map(c => c.telefono === telefono ? { ...c, msgs: [...c.msgs, tmpMsg], last: tmpMsg } : c))
          pendingRef.current[telefono] = [ ...(pendingRef.current[telefono] || []), tmpMsg ]
          // Se ESPERA (antes iba suelto): las fotos tienen que salir después del texto.
          const r = await sendInteractiveButtons(telefono, nombre, reply.text, validBtns, tomarCita()).catch(() => null)
          if (!r || r.ok === false) { todoOk = false; marcarFallido(telefono, tmpMsg.id) }
          avanzar()
        } else if (reply.text) {
          // enviarTextoSuelto ya marca su propia burbuja si falla.
          const r = await enviarTextoSuelto(telefono, nombre, reply.text, tomarCita())
          if (!r || r.ok === false) todoOk = false
          avanzar()
        }

        // Envía las imágenes en orden (WhatsApp respeta el orden de llegada). La pausa
        // era de 800 ms cuando cada envío tardaba segundos; ahora que van por media id
        // alcanza con un respiro corto.
        const ids = await idsPromesa
        for (let i = 0; i < adjuntos.length; i++) {
          const a = adjuntos[i]
          let ok
          if (a.tipo === 'documento') {
            // ⚠️ Esta rama va ANTES del `else` de imagen a proposito: sin ella el
            // documento caeria ahi y se mandaria como FOTO. Meta lo rechazaria y
            // el vendedor no se enteraria.
            const r = await enviarDocumentoUrl(telefono, nombre, a.url, a.nombre, tomarCita())
            ok = r?.ok !== false
          } else if (a.tipo === 'audio') {
            // El audio de una respuesta rápida YA está en OGG/Opus: se convirtió una
            // sola vez, al guardar la respuesta. Acá solo se manda el link, así que
            // sale tan rápido como una foto cacheada.
            const r = await enviarAudioUrl(telefono, nombre, a.url, tomarCita())
            ok = r?.ok !== false
          } else {
            ok = await sendImageUrl(telefono, nombre, a.url, ids[a.url] || '', tomarCita())
          }
          if (!ok) todoOk = false
          avanzar()
          if (i < adjuntos.length - 1) await new Promise(r => setTimeout(r, 150))
        }

        if (todoOk) changeStatus(telefono, estadoDestino)
        else { setToast({ ok: false, error: motivoFallo || 'La respuesta rápida no salió completa' }); setTimeout(() => setToast(null), motivoFallo ? 7000 : 4000) }
        setTimeout(load, 4000)
      } catch (e) {
        todoOk = false
        throw e
      } finally {
        // Salió completa → se recuerda para preguntar si la vuelven a apretar.
        // Si falló (toda o una parte) se anota como 'fallida': el próximo clic
        // la manda sin preguntar, aunque el texto ya esté en el hilo — mandarla
        // de nuevo es justo lo que el vendedor tiene que poder hacer.
        rapidasRef.current[clave] = { estado: todoOk ? 'enviada' : 'fallida', at: Date.now() }
      }
    })
  }

  // Foto de producto (Tienda: Shopify / sucursal). Su URL también es fija, así que
  // la primera vez que se manda queda su media id en caché y de ahí sale al toque.
  // Va por la fila: si hay una respuesta rápida saliendo, esta foto espera a que
  // termine en vez de meterse en el medio.
  const handleSendAIImage = async (imageUrl) => {
    if (!activeConv || !imageUrl) return
    const telefono = activeConv.telefono
    const nombre   = activeConv.nombre
    const estadoDestino = estadoAlResponder(currentStatus)
    return encolar(telefono, async () => {
      const ok = await sendImageUrl(telefono, nombre, imageUrl)
      if (ok) changeStatus(telefono, estadoDestino)
    })
  }

  /**
   * Producto de la Tienda: 'foto' manda solo la imagen, 'info' manda título+precio
   * y después la imagen. Los dos mensajes van como UNA tarea de la fila — si fueran
   * dos, algo clickeado en el medio podría meterse entre el título y su foto.
   */
  const handleSendProducto = async (p, modo = 'foto') => {
    if (!activeConv || !p) return
    const telefono = activeConv.telefono
    const nombre   = activeConv.nombre
    const estadoDestino = estadoAlResponder(currentStatus)
    return encolar(telefono, async () => {
      if (modo === 'info') {
        await enviarTextoSuelto(telefono, nombre, `${p.title}${p.price ? ` — $${p.price}` : ''}`)
      }
      const ok = await sendImageUrl(telefono, nombre, imagenParaWhatsapp(p.image))
      if (ok) changeStatus(telefono, estadoDestino)
      setTimeout(load, 4000)
    })
  }

  /**
   * La hoja del pedido, al chat del cliente, como foto.
   *
   * ⚠️ DE DÓNDE SALE LA IMAGEN: la dibuja el CRM. La pantalla del pedido abierta
   * en el panel (un iframe de `crm.apps.mandarinaec.com`) tiene un botón
   * «📤 Enviar al cliente» que arma la hoja como JPG y la manda por
   * `postMessage`. El inbox no la genera: la recibe ya hecha. Quién valida ese
   * mensaje —y por qué hay que validarlo tan en serio, siendo de otro dominio—
   * está en `leerHojaPedido` (lib/pedido-manual) y en `VerPedido`.
   *
   * De acá para abajo NO hay nada nuevo: la hoja se vuelve un archivo igual al
   * que da el 📎 y sale por `subirYEnviarFoto`, el mismo camino de todas las
   * fotos del inbox. Va por la fila del chat, así que si hay una respuesta
   * rápida saliendo, espera su turno en vez de meterse en el medio.
   *
   * Devuelve `{ ok, error }` y el panel lo pinta. Nunca `undefined` en silencio:
   * un fallo mudo deja al vendedor creyendo que el cliente ya tiene la hoja.
   */
  const handleEnviarHojaPedido = async (hoja) => {
    // Teléfono y pedido se congelan ANTES del await: el vendedor puede cambiar de
    // chat mientras la foto sube.
    const tel = activeConv?.telefono || ''
    const id = hoja?.pedidoId ? String(hoja.pedidoId) : ''
    if (tel && id) avisarHoja({ tel, id, estado: 'enviando' })
    const exito = () => {
      avisarHoja({ tel, id, estado: 'ok' })
      hojaTimerRef.current = setTimeout(() => {
        Promise.resolve(load()).catch(() => {}).finally(() =>
          setHojaEnviando(h => (h?.id === id && h?.estado === 'ok' ? null : h)))
      }, 3000)
    }
    // ⏱️ Tope (TOPE_ENVIO_HOJA_MS): con datos móviles flojos la subida podía
    // colgarse y el aviso quedaba "Enviando…" para siempre. Pasado el tope NO se
    // reintenta (saldría dos veces): se dice que no se confirmó. Si el envío
    // termina bien DESPUÉS, el aviso se corrige solo a ✅.
    const envio = enviarHojaPedidoAlChat(hoja)
    let vencio = false, tope
    const r = await Promise.race([
      envio,
      new Promise(res => { tope = setTimeout(() => { vencio = true; res({ ok: false, incierto: true, error: MSG_HOJA_SIN_CONFIRMAR }) }, TOPE_ENVIO_HOJA_MS) }),
    ])
    clearTimeout(tope)
    if (vencio) envio.then(tarde => { if (tarde?.ok && tel && id) exito() }).catch(() => {})
    // El aviso del chat (ver `avisarHoja`) muestra el resultado; el ✅ se queda
    // hasta que la foto ya está pintada en el hilo.
    if (tel && id) {
      if (r?.ok) exito()
      else avisarHoja({ tel, id, estado: r?.incierto ? 'duda' : 'error', msg: r?.error || 'No se pudo enviar la hoja' })
    }
    return r
  }

  const enviarHojaPedidoAlChat = async (hoja) => {
    if (!activeConv) return { ok: false, error: 'No hay un chat abierto' }
    if (!hoja?.imagen)  return { ok: false, error: 'No llegó la imagen de la hoja' }
    // Fuera de las 24 h WhatsApp no deja mandar una foto y Meta la rechaza sin
    // decir mucho. Mejor decirlo acá, con el nombre de la causa.
    if (!windowOpen) return { ok: false, error: 'la ventana de 24 h está cerrada' }
    const fotos = hoja.imagenes || [hoja.imagen]
    const peso = Math.max(...fotos.map(bytesDeDataUrl))
    if (peso > MAX_HOJA_BYTES) {
      return { ok: false, error: `la hoja pesa ${(peso / 1048576).toFixed(1)} MB y el inbox acepta hasta ${MAX_HOJA_BYTES / 1048576} MB` }
    }
    // El chat es el que está abierto, que es el mismo del pedido que se está
    // mirando: `RightPanel` cierra VER PEDIDO al cambiar de teléfono, así que
    // esta vista no puede sobrevivir a un cambio de cliente.
    const telefono = activeConv.telefono
    const nombre   = activeConv.nombre
    const estadoDestino = estadoAlResponder(currentStatus)
    return encolar(telefono, async () => {
      let archivos
      try {
        archivos = fotos.map((f, i) => archivoDesdeDataUrl(f, `pedido-${hoja.pedidoId}${fotos.length > 1 ? `-${i + 1}` : ''}.jpg`))
      } catch {
        return { ok: false, error: 'la imagen llegó dañada' }
      }
      // De una en una: así llegan en orden, y si una falla se sabe cuántas salieron.
      let res, enviadas = 0
      for (const archivo of archivos) {
        res = await subirYEnviarFoto(telefono, nombre, archivo)
        if (!res?.ok) break
        enviadas++
      }
      if (enviadas > 0 && enviadas < archivos.length) {
        // `incierto`: no es «no se envió». El cliente ya tiene una parte.
        return { ok: false, incierto: true, error: `salió a medias: el cliente recibió ${enviadas} de ${archivos.length} (${res?.error || 'WhatsApp no aceptó la siguiente'}). Mándale las que faltan` }
      }
      if (res?.ok) {
        await changeStatus(telefono, estadoDestino)
        // El `load` que pinta la foto lo hace `handleEnviarHojaPedido`, y recién
        // ahí apaga el aviso.
        return { ok: true }
      }
      return { ok: false, error: res?.error || 'WhatsApp no aceptó la foto' }
    })
  }

  const getModoIA = (tel) => {
    const now = Date.now()
    const local = localIARef.current[tel]
    if (local && local.expiresAt > now) return local.modoIA
    // Sin ficha cargada = APAGADA, igual que decide el webhook (`decidirIA`: contacto
    // nuevo → la IA no responde). Antes decía "activa" por defecto y mentía.
    return contacts[tel]?.modoIA === true
  }

  const handleToggleIA = async () => {
    if (!activeConv || togglingIA) return
    const tel = activeConv.telefono
    const current = getModoIA(tel)
    const next = !current
    setTogglingIA(true)
    // Igual que changeStatus y la temperatura: por encima del caché del edge.
    localIARef.current[tel] = { modoIA: next, expiresAt: Date.now() + 35000 }
    setContacts(prev => ({ ...prev, [tel]: { ...(prev[tel] || {}), modoIA: next } }))
    await toggleIAMode(tel, activeConv.nombre, currentStatus, contacts[tel]?.alias || '', next)
    setTogglingIA(false)
  }

  // ── 🛍️ Enviar carrusel de productos (port desde MANDI) ────────────
  // El canal es el de la conversación (o la pestaña): en IND el catálogo es POR
  // número y el 9804 no tiene uno. Devuelve el resultado a CarruselModal, que
  // muestra el error ahí mismo sin perder lo que el vendedor eligió.
  const canalCarrusel = () => activeConv?.phoneId || getCanalActivo()
  const handleSendCarrusel = async (texto, productos) => {
    if (!activeConv) return { ok: false, error: 'No hay chat abierto' }
    const telefono = activeConv.telefono
    const nombre   = activeConv.nombre
    const canal    = canalCarrusel()
    const estadoDestino = estadoAlResponder(currentStatus)
    const result = await sendCarrusel(telefono, nombre, texto, productos, canal)
    if (result.ok) {
      const tmpMsg = { id: result.wamid || 'tmp_' + Date.now(), telefono, nombre, tipo: 'carrusel', mensaje: texto, botones: guardadoCarrusel(productos, ''), direccion: 'SALIENTE', timestamp: new Date().toISOString(), estado: 'enviado', _pendingAt: Date.now() }
      setConvs(prev => prev.map(c => c.telefono === telefono ? { ...c, msgs: [...c.msgs, tmpMsg], last: tmpMsg } : c))
      pendingRef.current[telefono] = [ ...(pendingRef.current[telefono] || []), tmpMsg ]
      setToast({ ok: true, msg: '🛍️ Carrusel enviado' }); setTimeout(() => setToast(null), 3000)
      await changeStatus(telefono, estadoDestino)
      setTimeout(load, 3000)
    }
    return result
  }

  const handleSendButtons = async () => {
    if (!activeConv || !input.trim()) return
    const validBtns = btnTexts.map((t,i) => ({ id:`btn_${i+1}`, title:t.trim() })).filter(b=>b.title)
    if (validBtns.length === 0) return
    const telefono = activeConv.telefono
    const nombre   = activeConv.nombre
    const cuerpo   = input.trim()
    const estadoDestino = estadoAlResponder(currentStatus)
    setSendingBtns(true)
    setInput(''); setBtnTexts(['','','']); setShowBtnPanel(false)
    return encolar(telefono, async () => {
      // mensaje = solo el cuerpo (igual a lo que guarda el servidor) + botones aparte → sin duplicado.
      const tmpMsg = { id:'tmp_'+Date.now(), telefono, nombre, mensaje:cuerpo, botones:validBtns, direccion:'SALIENTE', timestamp:new Date().toISOString(), estado:'enviado', _pendingAt: Date.now() }
      setConvs(prev=>prev.map(c=>c.telefono===telefono?{...c,msgs:[...c.msgs,tmpMsg],last:tmpMsg}:c))
      pendingRef.current[telefono] = [ ...(pendingRef.current[telefono] || []), tmpMsg ]
      const result = await sendInteractiveButtons(telefono, nombre, cuerpo, validBtns)
      setSendingBtns(false); setToast(result); setTimeout(()=>setToast(null),4000)
      if (result.ok) { await changeStatus(telefono, estadoDestino); setTimeout(load,4000) }
    })
  }

  const currentContact     = activeConv ? contacts[activeConv.telefono] : null
  // Cuántos envíos hay saliendo o esperando turno en el chat abierto.
  const enFila             = activeConv ? (colaLen[activeConv.telefono] || 0) : 0
  // La hoja del pedido saliendo en ESTE chat (ver `avisarHoja`).
  const hojaAqui = hojaEnviando && activeConv && hojaEnviando.tel === activeConv.telefono ? hojaEnviando : null
  const currentStatus      = currentContact?.estado || 'pendiente'
  const currentStatusView  = activeConv ? getStatus(activeConv.telefono) : 'pendiente'
  const motivoIA = activeConv ? motivoIASinResponder({
    iaChat: getModoIA(activeConv.telefono), maestro: iaMaestro, config: cfgAuto,
    phoneId: phoneIdDeCanal(canal), etiquetaCanal: CANALES.find(c => c.id === canal)?.etiqueta || '',
    contacto: contacts[activeConv.telefono],
  }) : null
  // El fallback a contacts[tel]?.nombre hace falta para los resultados de OTRO
  // canal: no están en `convs` (que solo trae el canal activo), así que
  // `convs.find` nunca los encuentra y sin esto se veía el teléfono pelado.
  const displayName        = (tel) => contacts[tel]?.alias || convs.find(c=>c.telefono===tel)?.nombre || contacts[tel]?.nombre || tel

  ultimasRef.current = {
    openConv, responderA, irACita, reaccionar, setReenviando, irAResultadoBusqueda, abrirChatDesdeContactos, abrirContactoCompartido,
    crearPedidoDesde: (datos) => {
      setPrefillPedido({ telefono: activeConv?.telefono, datos: prefillDeFormulario(datos), n: Date.now() })
      if (window.matchMedia?.('(max-width: 767px)').matches) setShowRight(true)
    },
    usarFotoEnPedido: (destino, url) => {
      setFotoPedido({ telefono: activeConv?.telefono, destino, url, n: Date.now() })
      if (window.matchMedia?.('(max-width: 767px)').matches) setShowRight(true)
    },
  }

  return (
    <>
      {/* Va lo primero y fuera de todo layout: es fixed y tiene que verse aunque
          la pantalla esté en cualquier pestaña o con el cajón móvil abierto. */}
      <AvisoSesion />
      <AvisoBloqueoCuenta />
      {versionNueva && (
        <button onClick={() => window.location.reload()} title="Hay una versión nueva del inbox. Se recarga sola cuando cierres el chat; o toca para recargar ya." style={{
          position:'fixed', bottom:10, left:10, zIndex:9999, background:'rgba(255,255,255,.08)',
          color:'#f5efe6', border:'1px solid rgba(245,239,230,.25)', borderRadius:14,
          padding:'3px 10px', fontWeight:600, fontSize:12, cursor:'pointer', fontFamily:'inherit',
        }}>🔄 versión nueva</button>
      )}
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&display=swap');
        *, *::before, *::after { box-sizing:border-box; margin:0; padding:0; }
        html, body, #root { height:100%; height:100dvh; }
        /* (21-nov-2026, web-design-guidelines) Deslizar una lista hasta el tope ya no
           arrastra la página (en Android disparaba "tirar para recargar" y se perdían
           borradores). Toques sin la demora del doble toque, y un destello suave en vez
           del azul de Android. */
        /* ☠️ Solo en el HILO del chat. Antes iba en body * y el scroll de la rueda se
           trababa: tarjetas y burbujas (overflow:hidden) cuentan como zona de scroll y
           no le pasaban el giro a la lista: había que poner el mouse "en un ladito"
           (Rodrigo, 22-nov-2026). */
        .msgs-scroll { overscroll-behavior-y: contain; }
        button, a, [role="button"], label { touch-action: manipulation; -webkit-tap-highlight-color: rgba(255,255,255,.08); }
        body { background:${C.bg}; font-family:'Outfit',sans-serif; overflow:hidden; }
        ::-webkit-scrollbar { width:4px; }
        ::-webkit-scrollbar-track { background:transparent; }
        ::-webkit-scrollbar-thumb { background:${C.border2}; border-radius:4px; }
        ::-webkit-scrollbar-thumb:hover { background:${C.creamFaint}; }
        @keyframes spin  { to{transform:rotate(360deg)} }
        @keyframes up    { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:translateY(0)} }
        @keyframes blink { 0%,100%{opacity:1} 50%{opacity:.3} }
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:.6} }
        @keyframes slideR { from{transform:translateX(100%)} to{transform:translateX(0)} }
        textarea,button,input { font-family:'Outfit',sans-serif; }
        .app-shell  { display:flex; height:100%; overflow:hidden; position:relative; }
        .sidebar    { width:300px; flex-shrink:0; background:${C.surface}; border-right:1px solid ${C.border}; display:flex; flex-direction:column; height:100%; overflow:hidden; }
        .chat-col   { flex:1; display:flex; flex-direction:column; min-width:0; overflow:hidden; }
        .right-col  { width:260px; flex-shrink:0; background:${C.bg}; border-left:1px solid ${C.border}; display:flex; flex-direction:column; overflow-y:auto; }
        .msgs-scroll{ flex:1; overflow-y:auto; padding:16px 20px; }
        .input-bar  { flex-shrink:0; padding:10px 16px 14px; background:${C.surface}; border-top:1px solid ${C.border}; }
        .mob-ham    { display:none !important; }
        .mob-refresh{ display:none !important; }
        .hide-mobile{ display:inline !important; }
        .show-mobile{ display:none !important; }
        .overlay    { display:none; }
        /* Foco visible SOLO con teclado (20-nov-2026): antes no se veía en qué botón
           estabas. :focus-visible no se dispara con el clic ni con el dedo. */
        button:focus-visible, a:focus-visible, [role="button"]:focus-visible, [tabindex]:focus-visible, .sel-etapa:focus-within{ outline:2px solid #F4F1EC !important; outline-offset:2px; }
        /* Filtros plegados también en la compu (20-nov-2026): con letra legible ocupaban
           8 líneas antes del primer chat. El botón dice cuántos hay activos. */
        .filtros-toggle{ display:flex !important; }
        /* Plegado: se ven SOLO los filtros activos, para quitarlos con un toque (20-nov-2026). */
        .filtros-extra:not(.abiertos) button:not(.chip-activo){ display:none; }
        .filtros-extra:not(.abiertos) > div:not(:has(.chip-activo)){ display:none; }
        .panel-mob  { display:none !important; }
        @media (max-width:767px){
          /* Los cajones arrancan DEBAJO de la barra de pestañas (42px, z-index 200):
             con top:0 la barra tapaba la cabecera de la lista (logo, "En vivo"). */
          .sidebar{ position:fixed !important; left:0; top:calc(42px + env(safe-area-inset-top, 0px)); bottom:0; z-index:100; width:88% !important; max-width:310px; box-shadow:4px 0 32px rgba(0,0,0,.8); transform:translateX(-100%); transition:transform .25s ease; }
          .sidebar.open{ transform:translateX(0); }
          .right-col{ position:fixed !important; right:0; top:calc(42px + env(safe-area-inset-top, 0px)); bottom:0; z-index:100; width:88% !important; max-width:300px; box-shadow:-4px 0 32px rgba(0,0,0,.8); animation:slideR .25s ease; }
          .desktop-right{ display:none !important; }
          .mob-ham{ display:flex !important; }
          .vacio-pc{ display:none; }
          .mob-refresh{ display:flex !important; }
          .hide-mobile{ display:none !important; }
          .show-mobile{ display:inline !important; }
          .overlay{ display:block; position:fixed; inset:0; background:rgba(0,0,0,.7); z-index:90; }
          .msgs-scroll{ padding:12px 14px !important; }
          .input-bar{ padding-bottom:env(safe-area-inset-bottom,12px) !important; }
          /* Cabecera en 2 filas: info arriba, acciones en tira scrollable abajo
             (evita que los botones se envuelvan y se tapen entre sí en móvil). */
          .chat-header-left{ flex:1 1 100% !important; }
          .ia-toggle{ padding:5px 9px !important; font-size:11px !important; }
          .chat-actions{ flex:1 1 100% !important; flex-wrap:nowrap !important; overflow-x:auto; justify-content:flex-start !important; padding-bottom:2px; scrollbar-width:none; -webkit-overflow-scrolling:touch; }
          .chat-actions::-webkit-scrollbar{ display:none; }
          .chat-actions > *{ flex-shrink:0 !important; }
          /* Pestañas: sin el logo y repartidas en partes iguales, ícono arriba y
             nombre abajo, contador en la esquina. Así entran todas sin scroll. */
          .tab-selector{ gap:0 !important; overflow-x:hidden !important; }
          .tab-logo{ display:none !important; }
          .tab-selector > button{ flex:1 1 0 !important; min-width:0 !important; padding:3px 2px !important; position:relative; justify-content:center; letter-spacing:0 !important; }
          .tab-par{ display:flex; flex-direction:column; align-items:center; line-height:1.15; min-width:0; max-width:100%; }
          .tab-ico{ font-size:15px; }
          .tab-lbl{ font-size:11px; letter-spacing:0; max-width:100%; overflow:hidden; text-overflow:ellipsis; }
          .tab-badge{ position:absolute; top:0; right:1px; min-width:16px !important; height:16px !important; font-size:11px !important; line-height:16px !important; padding:0 3px !important; }
          /* ‹ Chats: volver a la lista, el botón más usado en el celular. Antes era ☰,
             que se lee como "menú" y nadie lo asociaba con ver los otros chats (Rodrigo,
             20-nov-2026; igual que en AtiendeTodo a424afb). */
          .chat-header .mob-ham{ min-height:40px; align-items:center; gap:3px; }
          @media (max-width:360px){ .chat-header .mob-ham .vol-txt{ display:none; } }
          .panel-mob{ display:flex !important; }
          /* Botones de la cabecera del chat: emoji + nombre debajo, 40px de alto. */
          .chat-actions > button{ min-height:40px; }
          .eje-mob{ display:inline-flex !important; flex-direction:column; align-items:center; gap:2px; }
          .eje-mob-lbl{ font-size:11px; font-weight:700; white-space:nowrap; max-width:60px; overflow:hidden; text-overflow:ellipsis; }
          /* Filtros: en la compu se ven todos; en el celular, detrás de un botón. */
          .filtros-toggle{ display:flex !important; }
          /* Plegado: se ven SOLO los filtros activos, para quitarlos con un toque (20-nov-2026). */
          .filtros-extra:not(.abiertos) button:not(.chip-activo){ display:none; }
          .filtros-extra:not(.abiertos) > div:not(:has(.chip-activo)){ display:none; }
          /* Respuestas rápidas: botones de 20px → 34px, debajo del texto, 🗑 apartado. */
          .rr-fila{ flex-direction:column; align-items:stretch !important; }
          .rr-acciones{ gap:6px !important; justify-content:flex-end; }
          .rr-acciones > button{ min-height:34px !important; min-width:34px !important; font-size:13px !important; border:1px solid ${C.border2} !important; border-radius:5px; }
          .rr-acciones > .rr-borrar{ margin-left:8px; }
          /* El formulario del CRM no entra en 300px: pantalla completa. */
          .right-col.crm-abierto{ width:100% !important; max-width:100% !important; }
        }
      `}</style>

      {(showSidebar && active) && <div className="overlay" onClick={() => setShowSidebar(false)} />}
      {showRight && <div className="overlay" onClick={cerrarCajonDerecho} />}

      {/* ⚠️ Capa transparente que TAPA EL IFRAME mientras se arrastra el asa.
          Sin esto, al pasar el puntero sobre el formulario del CRM —que es un
          iframe de otro origen— los eventos del mouse se los queda el documento
          del CRM: el panel deja de seguir al asa y, peor, si se suelta el botón
          ahí el `mouseup` no llega nunca. El arrastre se quedaba pegado y
          después mover el mouse sin apretar nada redimensionaba el panel.
          Con la capa puesta, el puntero nunca entra al iframe y el `mouseup`
          siempre cae en nuestro documento. */}
      {arrastrandoAsa && (
        <div style={{ position:'fixed', top:0, left:0, right:0, bottom:0, zIndex:9999, cursor:'col-resize' }} />
      )}

      <div style={{ display:'flex', flexDirection:'column', height:'100dvh', overflow:'hidden' }}>

        {/* ══════ HEADER + PESTAÑAS ══════ */}
        {/* ☠️ 'safe center' y no 'center': con 'center', si las pestañas no entran
            (celular) se cortan POR LOS DOS LADOS y lo de la izquierda queda fuera de
            alcance — el logo y el 3326 quedaban en x = -94, imposibles de tocar. */}
        <div className="tab-selector" style={{ display:'flex', justifyContent:'safe center', alignItems:'center', gap:12, flexShrink:0, height:42, background:C.bg, borderBottom:`1px solid ${C.border}`, zIndex:200, overflowX:'auto' }}>
          <div className="tab-logo" style={{ width:26, height:26, background:C.cream, borderRadius:7, display:'flex', alignItems:'center', justifyContent:'center', fontSize:11, fontWeight:900, color:C.bg, letterSpacing:'-0.5px', flexShrink:0 }}>IND</div>
          {/* Un botón por número + las vistas de siempre. El chat NO se duplica:
              es el mismo panel, solo cambia el canal que se está atendiendo. */}
          {CANALES.map((c) => {
            const activo = vista === 'CHAT' && canal === c.id
            const n = pendientes[c.phoneId] || 0
            return (
              <button key={c.id} onClick={() => { if (cambiarCanal(c.id)) recordarCanal(c.id) }} title={c.titulo} style={{
                padding:'4px 12px', border:'none', cursor:'pointer', whiteSpace:'nowrap', flexShrink:0, height:'100%',
                display:'flex', alignItems:'center', gap:6,
                background: activo ? 'rgba(244,241,236,.1)' : 'transparent',
                borderTop:'2px solid transparent',
                borderBottom: activo ? `2px solid ${C.cream}` : '2px solid transparent',
                color: activo ? C.cream : C.creamMuted, fontWeight:800, fontSize:12, letterSpacing:'1px', fontFamily:'inherit', transition:'all .2s',
              }}>
                {/* Ícono y nombre por separado: en el celular van uno ENCIMA del
                    otro y el contador flota en la esquina (ver CSS .tab-ico). */}
                <span className="tab-par"><span className="tab-ico">💬</span> <span className="tab-lbl">{c.etiqueta}</span></span>
                {/* El contador es lo que impide que la bandeja que no miras se
                    vuelva invisible y se pierdan clientes ahí dentro. */}
                {n > 0 && (
                  <span className="tab-badge" style={{
                    background:'#f87171', color:'#fff', borderRadius:9, minWidth:17, height:17,
                    display:'inline-flex', alignItems:'center', justifyContent:'center',
                    fontSize:11, fontWeight:900, padding:'0 5px', letterSpacing:0,
                  }}>{n}</span>
                )}
              </button>
            )
          })}
          {[
            { id:'CONTACTOS', icon:'👥', label:'CONTACTOS' },
            { id:'AUTO',      icon:'⚙️', label:'AUTOS' },
            { id:'FLUJOS',    icon:'🧭', label:'FLUJOS' },
            { id:'INDI',      icon:'🧠', label:'INDI' },
            { id:'CONSULTAS', icon:'🙋', label:'CONSULTAS', badge: consultas, title:'Consultas para Xavier: lo que espera que decidas' },
          ].map(({ id, icon, label, badge = 0, title }) => (
            <button key={id} onClick={() => setVista(id)} title={title || label} style={{
              padding:'4px 14px', border:'none', cursor:'pointer', whiteSpace:'nowrap', flexShrink:0, height:'100%',
              background: vista===id ? 'rgba(244,241,236,.1)' : 'transparent',
              borderTop:'2px solid transparent',
              borderBottom: vista===id ? `2px solid ${C.cream}` : '2px solid transparent',
              color: vista===id ? C.cream : C.creamMuted, fontWeight:800, fontSize:12, letterSpacing:'1px', fontFamily:'inherit', transition:'all .2s',
            }}><span className="tab-par"><span className="tab-ico">{icon}</span> <span className="tab-lbl">{label}</span></span>{badge > 0 && (
              <span className="tab-badge" style={{
                background:'#f87171', color:'#fff', borderRadius:9, minWidth:17, height:17, marginLeft:6,
                display:'inline-flex', alignItems:'center', justifyContent:'center',
                fontSize:11, fontWeight:900, padding:'0 5px', letterSpacing:0,
              }}>{badge}</span>
            )}</button>
          ))}
        </div>

        <div className="app-shell" style={{ flex:1, minHeight:0, height:0, display: vista==='CHAT' ? 'flex' : 'none' }}>

          {/* ══════ SIDEBAR ══════ */}
          <div className={`sidebar${showSidebar ? ' open' : ''}`}>
            <div style={{ padding:'14px 14px 10px', borderBottom:`1px solid ${C.border}`, flexShrink:0 }}>
              {/* Header IND */}
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:10 }}>
                <div style={{ display:'flex', alignItems:'center', gap:9 }}>
                  <div style={{ width:36, height:36, borderRadius:10, background:C.cream, display:'flex', alignItems:'center', justifyContent:'center', fontSize:12, fontWeight:900, color:C.bg, letterSpacing:'-0.5px', boxShadow:'0 4px 16px rgba(244,241,236,.15)' }}>IND</div>
                  <div>
                    <div style={{ fontSize:13, fontWeight:800, color:C.cream }}>INDLOVERS CHAT</div>
                    <div style={{ fontSize:11, fontWeight:700, color:C.creamDim, display:'flex', alignItems:'center', gap:3, marginTop:1 }}>
                      <span style={{ animation:'pulse 2s infinite', display:'inline-block', width:5, height:5, borderRadius:'50%', background:'#4ade80' }} />
                      {`En vivo · ${totalPendientes} pendiente${totalPendientes === 1 ? '' : 's'}`}
                    </div>
                  </div>
                </div>
                <div style={{ display:'flex', gap:5, flexShrink:0 }}>
                  <button aria-label="Mensajes de saludo (automatizaciones)" onClick={() => setVista('AUTO')} title="Mensajes de saludo (automatizaciones)" style={{ background:'rgba(244,241,236,.1)', border:'1px solid rgba(244,241,236,.28)', color:C.cream, borderRadius:8, width:30, height:30, cursor:'pointer', fontSize:14, display:'flex', alignItems:'center', justifyContent:'center' }}>👋</button>
                  <a href="/dashboard" title="Dashboard" style={{ background:'rgba(96,165,250,.14)', border:'1px solid rgba(96,165,250,.3)', color:'#60a5fa', borderRadius:8, width:30, height:30, cursor:'pointer', fontSize:14, display:'flex', alignItems:'center', justifyContent:'center', textDecoration:'none' }}>📊</a>
                  <PushToggle />
                </div>
              </div>
              <div style={{ position:'relative', marginBottom:6 }}>
                <span style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', color:C.creamMuted, fontSize:12, pointerEvents:'none' }}>🔍</span>
                <input value={search} onChange={e => setSearch(e.target.value)}
                  placeholder={searchMode === 'mensaje' ? 'Buscar en mensajes (ej: Hoodie)…' : searchMode === 'pedido' ? 'ID de pedido (ej: 6558)…' : 'Buscar nombre o número…'}
                  style={{ width:'100%', padding:'7px 28px 7px 28px', background:C.surface2, border:`1px solid ${searchMode!=='contacto'?'rgba(96,165,250,.4)':C.border}`, borderRadius:8, color:C.cream, fontSize:12, outline:'none' }} />
                {search && <button onClick={() => setSearch('')} style={{ position:'absolute', right:8, top:'50%', transform:'translateY(-50%)', background:'transparent', border:'none', color:C.creamMuted, cursor:'pointer', fontSize:13, padding:0, lineHeight:1 }}>✕</button>}
              </div>
              <div style={{ display:'flex', gap:4, marginBottom:10 }}>
                {[{ key:'contacto', label:'👤 Contactos' }, { key:'mensaje', label:'💬 Mensajes' }, { key:'pedido', label:'📦 Pedido' }].map(({ key, label }) => (
                  <button key={key} onClick={() => setSearchMode(key)} style={{
                    flex:1, padding:'5px 2px', fontSize:11, fontWeight:700, borderRadius:7, cursor:'pointer', fontFamily:'inherit', transition:'all .15s',
                    background: searchMode===key ? 'rgba(96,165,250,.15)' : 'transparent',
                    border: `1px solid ${searchMode===key ? 'rgba(96,165,250,.45)' : C.border}`,
                    color: searchMode===key ? '#60a5fa' : C.creamMuted,
                  }}>{label}</button>
                ))}
              </div>
              {/* ── Filtros combinables (diseño 2026-09-22 §4) ── */}
              <FiltrosLista filtro={filtro} conteos={counts} onCambiar={cambiarFiltro}
                etiquetas={etiquetas.filter(e => e.activa)} onAdministrarEtiquetas={() => setAdminEtiquetas(true)} />
              {/* ⇅ Orden de 🔴 (lib/filtro-chats.js) — solo en esa bandeja */}
              {filtro.bandeja === 'pendiente' && !isSearching && (
                <button onClick={alternarOrdenPend} title="Cambiar el orden de Pendientes"
                  style={{ width:'100%', marginTop:8, padding:'5px 8px', fontSize:11, fontWeight:700, background:'transparent', border:`1px solid ${C.border}`, color:C.creamMuted, borderRadius:7, cursor:'pointer', fontFamily:'inherit' }}>
                  ⇅ {ordenPend === 'puntaje' ? '🎯 Más probables de comprar arriba' : pendNuevosArriba ? 'Más nuevos arriba' : 'Más antiguos arriba'}
                </button>
              )}
            </div>

            <div style={{ flex:1, overflowY:'auto', minHeight:0 }}>
              {loading ? (
                <div style={{ display:'flex', flexDirection:'column', alignItems:'center', paddingTop:48, gap:12 }}>
                  <Spinner size={24} /><span style={{ fontSize:12, color:C.creamMuted }}>Cargando…</span>
                </div>
              ) : buscando ? (
                <div style={{ display:'flex', flexDirection:'column', alignItems:'center', paddingTop:48, gap:12 }}>
                  <Spinner size={20} /><span style={{ fontSize:12, color:C.creamMuted }}>Buscando en todo el historial…</span>
                </div>
              ) : filtered.length === 0 && hayLogroPendientes({ bandeja: filtro.bandeja, buscando: isSearching, totalPendientes, lastSyncMs: lastSync ? lastSync.getTime() : NaN }) ? (
                // 🎉 Pendientes vacío DE VERDAD (lib/siguiente-chat.js): solo con una
                // sincronización buena reciente; una lista vacía por un fallo no se festeja.
                <div style={{ padding:'40px 24px', textAlign:'center' }}>
                  <div style={{ fontSize:40, lineHeight:1 }}>🎉</div>
                  <div style={{ fontSize:15, fontWeight:800, color:C.cream, marginTop:12 }}>0 pendientes</div>
                  <div style={{ fontSize:13, color:C.creamDim, marginTop:6 }}>Respondiste a todos.</div>
                  <div style={{ fontSize:12, color:C.creamMuted, marginTop:4 }}>Cuando un cliente escriba, aparece acá.</div>
                </div>
              ) : filtered.length === 0 ? (
                <div style={{ padding:28, textAlign:'center', color:C.creamMuted, fontSize:12 }}>
                  {isSearching ? (searchingMsgs ? `Ningún mensaje dice "${search.trim()}"`
                    : searchingPedido ? (pedidoHits === null && queBuscarPedido(search) ? 'Buscando el pedido…' : `Ningún chat con el pedido "${search.trim()}"`)
                    : `Sin resultados para "${search.trim()}"`) : 'Sin conversaciones'}
                </div>
              ) : (<>
                {isSearching && (
                  <div style={{ padding:'8px 16px 4px', fontSize:11, fontWeight:800, letterSpacing:'.06em', color:C.creamDim }}>
                    {filtered.length} {searchingMsgs ? (filtered.length===1?'CHAT CON':'CHATS CON') : `RESULTADO${filtered.length===1?'':'S'}`}{searchingMsgs ? ' ESE MENSAJE' : ' · TODAS LAS BANDEJAS'}
                  </div>
                )}
                {filtered.slice(0, tope).map(conv => {
                  // Solo se calcula buscando: es el único momento en que la pestaña
                  // señala a qué número pertenece cada resultado.
                  const canalLabel    = isSearching ? canalEtiquetaDe(conv.telefono) : null
                  const canalDistinto = isSearching && canalLabel !== null && canalDePhoneId(contacts[conv.telefono]?.phoneId) !== canal
                  return (
                    <ContactRow key={conv.telefono} conv={{ ...conv, nombre: displayName(conv.telefono), username: contacts[conv.telefono]?.username || '' }} isActive={active===conv.telefono} onClick={() => ultimasRef.current.irAResultadoBusqueda(conv.telefono)}
                      search={search} estado={getStatus(conv.telefono)} modoIA={getModoIA(conv.telefono)} chips={[...chipsDeChat(datosGestion(conv.telefono), ahora), ...chipsEtiquetas(conv.telefono)]} msgSnippet={searchingMsgs ? matchSnippet(conv) : searchingPedido ? snippetPedido(conv) : null}
                      canalLabel={canalLabel} canalDistinto={canalDistinto} puntaje={puntajeDeTel(conv.telefono)} />
                  )
                })}
                {filtered.length > tope && (
                  // Se dice CUÁNTAS faltan y se puede seguir bajando. Un tope
                  // mudo se ve idéntico a "no hay más", y ahí es donde un chat
                  // parece desaparecido.
                  <button onClick={() => setTope(t => t + 200)} style={{
                    width:'100%', padding:'12px 16px', background:'transparent',
                    border:'none', borderTop:`1px solid ${C.borderFaint}`,
                    color:C.creamDim, fontSize:12, fontWeight:700, cursor:'pointer',
                    fontFamily:'Outfit,sans-serif',
                  }}>
                    Mostrando {tope} de {filtered.length} · ver 200 más
                  </button>
                )}
              </>)}
            </div>

            <div style={{ padding:'7px 14px', borderTop:`1px solid ${C.border}`, display:'flex', justifyContent:'space-between', alignItems:'center', flexShrink:0 }}>
              {/* ⚠️ La pausa NO puede ser silenciosa. Una pantalla en estado
                  degradado sin aviso ya costó 3 mensajes perdidos cuando no se
                  avisaba que faltaba la sesión. Cualquier gesto reanuda, así
                  que esto es informativo — pero sin ello, una pantalla que dejó
                  de actualizarse se ve idéntica a una al día. */}
              {pausado ? (
                <span style={{
                  fontSize:11, fontWeight:600, cursor:'pointer',
                  color: novedadEnPausa ? '#f0b429' : '#b98f4a',
                }}>
                  {novedadEnPausa
                    ? '🔔 Llegaron mensajes — toca para volver'
                    : '⏸ En pausa por inactividad — toca para reanudar'}
                </span>
              ) : (
                <span style={{ fontSize:11, color:C.creamMuted }}>{lastSync?'Sync '+lastSync.toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—'}</span>
              )}
              <button onClick={() => window.location.reload()} style={{ background:`rgba(244,241,236,.06)`, border:`1px solid rgba(244,241,236,.15)`, color:C.cream, borderRadius:7, width:30, height:30, cursor:'pointer', fontSize:15, display:'flex', alignItems:'center', justifyContent:'center' }}>↻</button>
            </div>
          </div>

          {/* ══════ CHAT ══════ */}
          {activeConv ? (
            /* Todo el chat es zona de soltar, no solo la caja de escribir: la mano
               suelta la foto donde está mirando, que es la conversación. El
               `position:relative` es para la capa de "suelta acá" de abajo. */
            <div className="chat-col" style={{ position:'relative' }}
              onDragOver={alArrastrarEncima} onDragLeave={alSalirArrastrando} onDrop={alSoltar}>
              {soltarAqui && (
                <div style={{
                  position:'absolute', inset:0, zIndex:50, pointerEvents:'none',
                  background:'rgba(10,10,10,.88)', border:`2px dashed ${C.cream}`, borderRadius:12,
                  display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:10,
                }}>
                  <div style={{ fontSize:44 }}>📥</div>
                  <div style={{ color:C.cream, fontWeight:800, fontSize:15 }}>Suelta la foto acá</div>
                  <div style={{ color:C.creamDim, fontSize:12 }}>imágenes o un video · también funciona Ctrl+V</div>
                </div>
              )}
              {/* Header chat */}
              <div className="chat-header" style={{ padding:'8px 10px', background:C.surface, borderBottom:`1px solid ${C.border}`, display:'flex', alignItems:'center', flexWrap:'wrap', flexShrink:0, gap:6 }}>
                <div className="chat-header-left" style={{ display:'flex', alignItems:'center', gap:7, minWidth:0, flex:'0 0 auto' }}>
                  <button className="mob-ham" onClick={() => setShowSidebar(s=>!s)} aria-label={totalPendientes ? `Volver a los chats (${totalPendientes} pendientes)` : 'Volver a los chats'} style={{ background:'transparent', border:'none', color:C.cream, cursor:'pointer', padding:'0 4px 0 0', lineHeight:1, flexShrink:0, fontFamily:'inherit' }}>
                    <span aria-hidden="true" style={{ fontSize:28, fontWeight:400, marginTop:-3 }}>‹</span>
                    <span className="vol-txt" style={{ fontSize:14, fontWeight:700 }}>Chats</span>
                    {totalPendientes > 0 && (
                      <span aria-hidden="true" style={{ background:'#ef4444', color:'#fff', borderRadius:10, minWidth:20, height:20, padding:'0 6px', fontSize:12, fontWeight:800, display:'inline-flex', alignItems:'center', justifyContent:'center', boxSizing:'border-box' }}>{totalPendientes > 99 ? '99+' : totalPendientes}</span>
                    )}
                  </button>
                  <Avatar name={displayName(activeConv.telefono)} phone={activeConv.telefono} size={34} />
                  <div style={{ minWidth:0, flex:1 }}>
                    <div style={{ fontWeight:800, color:C.cream, fontSize:13, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', maxWidth:160 }}>{displayName(activeConv.telefono)}</div>
                    <div style={{ fontSize:12, fontWeight:600, color:C.creamDim, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', userSelect:'text' }}>{etiquetaTelefono(activeConv.telefono, contacts[activeConv.telefono]?.username)}</div>
                    {etiquetasDe(activeConv.telefono).length > 0 && (
                      <div onClick={() => setMenuEtiquetas(true)} title="Cambiar etiquetas" style={{ display:'flex', flexWrap:'wrap', gap:4, marginTop:3, cursor:'pointer' }}>
                        {etiquetasDe(activeConv.telefono).map(e => <ChipEtiqueta key={e.id} e={e} chico />)}
                      </div>
                    )}
                  </div>
                  {/* ── 🤖 INTERRUPTOR IA DE ESTE CHAT ──
                      20-nov-2026 (port de MANDI): vivía al FINAL de la tira de acciones.
                      En el celular había que deslizar hasta el fondo y, apagado, casi no
                      se distinguía del fondo. Ahora va pegado al nombre, en compu y
                      celular, con texto que se lee siempre. */}
                  {(() => {
                    const iaOn = getModoIA(activeConv.telefono)
                    return (
                      <button className="ia-toggle" onClick={handleToggleIA} disabled={togglingIA} aria-pressed={iaOn}
                        title={motivoIA ? `${motivoIA.largo} (toca para apagarla en este chat)` : iaOn ? 'La IA está respondiendo este chat — toca para APAGARLA' : 'La IA no responde este chat — toca para PRENDERLA'}
                        style={{ display:'flex', alignItems:'center', gap:6, flexShrink:0, padding:'6px 11px', borderRadius:20, cursor: togglingIA ? 'default' : 'pointer', fontFamily:'inherit', fontWeight:800, fontSize:12, whiteSpace:'nowrap', border:`2px ${motivoIA ? 'dashed' : 'solid'} ${iaOn ? '#f59e0b' : C.creamFaint}`, background: iaOn ? 'rgba(245,158,11,.16)' : 'rgba(244,241,236,.06)', color: iaOn ? '#fbbf24' : C.cream, boxShadow: iaOn ? '0 0 10px rgba(245,158,11,.3)' : 'none', transition:'all .2s', opacity: togglingIA ? .6 : 1, marginLeft:'auto' }}>
                        <span style={{ width:9, height:9, borderRadius:'50%', flexShrink:0, background: iaOn ? '#f59e0b' : C.creamDim, animation: iaOn ? 'pulse 2s infinite' : 'none' }}/>
                        <span>🤖 {togglingIA ? '…' : iaOn ? <>IA <b>PRENDIDA</b>{motivoIA ? ' ⚠️' : ''}</> : <>IA <b>APAGADA</b></>}</span>
                      </button>
                    )
                  })()}
                  {/* ⚡ Respuestas rápidas + pedido (solo celular). Antes era un ⚡ sin
                      nombre al FINAL de la tira que scrollea: había que arrastrar
                      para encontrar la puerta a las respuestas y al pedido. */}
                  <button onClick={() => setShowRight(r=>!r)} className="panel-mob" title="Respuestas rápidas y pedido"
                    style={{ alignItems:'center', gap:5, padding:'8px 12px', borderRadius:20, border:`1px solid ${C.border2}`, background: showRight ? 'rgba(244,241,236,.14)' : C.surface2, color:C.cream, fontSize:12, fontWeight:800, cursor:'pointer', whiteSpace:'nowrap', flexShrink:0, fontFamily:'inherit' }}>
                    ⚡ Panel
                  </button>
                </div>
                <div className="chat-actions" style={{ display:'flex', alignItems:'center', gap:4, flexWrap:'wrap', flex:1, justifyContent:'flex-end' }}>
                  {/* Refrescar, SOLO en movil. El boton de siempre vive al fondo
                      del sidebar, que aca es un cajon oculto: dentro de un chat
                      no se veia y tocaba cerrar y reabrir la app. Va PRIMERO
                      porque esta tira scrollea en horizontal. */}
                  <button className="mob-refresh" onClick={manualRefresh} disabled={refrescando}
                    title="Refrescar" aria-label="Refrescar" style={{
                      padding:'4px 8px', flexShrink:0, borderRadius:7,
                      background: C.surface2, border: `1px solid ${C.border2}`,
                      color: C.cream, fontSize:14, cursor: refrescando ? 'default' : 'pointer',
                      fontFamily:'inherit', alignItems:'center', justifyContent:'center',
                      opacity: refrescando ? .5 : 1,
                      animation: refrescando ? 'spin .8s linear infinite' : 'none',
                    }}>&#8635;</button>
                  {/* ── Bandeja: de quién es el turno ── */}
                  {BANDEJAS.map(({ key, icon, label, color }) => (
                    <BotonEje key={key} on={currentStatusView===key} color={color} icon={icon} label={label} title={label}
                      onClick={() => {
                        // Freno: marcar 🟢 a mano con el cliente hablando de último.
                        if (key === 'atendido' && currentStatusView !== 'atendido') {
                          const ultimo = activeConv.msgs[activeConv.msgs.length - 1]
                          if (necesitaConfirmarAtendido(ultimo?.direccion) &&
                              !window.confirm('El cliente escribió de último. ¿Lo contestaste por otro lado?')) return
                        }
                        // ➡️ Atendido desde Pendientes abre el siguiente pendiente
                        // (lib/siguiente-chat.js), calculado ANTES de cambiar el estado.
                        // Con algo escrito en la caja no salta: el borrador no se vacía.
                        const sig = (key === 'atendido' && currentStatusView !== 'atendido' &&
                          filtro.bandeja === 'pendiente' && !isSearching)
                          ? siguienteTrasAtender(filtered, { telefono: activeConv.telefono }, { hayBorrador: !!input.trim() })
                          : null
                        changeStatus(activeConv.telefono, key)
                        if (sig) irAResultadoBusqueda(sig.telefono)
                      }} />
                  ))}
                  <Separador />

                  {/* ── Etapa de la venta: un selector (antes 4 botones) ── */}
                <SelectorEtapa etapas={ETAPAS} actual={datosGestion(activeConv.telefono).etapa || ''}
                  onElegir={(k) => { const ya = datosGestion(activeConv.telefono).etapa || ''; if (k === ya) return; cambiarEtapa(activeConv.telefono, k || ya) }} />
                  <Separador />

                  {/* ── 📌 le debemos · 🤫 sin automáticos · 🏷️ interno ── */}
                  {(() => {
                    const ct = contacts[activeConv.telefono] || {}
                    return (
                      <>
                        <BotonEje on={Boolean(ct.deudaAt)} color={ct.deudaAt ? '#fbbf24' : C.creamDim}
                          icon={ct.deudaPor === 'ia' ? '📌🎧' : '📌'}
                          label={ct.deudaAt ? cortoBoton(ct.deudaNota || 'Le debemos') : 'Le debemos'}
                          title={ct.deudaAt ? `Le debemos: ${ct.deudaNota || 'algo'} — clic cuando cumplas` : 'Anotar algo que le prometiste al cliente'}
                          onClick={() => cambiarDeuda(activeConv.telefono)} />
                        <BotonEje on={Boolean(ct.sinAutomaticos)} color={C.creamDim} icon="🤫" label="Sin automáticos"
                          title={ct.sinAutomaticos ? 'No le llegan mensajes automáticos — clic para permitirlos' : 'Que el sistema no le escriba solo (prometió algo, hay una queja…)'}
                          onClick={() => cambiarSinAutomaticos(activeConv.telefono)} />
                        <BotonEje on={ct.tipoContacto === 'interno'} color={C.creamDim} icon="🏷️" label="Interno"
                          title={ct.tipoContacto === 'interno' ? 'Contacto interno o proveedor — clic para volverlo cliente' : 'Marcar como contacto interno o proveedor'}
                          onClick={() => cambiarTipoContacto(activeConv.telefono)} />
                        <BotonEje on={etiquetasDe(activeConv.telefono).length > 0} color={C.cream} icon="🔖" label="Etiquetas"
                          title="Poner o quitar etiquetas" onClick={() => setMenuEtiquetas(true)} />
                      </>
                    )
                  })()}

                </div>
              </div>

              {/* 🤖⚠️ El chat dice IA PRENDIDA pero otra reja la bloquea (lib/ia-motivo.js) */}
              {motivoIA && (
                <div role="status" style={{ padding:'7px 14px', background:'rgba(245,158,11,.1)', borderBottom:'1px solid rgba(245,158,11,.35)', color:'#fbbf24', fontSize:12, fontWeight:700, display:'flex', alignItems:'center', justifyContent:'center', gap:8, flexWrap:'wrap', textAlign:'center', flexShrink:0 }}>
                  <span>🤖⚠️ {motivoIA.largo}</span>
                </div>
              )}

              {/* Mensajes */}
              <div ref={msgsRef} className="msgs-scroll" onScroll={handleMsgsScroll} style={{ background:`radial-gradient(ellipse at 20% 10%, rgba(244,241,236,.015) 0%, transparent 60%)` }}>
                {/* ⚠️ Que se VEA que está trayendo historial. Sin aviso, subir en
                    un chat largo se siente como que la pantalla se trabó. */}
                {cargandoMas && (
                  <div style={{ textAlign:'center', padding:'10px 0', fontSize:12, color:C.creamMuted }}>
                    Trayendo mensajes anteriores…
                  </div>
                )}
                {(() => {
                  // ❤️ Nuestras reacciones se pegan bajo su mensaje en vez de ir sueltas.
                  const mias = reaccionesNuestras(activeConv.msgs)
                  for (const [k, v] of Object.entries(reaccionLocal)) mias.set(k, v)
                  // …y las del CLIENTE, bajo nuestro mensaje (antes: línea suelta).
                  const suyas = reaccionesDelCliente(activeConv.msgs)
                  const ids = new Set(activeConv.msgs.map(m => String(m.id)))
                  const visibles = activeConv.msgs.filter(m => seMuestraComoBurbuja(m, ids))
                  // 🗓️ Meses viejos plegados (lib/meses-chat.js): los últimos 30 días
                  // siempre abiertos, lo demás detrás de una línea que se abre con un clic.
                  const tramos = tramosPorMes(visibles, m => _parseDate(m.timestamp))
                  const claveChat = `${activeConv.telefono}|${getCanalActivo() || ''}`
                  const abierto = (t) => t.siempreAbierto || !!mesesAbiertos[`${claveChat}|${t.clave}`]
                  primerMesPlegadoRef.current = !!tramos[0] && !abierto(tramos[0])
                  return tramos.map((t) => {
                  const estaAbierto = abierto(t)
                  return (
                    <div key={t.clave || 'sin-fecha'}>
                      {!t.siempreAbierto && (
                        <div style={{ display:'flex', alignItems:'center', gap:10, margin:'14px 0 8px' }}>
                          <div style={{ flex:1, height:1, background:C.border2 }} />
                          <button onClick={() => alternarMes(`${claveChat}|${t.clave}`)}
                            style={{ background:C.surface2, border:`1px solid ${C.border2}`, color:C.cream, borderRadius:20, padding:'4px 14px', fontSize:12, fontWeight:700, cursor:'pointer', fontFamily:'inherit' }}>
                            {estaAbierto ? '▴ Ocultar' : '▾ Mostrar'} {t.nombre} · {t.msgs.length} {t.msgs.length === 1 ? 'mensaje' : 'mensajes'}
                          </button>
                          <div style={{ flex:1, height:1, background:C.border2 }} />
                        </div>
                      )}
                      {estaAbierto && t.msgs.map((msg, idx) => {
                  const showDate = idx===0 || _parseDate(msg.timestamp).toDateString() !== _parseDate(t.msgs[idx-1].timestamp).toDateString()
                  return (
                    <div key={msg.id} data-salto={claveSalto(msg.id)}>
                      {showDate && (
                        <div style={{ display:'flex', justifyContent:'center', margin:'12px 0 8px' }}>
                          <span style={{ background:`rgba(244,241,236,.04)`, borderRadius:20, padding:'3px 14px', fontSize:12, color:C.creamMuted }}>{fmtDate(msg.timestamp)}</span>
                        </div>
                      )}
                      <MessageBubble msg={msg} allMsgs={activeConv.msgs}
                        onResponder={(m) => ultimasRef.current.responderA(m)}
                        onAbrirChat={(...a) => ultimasRef.current.openConv(...a)}
                        onReenviar={(m) => ultimasRef.current.setReenviando(m)}
                        reaccion={mias.get(String(msg.id)) || ''}
                        reaccionCliente={suyas.get(String(msg.id)) || ''}
                        onReaccionar={windowOpen && puedeReaccionar(msg) ? (emoji) => ultimasRef.current.reaccionar(msg, emoji) : null}
                        onIrACita={(id) => ultimasRef.current.irACita(id)}
                        onCrearPedido={(datos) => ultimasRef.current.crearPedidoDesde(datos)}
                        onUsarFoto={(destino, url) => ultimasRef.current.usarFotoEnPedido(destino, url)}
                        onAbrirContacto={(tel, nombre) => ultimasRef.current.abrirContactoCompartido(tel, nombre)} />
                    </div>
                  )
                      })}
                    </div>
                  )
                })
                })()}
                {/* UN solo aviso de envío en el chat. Mientras sale la hoja del
                    pedido, el «Enviando…» genérico se esconde: con las dos burbujas
                    titilando parecía que salían dos fotos (23-nov-2026). */}
                {enFila > 0 && !hojaAqui && (
                  <div style={{ display:'flex', justifyContent:'flex-end', marginBottom:4 }}>
                    <div style={{ background:C.surface2, borderRadius:'18px 18px 4px 18px', padding:'9px 14px', border:`1px solid ${C.border2}` }}>
                      <span style={{ color:C.creamDim, fontSize:12, animation:'blink 1s infinite' }}>
                        {enFila > 1 ? `Enviando… (${enFila} en fila)` : 'Enviando…'}
                      </span>
                    </div>
                  </div>
                )}
                {/* 📤 Enviar del historial: la hoja tarda unos segundos (el CRM la
                    arma en un iframe escondido). Se avisa ACÁ, en el chat, que es
                    donde se mira. En VERDE a pedido de Rodrigo: es "en proceso". */}
                {hojaAqui && (
                  <div style={{ display:'flex', justifyContent:'flex-end', marginBottom:4 }} role="status" aria-live="polite">
                    <div style={{ background: hojaAqui.estado === 'error' ? 'rgba(248,113,113,.12)' : hojaAqui.estado === 'duda' ? 'rgba(245,158,11,.12)' : 'rgba(37,211,102,.12)', borderRadius:'18px 18px 4px 18px', padding:'9px 14px', border:`1px solid ${hojaAqui.estado === 'error' ? 'rgba(248,113,113,.45)' : hojaAqui.estado === 'duda' ? 'rgba(245,158,11,.45)' : 'rgba(37,211,102,.45)'}`, maxWidth:'85%' }}>
                      <span style={{ color: hojaAqui.estado === 'error' ? '#f87171' : hojaAqui.estado === 'duda' ? '#fbbf24' : '#25d366', fontSize:12, fontWeight:800, letterSpacing:'.04em', animation: hojaAqui.estado === 'enviando' ? 'blink 1s infinite' : 'none' }}>
                        {hojaAqui.estado === 'ok'
                          ? `✅ FOTO DEL PEDIDO ${hojaAqui.id} ENVIADA`
                          : hojaAqui.estado === 'duda'
                            ? `⚠️ La foto del pedido ${hojaAqui.id} ${hojaAqui.msg}`
                          : hojaAqui.estado === 'error'
                            ? `❌ NO se envió la foto del pedido ${hojaAqui.id}: ${hojaAqui.msg || 'error desconocido'}`
                            : `📤 ENVIANDO FOTO DEL PEDIDO ${hojaAqui.id}…${enFila > 1 ? ` (+${enFila - 1} en fila)` : ''}`}
                      </span>
                    </div>
                  </div>
                )}
                <Toast result={toast} />                <div ref={endRef} />
              </div>

              {/* Input bar */}
              <div className="input-bar" style={{ position:'relative' }}>
                {enPauta && (
                  <div title="El cliente llegó de un anuncio: Meta deja escribirle texto libre y gratis hasta que vence esta ventana, aunque ya pasaron 24 h."
                    style={{ marginBottom:8, padding:'6px 12px', background:'rgba(244,241,236,.05)', border:'1px solid rgba(244,241,236,.15)', borderRadius:8, fontSize:12, color:C.cream, textAlign:'center' }}>
                    🎯 Ventana de pauta — puedes escribirle gratis hasta el <b>{etiquetaVencePauta(activeConv?.pautaVenceEn)}</b>
                  </div>
                )}
                {/* Con CUALQUIER mensaje, no solo uno del cliente: el chat que crea
                    el CRM por un pedido web sin pagar nace sin ningún entrante, y
                    justo ahí la plantilla es la única forma de escribirle. */}
                {!windowOpen && activeConv?.msgs?.length > 0 && (
                  <div style={{ marginBottom:8, padding:'7px 12px', background:'rgba(245,158,11,.08)', border:'1px solid rgba(245,158,11,.2)', borderRadius:8, fontSize:12, color:'#fbbf24', display:'flex', alignItems:'center', justifyContent:'center', gap:10, flexWrap:'wrap' }}>
                    <span>⚠️ Ventana de 24h cerrada — solo plantilla</span>
                    <button onClick={() => setShowTplModal(true)} style={{ background:C.cream, border:'none', color:C.bg, fontWeight:800, fontSize:12, padding:'4px 12px', borderRadius:7, cursor:'pointer', fontFamily:'inherit' }}>📋 Enviar plantilla</button>
                  </div>
                )}
                {/* Aviso de los adjuntos: lo que se pegó no servía, o ya no cabe
                    más. Va acá arriba, pegado a la caja, porque es la respuesta a
                    un Ctrl+V que si no se queda mudo. */}
                {avisoAdjunto && (
                  <div style={{ marginBottom:8, padding:'7px 12px', background:'rgba(245,158,11,.08)', border:'1px solid rgba(245,158,11,.25)', borderRadius:8, fontSize:12, color:'#fbbf24', display:'flex', alignItems:'center', gap:8 }}>
                    <span style={{ flex:1 }}>{avisoAdjunto}</span>
                    <button aria-label="Cerrar" onClick={() => avisarAdjunto('')} title="Cerrar"
                      style={{ background:'transparent', border:'none', color:'#a16207', fontSize:13, cursor:'pointer', lineHeight:1, flexShrink:0 }}>✕</button>
                  </div>
                )}
                {imgFiles.length > 0 && (
                  <div style={{ marginBottom:8, padding:'8px 12px', background:C.surface2, border:`1px solid ${C.border}`, borderRadius:12 }}>
                    {/* Grid de previews */}
                    <div style={{ display:'flex', gap:6, flexWrap:'wrap', marginBottom:8 }}>
                      {imgFiles.map((item, i) => (
                        <div key={i} style={{ position:'relative' }}>
                          {isAudio
                            // El audio no tiene miniatura. Sin esta rama saldría un
                            // `<img src="">` con el icono de imagen rota, que se lee
                            // como "algo falló" cuando está todo bien.
                            ? <div style={{ width:44, height:44, borderRadius:8, background:'#132437', border:'1px solid #1e3a52', display:'flex', alignItems:'center', justifyContent:'center', fontSize:20 }}>🎤</div>
                            : isDoc
                            // Un documento tampoco tiene miniatura, por lo mismo.
                            ? <div style={{ width:44, height:44, borderRadius:8, background:'#132437', border:'1px solid #1e3a52', display:'flex', alignItems:'center', justifyContent:'center', fontSize:20 }}>📄</div>
                            : isVideo
                            ? <video src={item.preview} style={{ width:64, height:44, borderRadius:8, objectFit:'cover' }} muted />
                            : <img src={item.preview} style={{ width:44, height:44, borderRadius:8, objectFit:'cover' }} alt={`preview-${i}`} />
                          }
                          {/* Indicador de enviada */}
                          {imgUploading && imgProgress > i && (
                            <div style={{ position:'absolute', inset:0, background:'rgba(0,0,0,.5)', borderRadius:8, display:'flex', alignItems:'center', justifyContent:'center', fontSize:14 }}>✓</div>
                          )}
                          {/* Botón eliminar individual */}
                          {!imgUploading && !imgResult && (
                            <button onClick={() => setImgFiles(prev => prev.filter((_,j) => j!==i))}
                              style={{ position:'absolute', top:-4, right:-4, width:16, height:16, borderRadius:'50%', background:'#f87171', border:'none', color:'#fff', fontSize:11, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', lineHeight:1 }}>✕</button>
                          )}
                        </div>
                      ))}
                    </div>
                    <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between' }}>
                      <span style={{ fontSize:11, color:C.creamMuted }}>
                        {imgUploading
                          ? `Enviando ${imgProgress}/${imgFiles.length}...`
                          : imgResult
                            ? imgResult.ok ? (isAudio ? '✓ nota de voz enviada' : isDoc ? '✓ documento enviado' : isVideo ? '✓ video enviado' : `✓ ${imgFiles.length} enviada${imgFiles.length>1?'s':''}`) : `✗ ${imgResult.error || 'Error al enviar'}`
                            : isAudio ? `🎤 ${imgFiles[0]?.file?.name || 'audio'}${avisoAudio ? ' — ' + avisoAudio : ''}`
                            // Se avisa que el texto viaja PEGADO al archivo. Sin el aviso, el
                            // vendedor no sabe si tiene que mandarlo aparte.
                            : isDoc ? `📄 ${imgFiles[0]?.file?.name || 'documento'} — lo que escribas va con el archivo`
                            : isVideo ? '1 video seleccionado' : `${imgFiles.length} foto${imgFiles.length>1?'s':''} seleccionada${imgFiles.length>1?'s':''}`
                        }
                      </span>
                      {!imgResult && (
                        <div style={{ display:'flex', gap:5 }}>
                          <button onClick={handleSendImage} disabled={imgUploading||!windowOpen}
                            style={{ padding:'5px 10px', background:imgUploading?C.surface2:C.cream, border:'none', borderRadius:7, color:imgUploading?C.creamMuted:C.bg, fontSize:12, fontWeight:700, cursor:imgUploading?'default':'pointer', fontFamily:'inherit' }}>
                            {imgUploading?'⏳':'📤 Enviar'}
                          </button>
                          <button onClick={cancelImage} style={{ padding:'5px 8px', background:'transparent', border:`1px solid ${C.border2}`, borderRadius:7, color:C.creamMuted, fontSize:12, cursor:'pointer', fontFamily:'inherit' }}>✕</button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div style={{ display:'flex', gap:8, alignItems:'flex-end' }}>
                  {/* Sin `accept`: desde que se pueden mandar documentos no hay tipo prohibido,
                    y una lista aca volveria a esconder archivos — el dialogo del sistema
                    los ocultaria y pareceria que el archivo "no se puede". decidirAdjuntos
                    decide que hacer con lo que entre. */}
                <input ref={fileRef} type="file" multiple style={{ display:'none' }} onChange={handleFileSelect} />

                  {showEmoji && <EmojiPicker onSelect={(emoji) => setInput(prev => prev + emoji)} onClose={() => setShowEmoji(false)} />}

                  {showBtnPanel && (
                    <div style={{ position:'absolute', bottom:'100%', left:16, right:16, marginBottom:8, padding:'10px 12px', background:C.surface2, border:`1px solid rgba(244,241,236,.2)`, borderRadius:12, zIndex:50 }}>
                      <div style={{ fontSize:11, color:C.cream, fontWeight:700, marginBottom:7, letterSpacing:'.06em' }}>🔘 BOTONES INTERACTIVOS</div>
                      {btnTexts.map((txt,i) => (
                        <div key={i} style={{ display:'flex', alignItems:'center', gap:6, marginBottom:5 }}>
                          <span style={{ fontSize:11, color:C.creamMuted, width:12, flexShrink:0 }}>{i+1}.</span>
                          <input value={txt} onChange={e => setBtnTexts(prev=>prev.map((v,j)=>j===i?e.target.value:v))} placeholder={`Botón ${i+1}`} maxLength={20}
                            style={{ flex:1, background:C.bg, border:`1px solid ${C.border}`, borderRadius:7, padding:'6px 9px', color:C.cream, fontSize:12, outline:'none', fontFamily:'inherit' }}
                            onFocus={e=>e.target.style.borderColor=C.cream} onBlur={e=>e.target.style.borderColor=C.border} />
                        </div>
                      ))}
                      {btnTexts.some(t=>t.trim()) && !input.trim() ? (
                        <div style={{ marginTop:5, padding:'5px 9px', background:'rgba(245,158,11,.14)', border:'1px solid rgba(245,158,11,.35)', borderRadius:7, fontSize:11, color:'#f59e0b', fontWeight:600 }}>
                          ⚠️ Falta escribir el mensaje (va arriba de los botones) — luego dale a ➤
                        </div>
                      ) : (
                        <div style={{ fontSize:11, color:C.creamMuted, marginTop:3 }}>Escribe el mensaje abajo y dale a enviar · Máx 3 botones</div>
                      )}
                    </div>
                  )}

                  <div style={{ flex:1, background:C.surface2, border:`1px solid ${C.border}`, borderRadius:13, padding:'9px 13px', position:'relative' }}>
                    {/* Barra de cita: qué mensaje se está respondiendo. Con ✕ para soltarlo. */}
                    {citando && (
                      <div style={{
                        display:'flex', alignItems:'center', gap:8, marginBottom:8,
                        borderLeft:'3px solid #f59e0b', background:'rgba(0,0,0,.3)',
                        borderRadius:'0 8px 8px 0', padding:'5px 10px',
                      }}>
                        <div style={{ flex:1, minWidth:0 }}>
                          <div style={{ fontSize:11, fontWeight:700, color:'#f59e0b' }}>
                            Respondiendo a {citando.direccion === 'SALIENTE' ? 'ti' : (activeConv?.nombre || citando.telefono)}
                          </div>
                          <div style={{ fontSize:12, color:C.creamDim, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                            {citando.mensaje || `[${citando.tipo || 'archivo'}]`}
                          </div>
                        </div>
                        <button aria-label="Quitar la cita" onClick={() => setCitando(null)} title="Quitar la cita"
                          style={{ background:'transparent', border:'none', color:C.creamMuted, fontSize:15, cursor:'pointer', lineHeight:1, flexShrink:0 }}>✕</button>
                      </div>
                    )}
                    <textarea ref={taRef} value={input} onChange={e => setInput(e.target.value)} onKeyDown={handleKey}
                      onPaste={handlePaste}
                      placeholder={getModoIA(activeConv?.telefono) && !motivoIA ? '🤖 IA respondiendo automáticamente…' : esCelular ? 'Escribe un mensaje…' : 'Escribe un mensaje… (Ctrl+Enter para enviar)'}
                      rows={2}
                      style={{ width:'100%', background:'transparent', border:'none', outline:'none', color:C.cream, fontSize:14, resize:'none', lineHeight:1.5, minHeight:44, maxHeight:120, overflowY:'auto' }} />
                  </div>

                  <div style={{ display:'flex', flexDirection:'column', gap:4, flexShrink:0 }}>
                    {(() => {
                      // UN SOLO botón: manda CON botones si el panel tiene botones; si no, solo texto.
                      const conBotones = showBtnPanel && btnTexts.some(t => t.trim())
                      // Ya NO se bloquea por tener envíos en curso: lo que se escriba
                      // ahora entra a la fila y sale después, en orden.
                      const busy = sendingBtns
                      const activo = !!input.trim() && windowOpen && !busy
                      return (
                        <button
                          onClick={() => { if (conBotones) handleSendButtons(); else handleSend() }}
                          disabled={!activo}
                          title={conBotones ? 'Enviar con botones' : 'Enviar'}
                          style={{ width:42, height:42, flexShrink:0, border:'none', borderRadius:11, cursor: activo ? 'pointer' : 'default', fontSize: conBotones ? 15 : 17, display:'flex', alignItems:'center', justifyContent:'center', transition:'all .2s',
                            background: activo ? (conBotones ? '#f59e0b' : C.cream) : C.surface2,
                            color: activo ? (conBotones ? '#fff' : C.bg) : C.creamMuted,
                            boxShadow: activo ? (conBotones ? '0 4px 14px rgba(245,158,11,.3)' : `0 4px 14px rgba(244,241,236,.2)`) : 'none' }}>
                          {busy ? '⏳' : (conBotones ? '🔘' : '➤')}
                        </button>
                      )
                    })()}
                  </div>
                </div>

                {/* Fila de herramientas, DEBAJO de la caja y pegada a la izquierda.
                    Antes iban al costado izquierdo del cuadro de texto y le comían
                    ancho justo donde se escribe. El ➤ de enviar NO baja acá: se
                    queda al costado derecho de la caja, que es donde la mano lo
                    busca. Igual que en WA INBOX V2. */}
                <div style={{ display:'flex', gap:8, alignItems:'center', marginTop:8, flexWrap:'wrap' }}>
                  <button onClick={() => fileRef.current?.click()} title="Adjuntar imagen o video — también puedes pegar con Ctrl+V o arrastrar la foto al chat"
                    style={{ width:42, height:42, flexShrink:0, background:imgFiles.length?`rgba(244,241,236,.1)`:C.surface2, border:`1px solid ${imgFiles.length?'rgba(244,241,236,.3)':C.border}`, borderRadius:11, cursor:'pointer', fontSize:17, display:'flex', alignItems:'center', justifyContent:'center', color:imgFiles.length?C.cream:C.creamDim, transition:'all .15s', position:'relative' }}>
                    📎
                    {imgFiles.length > 0 && <span style={{ position:'absolute', top:-4, right:-4, width:16, height:16, borderRadius:'50%', background:C.cream, color:C.bg, fontSize:11, fontWeight:900, display:'flex', alignItems:'center', justifyContent:'center' }}>{imgFiles.length}</span>}
                  </button>
                  <button aria-label="Enviar productos del catálogo (carrusel)" onClick={() => setShowCarrusel(true)} title="Enviar productos del catálogo (carrusel)"
                    style={{ width:42, height:42, flexShrink:0, background:C.surface2, border:`1px solid ${C.border}`, borderRadius:11, cursor:'pointer', fontSize:17, display:'flex', alignItems:'center', justifyContent:'center', color:C.creamDim, transition:'all .15s' }}>🛍️</button>
                  <button aria-label="Botones interactivos" onClick={() => setShowBtnPanel(p=>!p)} title="Botones interactivos"
                    style={{ width:42, height:42, flexShrink:0, background:showBtnPanel?`rgba(244,241,236,.1)`:C.surface2, border:`1px solid ${showBtnPanel?'rgba(244,241,236,.3)':C.border}`, borderRadius:11, cursor:'pointer', fontSize:16, display:'flex', alignItems:'center', justifyContent:'center', color:showBtnPanel?C.cream:C.creamDim, transition:'all .15s' }}>🔘</button>
                  <button aria-label="Emojis" onClick={() => { setShowEmoji(p=>!p); setShowBtnPanel(false) }} title="Emojis"
                    style={{ width:42, height:42, flexShrink:0, background:showEmoji?`rgba(244,241,236,.1)`:C.surface2, border:`1px solid ${showEmoji?'rgba(244,241,236,.3)':C.border}`, borderRadius:11, cursor:'pointer', fontSize:20, display:'flex', alignItems:'center', justifyContent:'center', transition:'all .15s' }}>😊</button>
                </div>
              </div>
            </div>
          ) : (
            <div style={{ flex:1, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:16, position:'relative' }}>
              <div style={{ fontSize:52, opacity:.05 }}>💬</div>
              <p className="vacio-pc" style={{ color:C.creamMuted, fontSize:13, fontWeight:700 }}>{loading?'Cargando…':'Selecciona una conversación'}</p>
              {/* En el celular: botón grande al centro en vez de un ☰ chico en la esquina. */}
              <button className="mob-ham" onClick={() => setShowSidebar(true)} style={{ background:C.cream, border:'none', color:C.bg, borderRadius:12, minHeight:48, padding:'0 22px', cursor:'pointer', fontSize:15, fontWeight:800, fontFamily:'inherit', alignItems:'center', justifyContent:'center', gap:8 }}>
                {loading ? 'Cargando…' : (totalPendientes > 0 ? `Ver chats (${totalPendientes} pendiente${totalPendientes === 1 ? '' : 's'})` : 'Ver chats')}
              </button>
            </div>
          )}

          {/* RIGHT PANEL desktop — redimensionable */}
          {activeConv && (
            <div className="desktop-right" style={{ width: rightWidth, flexShrink:0, display:'flex', position:'relative' }}>
              {/* Asa de arrastre para ensanchar/adelgazar */}
              <div
                onMouseDown={startResize}
                onTouchStart={startResize}
                title="Arrastra para ajustar el ancho"
                style={{ width:6, flexShrink:0, cursor:'col-resize', background:C.border, borderLeft:`1px solid ${C.border2}`, transition:'background .15s', touchAction:'none' }}
                onMouseEnter={e => e.currentTarget.style.background = C.cream}
                onMouseLeave={e => e.currentTarget.style.background = C.border}
              />
              <div className="right-col" style={{ width:'auto', flex:1, borderLeft:'none' }}>
                <RightPanel activeConv={activeConv} contactInfo={currentContact} onQuickReply={handleQuickReply} onSendText={handleSendText} onSendImage={handleSendAIImage} onSendProducto={handleSendProducto} onUpdateContact={handleUpdateContact} windowOpen={windowOpen} ventanaPautaHasta={enPauta ? activeConv?.pautaVenceEn : null} prefillPedido={prefillPedido} fotoPedido={fotoPedido} onPedidoManual={alPedidoManualEscritorio} onVerPedido={alVerPedidoEscritorio} onEnviarHojaPedido={handleEnviarHojaPedido} onEnviandoHoja={avisarHoja} />
              </div>
            </div>
          )}
          {showRight && activeConv && (
            <div className={`right-col${crmEnCajon ? ' crm-abierto' : ''}`}>
              <div style={{ display:'flex', justifyContent:'flex-end', padding:'10px 10px 0' }}>
                <button onClick={cerrarCajonDerecho} style={{ background:'transparent', border:'none', color:C.creamMuted, cursor:'pointer', fontSize:17 }}>✕</button>
              </div>
              <RightPanel activeConv={activeConv} contactInfo={currentContact} onQuickReply={handleQuickReply} onSendText={handleSendText} onSendImage={handleSendAIImage} onSendProducto={handleSendProducto} onUpdateContact={handleUpdateContact} windowOpen={windowOpen} ventanaPautaHasta={enPauta ? activeConv?.pautaVenceEn : null} prefillPedido={prefillPedido} fotoPedido={fotoPedido} onPedidoManual={alPedidoManualCajon} onVerPedido={alVerPedidoCajon} onEnviarHojaPedido={handleEnviarHojaPedido} onEnviandoHoja={avisarHoja} />
            </div>
          )}

        </div>{/* fin app-shell */}

        {/* ══════ CONTACTOS ══════ */}
        {vista === 'CONTACTOS' && (
          <div style={{ flex:1, minHeight:0, display:'flex', overflow:'hidden' }}>
            <ContactosMemo active={vista==='CONTACTOS'} onOpenChat={abrirDesdeContactos} />
          </div>
        )}
        {/* ══════ AUTOMATIZACIONES ══════ */}
        {vista === 'AUTO' && (
          <div style={{ flex:1, minHeight:0, display:'flex', overflow:'hidden' }}>
            <AutomatizacionesMemo active={vista==='AUTO'} />
          </div>
        )}
        {/* ══════ INDI ══════ — lo que sabe Indi, historial y chat de prueba */}
        {vista === 'INDI' && (
          <div style={{ flex:1, minHeight:0, display:'flex', overflow:'hidden' }}>
            <IndiMemo active={vista==='INDI'} />
          </div>
        )}
        {/* ══════ CONSULTAS ══════ — montada siempre: cuenta para la pestaña */}
        <div style={{ flex:1, minHeight:0, display: vista === 'CONSULTAS' ? 'flex' : 'none', overflow:'hidden' }}>
          <PendientesMandiMemo active={vista === 'CONSULTAS'} onCuantas={setConsultas} />
        </div>
        {/* ══════ FLUJOS ══════ — el lienzo de nodos (ver flujosVisitado) */}
        <div style={{ flex:1, minHeight:0, display: vista === 'FLUJOS' ? 'flex' : 'none', overflow:'hidden' }}>
          {flujosVisitado && <FlujosMemo active={vista === 'FLUJOS'} />}
        </div>
      </div>

      {/* ══════ REENVIAR A OTRO CHAT ══════
          Meta no tiene "reenviar": esto manda el MISMO contenido a otra
          conversación, como mensaje nuevo. El canal sale del chat DESTINO. */}
      {reenviando && (
        <div onClick={() => setReenviando(null)} style={{
          position:'fixed', inset:0, zIndex:80, background:'rgba(0,0,0,.6)',
          display:'flex', alignItems:'center', justifyContent:'center', padding:16,
        }}>
          <div onClick={(e) => e.stopPropagation()} style={{
            width:'min(420px, 96vw)', maxHeight:'80vh', display:'flex', flexDirection:'column',
            background:'#111111', border:`1px solid ${C.border}`, borderRadius:14, overflow:'hidden',
          }}>
            <div style={{ padding:'12px 14px', borderBottom:`1px solid ${C.border}` }}>
              <div style={{ fontSize:13, fontWeight:800, color:C.cream }}>↪ Reenviar a otro chat</div>
              <div style={{ fontSize:12, color:'#94a3b8', marginTop:3, wordBreak:'break-word' }}>{resumenDeReenvio(reenviando)}</div>
            </div>
            <div style={{ padding:10, borderBottom:`1px solid ${C.border}` }}>
              <input autoFocus value={buscaReenvio} onChange={(e) => setBuscaReenvio(e.target.value)}
                placeholder="Buscar nombre o número…"
                style={{ width:'100%', padding:'8px 10px', borderRadius:9, border:`1px solid ${C.border}`,
                  background:'rgba(0,0,0,.25)', color:C.cream, fontSize:12, outline:'none', fontFamily:'inherit' }} />
            </div>
            <div style={{ overflowY:'auto', padding:8 }}>
              {destinosReenvio.length === 0 && (
                <div style={{ padding:12, fontSize:12, color:'#94a3b8' }}>No hay chats que coincidan.</div>
              )}
              {destinosReenvio.slice(0, 60).map((d) => (
                <button key={`${d.telefono}|${d.phoneId}`} disabled={!d.puede || reenviandoAhora}
                  onClick={() => confirmarReenvio(d)}
                  title={d.puede ? 'Reenviar a este chat' : d.motivo}
                  style={{
                    width:'100%', textAlign:'left', display:'block', marginBottom:6, padding:'9px 11px', borderRadius:10,
                    background: d.puede ? 'rgba(255,255,255,.04)' : 'transparent',
                    border:`1px solid ${C.border}`, color: d.puede ? C.cream : '#64748b',
                    cursor: d.puede && !reenviandoAhora ? 'pointer' : 'not-allowed', fontFamily:'inherit', fontSize:12, fontWeight:700,
                  }}>
                  <span>{d.nombre}</span>
                  <span style={{ display:'block', fontSize:11, fontWeight:600, color:'#64748b', marginTop:2 }}>
                    {d.puede ? d.telefono : `${d.telefono} · ${d.motivo}`}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Modal de plantilla desde el chat (ventana de 24h cerrada) */}
      {showTplModal && activeConv && (
        <PlantillaModal
          telefono={activeConv.telefono}
          nombre={activeConv.nombre}
          onClose={() => setShowTplModal(false)}
          flash={(m) => { setTplToast(m); setTimeout(() => setTplToast(null), 3000) }}
          onCarrusel={() => setShowCarrusel(true)}
        />
      )}
      {showCarrusel && activeConv && (
        <CarruselModal nombreCliente={displayName(activeConv.telefono)} onEnviar={handleSendCarrusel}
          ventanaCerrada={!windowOpen} canal={canalCarrusel()} onCerrar={() => setShowCarrusel(false)} />
      )}
      {menuEtiquetas && activeConv && (
        <MenuEtiquetas etiquetas={etiquetas} puestas={etiquetasChat[activeConv.telefono] || []}
          ocupado={etiquetaOcupada}
          onAlternar={(e, poner) => alternarEtiqueta(activeConv.telefono, e, poner)}
          onAdministrar={() => { setMenuEtiquetas(false); setAdminEtiquetas(true) }}
          onCerrar={() => setMenuEtiquetas(false)} />
      )}
      {adminEtiquetas && (
        <AdminEtiquetas etiquetas={etiquetas} onCrear={crearEtiqueta} onEditar={editarEtiqueta}
          onCerrar={() => setAdminEtiquetas(false)} />
      )}
      {/* 👤 Contacto compartido con un número que todavía no tiene chat: plantilla */}
      {plantillaContacto && (
        <PlantillaModal
          telefono={plantillaContacto.telefono}
          nombre={plantillaContacto.nombre}
          onClose={() => setPlantillaContacto(null)}
          flash={(m) => { setTplToast(m); setTimeout(() => setTplToast(null), 3000) }}
        />
      )}
      {tplToast && (
        <div style={{ position:'fixed', bottom:24, left:'50%', transform:'translateX(-50%)', background:C.surface2, border:`1px solid ${C.border2}`, color:C.cream, padding:'10px 18px', borderRadius:10, fontSize:13, fontWeight:700, zIndex:600, boxShadow:'0 8px 30px rgba(0,0,0,.6)', maxWidth:'86vw', textAlign:'center' }}>{tplToast}</div>
      )}
    </>
  )
}
