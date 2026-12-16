# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Cartelera de cine en versión original para Córdoba: un scraper (Bun) baja los horarios de cuatro cines, decide qué funciones le sirven al usuario y escribe `public/cartelera.json`; una página React (Vite) lo muestra. Se publica en GitHub Pages (`dimapoint/cartelera-cordoba`). El `README.md` explica qué muestra la página y cómo leer las marcas de los horarios; las guías de estilo, commits y datos están en `AGENTS.md`; las instrucciones para levantar y manejar la app con un navegador están en el skill `.claude/skills/run-cartelera/`.

## Comandos

```bash
bun install
bun run dev                  # Vite en http://localhost:5173/ (lee public/cartelera.json)
bun run actualizar           # pega a los sitios reales; 1 a 3 min; sale con 1 si falló Cinemark o Cinexo
bun test                     # offline, sin red
bun test scraper/fuentes/cinexo.test.ts          # un archivo
bun test -t "trasnoche"                          # tests por nombre
bunx tsc --noEmit -p .       # no hay linter: los tipos son el chequeo estático
bun run build                # deja el sitio en dist/ con base relativa
bun run iconos               # rasteriza public/icono.svg a los PNG del manifiesto (usa Edge o Chrome)
bun .claude/skills/run-cartelera/driver.ts       # maneja la página con Edge/Chrome y saca capturas (necesita el dev server)
DIA=2026-12-10 bun .claude/skills/run-cartelera/driver.ts   # además abre ese día y lo captura
```

Siempre Bun, nunca npm ni npx.

## Arquitectura

La regla de negocio es una sola: se muestra toda función subtitulada (`SUB`), y una en castellano (`CAST`) solo si la película es hispanohablante. Está implementada en `esVisible` (`src/cartelera.ts`) y depende de `Pelicula.idiomaOriginal`, que decide el scraper.

`scraper/actualizar.ts` encadena el pipeline completo:

1. **`fuentes/todas.ts` → `bajarTodas`** llama a las cuatro fuentes y guarda cada resultado en `datos/fuentes/*.json`. Si una falla, usa su último resguardo y deja `EstadoFuente.ok = false`, para que la página siga mostrando ese cine con un aviso. Cinemacenter es opcional (`FUENTES_OPCIONALES` en `src/cines.ts`): Cinexo ya cubre Alta Gracia, así que su caída no avisa en la página y solo deja una advertencia en el log (`fuentesCriticasCaidas` en `src/cartelera.ts` es la regla compartida). Cada fuente devuelve `FuncionCruda[]` (`src/tipos.ts`):
   - `cinemark.ts`: un único JSON (`bff.cinemark.com.ar`) para Nuevocentro y Patio Olmos.
   - `cinexo.ts`: la API `apifront.cinexo.com.ar` por fecha para Alta Gracia; las fechas salen del payload RSC de la home. Las Tipas salía de acá hasta diciembre de 2026, cuando se mudó a su propio sitio (su complejo en Cinexo quedó con `"dates":[]`).
   - `lastipas.ts`: la API de `lastipascinemas.com.ar` para Las Tipas: la lista de películas de toda la cadena y un pedido por película con los horarios del complejo de Córdoba (se busca por nombre, `CINE LAS TIPAS CORDOBA`; la cadena tiene otros en el interior). La API exige el encabezado `X-Client-platform`, que se lee del bundle del sitio en cada corrida (con `PLATAFORMA_CONOCIDA` de respaldo). `showtime_display_date` es el día de cine; las butacas 4D dentro de una función 2D/3D van como `2D · 4D`, igual que el D-BOX de Cinemark. No hay link a una función: la compra apunta a la página de la película.
   - `cinemacenter.ts`: HTML en cp1252 de Alta Gracia, solo la semana en curso (`cubreHasta`).
2. **`idioma/resolver.ts` → `resolverIdiomas`** decide una sola vez el idioma original de cada título, en este orden: override manual (`datos/overrides.json`), cache (`datos/idiomas.json`), IMDb→Wikidata (idioma original P364, nunca el país) y el anexo de películas argentinas de es.wikipedia. Lo que no se resuelve queda `desconocido` y se reintenta en la próxima corrida. Los clientes se inyectan por parámetro para los tests. La búsqueda en IMDb solo acepta películas de los últimos dos años, salvo que `limpiarTitulo` (`scraper/texto.ts`) marque un reestreno (cualquier año) o un año entre paréntesis como `DUNA (2021)` (ese año ±1); sin eso, un reestreno cae en la secuela nueva del mismo nombre y las dos se unen por id. Una decisión guardada en la cache no se vuelve a revisar: si quedó mal, hay que borrar la entrada de `datos/idiomas.json`.
3. **`unificacion/unificar.ts`** descarta lo ya empezado y lo marcado `ocultar`, identifica cada película (el id de IMDb une títulos distintos; el primer título visto le da nombre, con el año si el cine lo publica) y delega en `alta-gracia.ts`, que cruza Cinexo con Cinemacenter función por función y asigna `Funcion.estado`: `ok`, `conflicto`, `una_fuente` o `sospechosa` (sin precio en la página de compra de Cinexo).
4. **`validar.ts`** es una compuerta: si el JSON nuevo no cumple sus invariantes, no se escribe y la página conserva el anterior.

Alta Gracia es el único cine con dos fuentes que pueden discrepar en el idioma: ese caso se muestra con aviso, nunca se esconde.

La página (`src/`) es estática: `useCartelera` carga el JSON, `cartelera.ts` concentra las reglas puras (visibilidad, agrupado por película y por mes) y los componentes solo dibujan. Las funciones en castellano de películas `desconocido` quedan ocultas detrás de una casilla que solo aparece si existe alguna (`hayDudosas`).

