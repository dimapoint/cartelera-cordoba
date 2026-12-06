import { describe, expect, test } from "bun:test"
import type { Cine } from "../../src/tipos"
import { crudaDePrueba, leerFixture, leerFixtureJson, traerFalso } from "../fixtures/ayudas"
import { bajarCinexo, esTransitorio, fechasPublicadas, MAXIMO_FECHAS_FALLIDAS, parsearCinexo, tieneVenta, type DatosCinexo } from "./cinexo"

const SITIO = "https://www.cinealtagracia.com.ar"
const datos = async (): Promise<DatosCinexo> => (await leerFixtureJson("cinexo_4000_2026-12-16.json")).data
const VACIO = '{"success":true,"message":"","data":{"datos":[],"funciones":[]}}'
const homeConFechas = (...fechas: string[]) =>
  `0:["$","div",{"complejo_id":"4000","dates":${JSON.stringify(fechas.map((fecha) => ({ fecha, fecha_format: fecha.split("-").reverse().join("/") })))}}]`

describe("parsearCinexo", () => {
  test("la trasnoche listada el 16/12 a las 00:01 empieza el 17/12 y subtitulada sale por función", async () => {
    const funciones = parsearCinexo(await datos(), "altagracia", SITIO, "2026-12-16")
    expect(funciones.map((funcion) => [funcion.inicio, funcion.version])).toEqual([
      ["2026-12-16T18:00", "CAST"],
      ["2026-12-16T21:20", "SUB"],
      ["2026-12-17T00:01", "CAST"],
    ])
    expect(funciones.every((funcion) => funcion.diaDeCine === "2026-12-16")).toBe(true)
    expect(funciones[1].compra).toMatch(/^https:\/\/www\.cinealtagracia\.com\.ar\/es-AR\/compra\?cid=4000&fid=\d+&pid=\d+$/)
  })

  test("limpia los espacios del nombre que carga el cine", async () => {
    const original = await datos()
    const conEspacios = { ...original, datos: original.datos.map((pelicula) => ({ ...pelicula, peliculas_nombre: `  ${pelicula.peliculas_nombre}  ` })) }
    expect(parsearCinexo(conEspacios, "altagracia", SITIO, "2026-12-16")[0].titulo).not.toMatch(/^\s|\s$/)
  })

  test("falla con funciones que no cierran", async () => {
    const original = await datos()
    const [funcion] = original.funciones
    const con = (cambios: object) => ({ ...original, funciones: [{ ...funcion, ...cambios }] })
    expect(() => parsearCinexo(con({ codPelicula: "no-existe" }), "altagracia", SITIO, "2026-12-16")).toThrow("no tiene película")
    expect(() => parsearCinexo(con({ subtitulada: "2" }), "altagracia", SITIO, "2026-12-16")).toThrow('subtitulada="2"')
    expect(() => parsearCinexo(con({ hora: "7:30" }), "altagracia", SITIO, "2026-12-16")).toThrow('hora rara "7:30"')
    expect(() => parsearCinexo(con({ hora: "00:30", trasnoche: "0" }), "altagracia", SITIO, "2026-12-16")).toThrow("trasnoche inconsistente")
    expect(() => parsearCinexo(con({ hora: "22:30", trasnoche: "1" }), "altagracia", SITIO, "2026-12-16")).toThrow("trasnoche inconsistente")
  })

  test("falla si cambió la forma de la respuesta", () => {
    expect(() => parsearCinexo({ peliculas: [] } as never, "altagracia", SITIO, "2026-12-16")).toThrow("cambió la forma")
  })
})

describe("fechasPublicadas", () => {
  test("lee las fechas del payload RSC y descarta las de antes de ayer", async () => {
    const { traer, pedidos } = traerFalso(() => homeConFechas("2026-12-14", "2026-12-15", "2026-12-16"))
    expect(await fechasPublicadas(SITIO, "2026-12-16", traer)).toEqual(["2026-12-15", "2026-12-16"])
    expect((pedidos[0].opciones?.headers as Record<string, string>).RSC).toBe("1")
  })

  test("si el payload cambia, barre 90 días desde hoy", async () => {
    for (const payload of ["<html>sin datos</html>", '"dates":[]', '"dates":[{"otra":"cosa"}]']) {
      const { traer } = traerFalso(() => payload)
      const fechas = await fechasPublicadas(SITIO, "2026-12-30", traer)
      expect(fechas).toHaveLength(90)
      expect([fechas[0], fechas[2]]).toEqual(["2026-12-30", "2027-01-01"])
    }
  })
})

