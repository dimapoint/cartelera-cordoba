import { sumarDias } from "../../src/fechas"
import type { FuncionCruda, ResultadoFuente } from "../../src/tipos"
import { esperar, leerJsonDe, traerTexto, type Traer } from "../http"
import { normalizarClave } from "../texto"

// Las Tipas dejó Cinexo en diciembre de 2026 y vende desde su propio sitio, una SPA que lee esta API.
const SITIO = "https://lastipascinemas.com.ar"
const API = "https://api.lastipascinemas.com.ar/api/v1"
// La cadena tiene otros complejos (Rafaela, Rosario, Paraná...): el de Córdoba se busca por nombre, no por id.
const COMPLEJO = "CINE LAS TIPAS CORDOBA"
// Sin este encabezado la API responde 400 ("El encabezado 'x-client-platform' es obligatorio"). El sitio lo publica
// en su bundle y se lee de ahí en cada corrida, por si cambia con un deploy; este es el último valor visto.
export const PLATAFORMA_CONOCIDA = "web_b8f7e6b6d890f63d"

export type EntornoLasTipas = { traer: Traer; pausa: number }
const ENTORNO: EntornoLasTipas = { traer: traerTexto, pausa: 300 }

type Modo = { name: string; formats: { short_name: string; kind: string }[] }
export type HorarioLasTipas = {
  id: number
  show_date: string // día calendario del inicio
  start_time: string // HH:MM:SS, hora de Córdoba (starts_at trae la misma hora con una "Z" falsa)
  showtime_display_date: string // día de cine: la trasnoche figura bajo el día anterior
  is_active: boolean
  is_late_night: boolean // función tardía: la trasnoche y también las de las 23:00
  movie_duration?: number
  movie?: { id: number; title: string }
  functionModes: Modo[]
  language: { short_name: string }
  cinemaRoom: { name: string; cinemaBranch: { id: number } }
}
export type PeliculaLasTipas = { movie: { id: number; title: string; slug: string; imageUrls?: { medium?: string } } }

/**
 * Baja la cartelera de Las Tipas Córdoba: la lista de películas de toda la cadena y, por cada una, sus horarios en
 * el complejo de Córdoba (las que no se dan ahí vuelven vacías). Cero funciones en total es una respuesta rota.
 */
export async function bajarLasTipas(entorno: EntornoLasTipas = ENTORNO): Promise<ResultadoFuente> {
  const { traer, pausa } = entorno
  const opciones = { headers: { "X-Client-platform": await plataforma(traer), Origin: SITIO, Accept: "application/json" } }
  const pedirLista = async (ruta: string, origen: string) => {
    const respuesta = leerJsonDe(await traer(`${API}${ruta}`, opciones), origen)
    if (respuesta?.status !== true || !Array.isArray(respuesta.data)) throw new Error(`${origen}: ${respuesta?.message ?? "cambió la forma de la respuesta"}`)
    return respuesta.data
  }

  const complejos = leerJsonDe(await traer(`${API}/cinema-branches/get-all-cinemas`, opciones), "Las Tipas complejos")
  const deCordoba = (Array.isArray(complejos) ? complejos : []).filter((complejo) => normalizarClave(complejo?.name ?? "") === normalizarClave(COMPLEJO))
  if (deCordoba.length !== 1 || typeof deCordoba[0].id !== "number") throw new Error(`Las Tipas: no encontré el complejo "${COMPLEJO}"`)
  const idComplejo: number = deCordoba[0].id

  const peliculas: PeliculaLasTipas[] = await pedirLista("/showtimes/get-showtimes", "Las Tipas películas")
  const funciones: FuncionCruda[] = []
  for (const pelicula of peliculas) {
    if (!pelicula?.movie?.id || !pelicula.movie.slug) throw new Error("Las Tipas: una película de la lista no trae id o slug")
    const horarios = await pedirLista(`/showtimes/get-showtimes/${pelicula.movie.id}/${idComplejo}`, `Las Tipas película ${pelicula.movie.id}`)
    funciones.push(...parsearLasTipas(horarios, pelicula, idComplejo))
    await esperar(pausa)
  }
  if (!funciones.length) throw new Error("Las Tipas: 0 funciones en Córdoba")
  return { funciones }
}