## Convenciones que cuestan descubrir

- **`diaDeCine` e `inicio` son distintos.** La trasnoche pertenece al día de cine anterior pero empieza el día calendario siguiente. Cada fuente lo resuelve a su manera (Cinexo corta a las 06:00, Cinemacenter a las 07:00) y `validar.ts` lo comprueba con el corte de las 07:00.
- **Las horas de Cinemark traen una `Z` falsa**: ya son hora de Córdoba. `parsearCinemark` falla si una trasnoche cae a las 04:00 o más (señal de que corrigieron la zona horaria). El `starts_at` de Las Tipas tiene la misma `Z` falsa: `lastipas.ts` no lo usa (arma el inicio con `show_date` y `start_time`) y falla si el día de cine no cuadra con la fecha y la hora (antes de las 07:00, día siguiente y con `is_late_night`). Esa marca sola no indica trasnoche: el cine también la pone en funciones de las 23:00 del mismo día.
- **Cero funciones es un error, no una semana sin cine.** Cinemacenter responde 200 con la grilla vacía ante parámetros mal formados, y todas las fuentes lanzan excepción en ese caso.
- **Un resguardo de `datos/fuentes/` puede traer cines que la fuente ya no cubre**: si la fuente se cae, se usa entero. Al sacarle un cine a una fuente, borrar esas funciones de su resguardo (pasó con Las Tipas en `cinexo.json`: se hubieran duplicado con las de `lastipas.json`).
- **Las fuentes reciben `traer` o `entorno` por parámetro** (`http.ts` define `Traer`); los tests usan respuestas reales guardadas en `scraper/fixtures/` y nunca la red.
- **Una decisión puntual sobre un título va en `datos/overrides.json`** (`ocultar` o `idiomaOriginal`), no como regla en la lógica compartida.
- **`datos/` y `public/cartelera.json` se commitean**: el historial de git muestra cuándo un cine cambió el idioma de una función.
- **Cinemacenter se cuelga seguido desde los servidores de GitHub** (timeouts de 30 s que agotan los reintentos), aunque desde una PC responda en menos de un segundo. Por eso es opcional. Si queda caído muchos días, el contraste de idioma de Alta Gracia usa datos cada vez más viejos y nada avisa.
- **La API de Cinexo tarda hasta 60 s con una fecha que no tiene en caché** (su gateway corta ahí con 504; pedida de nuevo sale en 1 s). Por eso `cinexo.ts` usa su propio límite de 65 s, y si una fecha igual no responde por un error transitorio (timeout, red, 5xx o 429; `esTransitorio`) reusa las funciones de esa fecha del resguardo, marcadas con `FuncionCruda.reusadaDesde`, y lo deja en `ResultadoFuente.avisos` (advertencia en la Action, sin fallar). Sí tiran la fuente: más de `MAXIMO_FECHAS_FALLIDAS` fechas caídas, una fecha reusada desde antes de ayer, un 4xx, una respuesta rota, un complejo sin ninguna función recién bajada y un barrido de más de 12 min (así el resto del pipeline llega a correr antes del `timeout-minutes` del paso).
- **Los archivos pueden estar en CRLF** (Windows): un reemplazo con `sed` o `String.replace` que incluya `\n` puede no encontrar nada sin dar error. Verificar con `grep` después, o usar la herramienta Edit.
- **Los botones de la tira de días llevan `data-dia="AAAA-MM-DD"`**: el driver los busca por ese atributo (`DIA=`). En escritorio cada mes es una grilla que baja de renglón; una fila sin corte ensancha la página y el driver lo marca como scroll horizontal.

## PWA

La página es instalable y abre sin conexión: `public/manifest.webmanifest`, los íconos y `public/sw.js` (red primero, caché de respaldo, solo mismo origen). El service worker se registra únicamente en la versión compilada, y todas las rutas del manifiesto y de `index.html` son relativas porque Pages sirve el sitio bajo `/cartelera-cordoba/`. Para comprobarlo: `bun run build`, `bun run preview -- --port 4173` y `bun .claude/skills/run-cartelera/instalable.ts http://localhost:4173/` (también acepta la URL publicada).

## Despliegue

`.github/workflows/actualizar.yml` corre al empujar a `main` y por cron (10, 13, 16, 19 y 22 h de Córdoba): tests, scraper, commit de los datos por el bot, build y deploy a Pages. Si se cae una fuente, publica igual con sus datos anteriores y deja una advertencia en la corrida (la página avisa de Cinemark y Cinexo). **El usuario no quiere mails de "Run failed"**: el job tiene `continue-on-error: true` para que la corrida nunca quede fallida, y los pasos que pueden tropezar (scraper, push de los datos, deploy) tienen su propio `continue-on-error` y terminan en advertencias. No agregar pasos que fallen a propósito. El bot hace `git pull --rebase -X theirs` antes de pushear, así que un push tuyo durante una corrida ya no la rompe (y si chocan los JSON, ganan los datos recién bajados). Aun así, hacer `git pull --rebase` antes de pushear, porque el bot commitea a `main` varias veces por día. Los commits siguen Conventional Commits en español (`feat(ui): ...`, `fix(cinexo): ...`); el detalle está en `AGENTS.md`.

## Diseño

La interfaz imita la cartelera de un diario (serif editorial, mono para horarios, filetes finos, sin radios, sombras ni píldoras). Mantener ese concepto al tocar `src/estilos.css`, y verificar con capturas en escritorio y celular, en claro y oscuro.