describe("bajarCinexo", () => {
  const ENTORNO_RAPIDO = { pausa: 0 }

  test("pide cada fecha de cada complejo con el formato DD/MM/AAAA", async () => {
    const respuesta = await leerFixture("cinexo_4000_2026-12-16.json")
    const { traer, pedidos } = traerFalso((url) => (url.endsWith("/es-AR") ? homeConFechas("2026-12-16") : respuesta))
    const { funciones } = await bajarCinexo("2026-12-16", { ...ENTORNO_RAPIDO, traer })
    const consultas = pedidos.map((pedido) => pedido.url).filter((url) => url.includes("apifront"))
    expect(consultas).toEqual([
      "https://apifront.cinexo.com.ar/mobile/consultas/peliculas/PeliculasConFuncionesYHorarios?idComplejo=1009&fecha=16/12/2026",
      "https://apifront.cinexo.com.ar/mobile/consultas/peliculas/PeliculasConFuncionesYHorarios?idComplejo=4000&fecha=16/12/2026",
    ])
    expect(funciones.filter((funcion) => funcion.cine === "lastipas")).toHaveLength(3)
    expect(funciones.filter((funcion) => funcion.cine === "altagracia")).toHaveLength(3)
  })

  test("con el barrido de respaldo encuentra la fecha con funciones", async () => {
    const respuesta = await leerFixture("cinexo_4000_2026-12-16.json")
    const { traer, pedidos } = traerFalso((url) => (url.endsWith("/es-AR") ? "<html></html>" : url.includes("fecha=16/12/2026") ? respuesta : VACIO))
    const { funciones } = await bajarCinexo("2026-12-10", { ...ENTORNO_RAPIDO, traer })
    expect(pedidos.filter((pedido) => pedido.url.includes("apifront"))).toHaveLength(180)
    expect(funciones).toHaveLength(6)
  })

  test("success=false corta con el mensaje del servidor", async () => {
    const { traer } = traerFalso((url) => (url.endsWith("/es-AR") ? homeConFechas("2026-12-16") : '{"success":false,"message":"Complejo no encontrado"}'))
    await expect(bajarCinexo("2026-12-16", { ...ENTORNO_RAPIDO, traer })).rejects.toThrow("Complejo no encontrado")
  })

  describe("una fecha que no responde", () => {
    const anterior = (cine: Cine, diaDeCine: string, titulo: string) => crudaDePrueba({ cine, diaDeCine, inicio: `${diaDeCine}T20:00`, titulo })
    const RESGUARDO = {
      actualizado: "2026-12-16T10:00",
      funciones: [
        anterior("lastipas", "2026-12-17", "VIEJA DEL 17"),
        anterior("lastipas", "2026-12-16", "VIEJA DEL 16"),
        anterior("altagracia", "2026-12-17", "VIEJA DE ALTA GRACIA"),
      ],
    }
    const conCaidas = async (caidas: string[], error = (url: string) => `The operation timed out. en ${url}`) => {
      const respuesta = await leerFixture("cinexo_4000_2026-12-16.json")
      return traerFalso((url) => {
        if (url.endsWith("/es-AR")) return homeConFechas("2026-12-16", "2026-12-17", "2026-12-18")
        if (caidas.some((caida) => url.includes(caida))) throw new Error(error(url))
        return url.includes("fecha=16/12/2026") ? respuesta : VACIO
      }).traer
    }
    const bajarCon = async (caidas: string[], resguardo = RESGUARDO, hoy = "2026-12-16") =>
      bajarCinexo(hoy, { ...ENTORNO_RAPIDO, traer: await conCaidas(caidas) }, resguardo)

    test("reusa las funciones de esa fecha y ese cine del resguardo, las marca y lo avisa", async () => {
      const { funciones, avisos } = await bajarCon(["idComplejo=1009&fecha=17/12/2026"])
      const deLasTipas = funciones.filter((funcion) => funcion.cine === "lastipas")
      expect(deLasTipas.map((funcion) => funcion.titulo)).toContain("VIEJA DEL 17")
      expect(deLasTipas.map((funcion) => funcion.titulo)).not.toContain("VIEJA DEL 16") // el 16 respondió: manda lo nuevo
      expect(funciones.map((funcion) => funcion.titulo)).not.toContain("VIEJA DE ALTA GRACIA") // otro cine, otra respuesta
      expect(deLasTipas).toHaveLength(4) // 3 del fixture el 16, la reusada del 17, nada el 18
      expect(deLasTipas.find((funcion) => funcion.titulo === "VIEJA DEL 17")?.reusadaDesde).toBe("2026-12-16T10:00")
      expect(deLasTipas.filter((funcion) => funcion.reusadaDesde)).toHaveLength(1) // lo recién bajado no lleva marca
      expect(avisos).toEqual(["lastipas 2026-12-17 no respondió (The operation timed out. en https://apifront.cinexo.com.ar/mobile/consultas/peliculas/PeliculasConFuncionesYHorarios?idComplejo=1009&fecha=17/12/2026); reuso 1 funciones de 2026-12-16T10:00"])
    })

    test("una función reusada otra vez conserva desde cuándo viene", async () => {
      const yaReusada = { actualizado: "2026-12-16T13:00", funciones: [{ ...anterior("lastipas", "2026-12-17", "VIEJA DEL 17"), reusadaDesde: "2026-12-16T10:00" }] }
      const { funciones } = await bajarCon(["idComplejo=1009&fecha=17/12/2026"], yaReusada)
      expect(funciones.find((funcion) => funcion.titulo === "VIEJA DEL 17")?.reusadaDesde).toBe("2026-12-16T10:00")
    })

    test("una fecha que viene reusada desde antes de ayer es una caída de la fuente", async () => {
      const deHaceDias = { actualizado: "2026-12-16T22:00", funciones: [{ ...anterior("lastipas", "2026-12-17", "VIEJA DEL 17"), reusadaDesde: "2026-12-14T22:00" }] }
      await expect(bajarCon(["idComplejo=1009&fecha=17/12/2026"], deHaceDias)).rejects.toThrow("no responde desde 2026-12-14T22:00")
      // De ayer todavía es un tropiezo: la corrida de las 10 puede cubrirse con la de las 22 del día anterior.
      const deAyer = { ...deHaceDias, funciones: [{ ...deHaceDias.funciones[0], reusadaDesde: "2026-12-15T22:00" }] }
      await expect(bajarCon(["idComplejo=1009&fecha=17/12/2026"], deAyer)).resolves.toHaveProperty("avisos")
    })

    test("sin resguardo de esa fecha sigue con las demás", async () => {
      const { funciones, avisos } = await bajarCon(["idComplejo=4000&fecha=18/12/2026"], { actualizado: "", funciones: [] })
      expect(funciones).toHaveLength(6)
      expect(avisos?.[0]).toContain("altagracia 2026-12-18 no respondió")
      expect(avisos?.[0]).toEndWith("reuso 0 funciones")
    })

    test(`con exactamente ${MAXIMO_FECHAS_FALLIDAS} fechas caídas la fuente sigue andando`, async () => {
      const { funciones, avisos } = await bajarCon(["idComplejo=1009&fecha=17/12/2026", "idComplejo=4000&fecha=18/12/2026"])
      expect(avisos).toHaveLength(MAXIMO_FECHAS_FALLIDAS)
      expect(funciones).toHaveLength(7) // Las Tipas: 3 del fixture y VIEJA DEL 17; Alta Gracia: 3 del fixture
    })

    test(`más de ${MAXIMO_FECHAS_FALLIDAS} fechas caídas es una caída de la fuente`, async () => {
      await expect(bajarCon(["fecha=17/12/2026", "idComplejo=1009&fecha=18/12/2026"])).rejects.toThrow("timed out")
    })

    test("un 4xx no se tapa con el resguardo; un 5xx o un 429, sí", async () => {
      const conError = async (mensaje: string) =>
        bajarCinexo("2026-12-16", { ...ENTORNO_RAPIDO, traer: await conCaidas(["idComplejo=1009&fecha=17/12/2026"], (url) => `${mensaje} en ${url}`) }, RESGUARDO)
      await expect(conError("HTTP 404")).rejects.toThrow("HTTP 404")
      await expect(conError("HTTP 400")).rejects.toThrow("HTTP 400")
      await expect(conError("HTTP 504")).resolves.toHaveProperty("avisos")
      await expect(conError("HTTP 429")).resolves.toHaveProperty("avisos")
    })

    test("una respuesta rota no se tapa con el resguardo", async () => {
      const { traer } = traerFalso((url) => (url.endsWith("/es-AR") ? homeConFechas("2026-12-16") : "<html>error</html>"))
      await expect(bajarCinexo("2026-12-16", { ...ENTORNO_RAPIDO, traer }, RESGUARDO)).rejects.toThrow("no es JSON")
    })

    test("lo reusado no alcanza para un complejo que respondió vacío en todo lo demás", async () => {
      const traer = traerFalso((url) => {
        if (url.endsWith("/es-AR")) return homeConFechas("2026-12-16", "2026-12-17")
        if (url.includes("fecha=17/12/2026")) throw new Error(`The operation timed out. en ${url}`)
        return VACIO
      }).traer
      await expect(bajarCinexo("2026-12-16", { ...ENTORNO_RAPIDO, traer }, RESGUARDO)).rejects.toThrow("0 funciones en lastipas")
    })

    test("un barrido que pasa su límite de tiempo corta la fuente", async () => {
      const traer = await conCaidas([])
      await expect(bajarCinexo("2026-12-16", { ...ENTORNO_RAPIDO, traer, limiteTotal: -1 }, RESGUARDO)).rejects.toThrow("el barrido pasó")
    })

    test("sin problemas no hay avisos", async () => {
      const { avisos } = await bajarCon([])
      expect(avisos).toBeUndefined()
    })
  })

  test("esTransitorio separa lo que vale la pena cubrir de lo que la API rechaza", () => {
    expect(esTransitorio(new Error("The operation timed out. en https://x"))).toBe(true)
    expect(esTransitorio(new Error("Unable to connect. en https://x"))).toBe(true)
    expect(esTransitorio(new Error("HTTP 504 en https://x"))).toBe(true)
    expect(esTransitorio(new Error("HTTP 429 en https://x"))).toBe(true)
    expect(esTransitorio(new Error("HTTP 404 en https://x"))).toBe(false)
  })

  test("un complejo sin ninguna función en todas sus fechas es una rotura", async () => {
    const { traer } = traerFalso((url) => (url.endsWith("/es-AR") ? homeConFechas("2026-12-16") : VACIO))
    await expect(bajarCinexo("2026-12-16", { ...ENTORNO_RAPIDO, traer })).rejects.toThrow("0 funciones en lastipas")
  })
})

describe("tieneVenta", () => {
  const consultar = (payload: string) => tieneVenta("https://compra", { pausa: 0, traer: traerFalso(() => payload).traer })

  test("sin tarifas no hay venta; con tarifas, sí", async () => {
    expect(await consultar('{"functionData":{"datos":[],"tarifas":[]},"butacasData":{}}')).toBe(false)
    expect(await consultar('{"tarifas":[{"_id":"133","descripcion":"GENERAL","precio":"10000"}]}')).toBe(true)
  })

  test("si el payload cambió, no hay evidencia para marcarla sospechosa", async () => {
    expect(await consultar("<html>otra cosa</html>")).toBe(true)
  })

  test("un error de red se propaga (unificar decide qué hacer)", async () => {
    const traer = async () => {
      throw new Error("timeout")
    }
    await expect(tieneVenta("https://compra", { pausa: 0, traer })).rejects.toThrow("timeout")
  })
})