/** El valor de X-Client-platform que usa hoy el sitio; si no se puede leer, el último conocido. */
export async function plataforma(traer: Traer): Promise<string> {
  try {
    const src = (await traer(`${SITIO}/`)).match(/src="([^"]*\/assets\/index-[^"]+\.js)"/)?.[1]
    const valor = src && (await traer(new URL(src, SITIO).href)).match(/"X-Client-platform"\s*:\s*"([^"]+)"/i)?.[1]
    if (valor) return valor
    console.warn(`Las Tipas: no encontré X-Client-platform en el sitio, uso ${PLATAFORMA_CONOCIDA}`)
  } catch (error) {
    console.warn(`Las Tipas: no pude leer el sitio (${(error as Error).message}), uso X-Client-platform ${PLATAFORMA_CONOCIDA}`)
  }
  return PLATAFORMA_CONOCIDA
}

export function parsearLasTipas(horarios: HorarioLasTipas[], pelicula: PeliculaLasTipas, idComplejo: number): FuncionCruda[] {
  return horarios
    .filter((horario) => horario?.is_active !== false) // una función dada de baja
    .map((horario) => {
      const donde = `Las Tipas: horario ${horario?.id}`
      if (!/^\d{4}-\d\d-\d\d$/.test(horario?.show_date ?? "") || !/^\d{4}-\d\d-\d\d$/.test(horario?.showtime_display_date ?? "")) {
        throw new Error(`${donde}: cambió la forma de la respuesta (fechas "${horario?.show_date}", "${horario?.showtime_display_date}")`)
      }
      if (!/^\d\d:\d\d(:\d\d)?$/.test(horario.start_time ?? "")) throw new Error(`${donde}: hora rara "${horario.start_time}"`)
      if (horario.cinemaRoom?.cinemaBranch?.id !== idComplejo) throw new Error(`${donde}: es de otro complejo`)
      const hora = horario.start_time.slice(0, 5)
      const diaDeCine = horario.showtime_display_date
      // La trasnoche empieza de madrugada del día siguiente y siempre lleva la marca; si no cuadra, cambió la zona
      // horaria o la regla del sitio. La marca no alcanza para saber el día: el cine también la pone en funciones
      // de las 23:00, que empiezan el mismo día de cine.
      const cuadra =
        hora < "07:00" ? horario.is_late_night && horario.show_date === sumarDias(diaDeCine, 1) : horario.show_date === diaDeCine
      if (!cuadra) throw new Error(`${donde}: el día de cine ${diaDeCine} no cuadra con ${horario.show_date} ${hora} (trasnoche: ${horario.is_late_night})`)
      const idioma = horario.language?.short_name
      if (idioma !== "Sub" && idioma !== "Dob") throw new Error(`${donde}: idioma nuevo "${idioma}"`)
      return {
        fuente: "lastipas",
        cine: "lastipas",
        titulo: (horario.movie?.title ?? pelicula.movie.title).trim(),
        diaDeCine,
        inicio: `${horario.show_date}T${hora}`,
        formato: formatoDe(horario.functionModes, donde),
        version: idioma === "Sub" ? "SUB" : "CAST",
        sala: horario.cinemaRoom.name?.replace(/^SALA\b/i, "Sala"),
        // La SPA no tiene link a una función: la página de la película lista los horarios del complejo elegido.
        compra: `${SITIO}/movie/${pelicula.movie.slug}`,
        poster: pelicula.movie.imageUrls?.medium,
        duracion: horario.movie_duration || undefined,
      } satisfies FuncionCruda
    })
}

/** "2D" y "2D + 4D" en un mismo horario son butacas 4D dentro de una sala común, como el D-BOX de Cinemark: "2D · 4D". */
function formatoDe(modos: Modo[], donde: string): string {
  const formatos = (modos ?? []).flatMap((modo) => modo?.formats ?? [])
  const bases = [...new Set(formatos.filter((formato) => formato.kind === "base").map((formato) => formato.short_name))]
  const extras = [...new Set(formatos.filter((formato) => formato.kind !== "base").map((formato) => formato.short_name))]
  if (bases.length !== 1) throw new Error(`${donde}: formatos base ${JSON.stringify(bases)}`)
  return [bases[0], ...extras].join(" · ")
}
