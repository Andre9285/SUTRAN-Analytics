
// =====================================================
// SUTRAN ANALYTICS - SCRIPT PRINCIPAL
// SUPABASE + INDEXEDDB (CARGA OPTIMIZADA)
// =====================================================

// ======================================
// CONFIGURACIÓN
// ======================================

const FILAS_POR_PAGINA = 25;
const MAX_PUNTOS_MAPA = 3000;
const TAMANO_BLOQUE = 1000;
const CONCURRENCIA = 8;

const SUPABASE_URL = "https://nvnhlprmsmvqqfhzrhip.supabase.co";
const SUPABASE_KEY = "sb_publishable_HJ52Py6P4PAHiOlZ-XHQ_A_jYL41xGI";

const CACHE_DB = "sutran_analytics_db";
const CACHE_STORE = "datos";
const CACHE_TTL = 30 * 60 * 1000;

const supabaseClient = window.supabase.createClient(
    SUPABASE_URL,
    SUPABASE_KEY
);

// ======================================
// VARIABLES GLOBALES
// ======================================

let datos = [];
let datosConsultaFiltrados = [];
let datosExploracionFiltrados = [];

let paginaConsultas = 1;
let paginaDatos = 1;

let graficos = {};

let mapa = null;
let capaMapa = null;
let mapaCreado = false;
let eventosPreparados = false;

// =====================================================
// FUNCIONES GENERALES
// =====================================================

const elemento = id => document.getElementById(id);

function ponerTexto(id, valor) {
    const el = elemento(id);
    if (el) el.textContent = valor;
}

function formato(valor) {
    return Number(valor || 0).toLocaleString("es-PE", {
        maximumFractionDigits: 2
    });
}

function numero(valor) {
    if (valor === null || valor === undefined || valor === "") {
        return NaN;
    }

    return Number(String(valor).trim().replace(",", "."));
}

function campo(fila, nombre) {
    const clave = Object.keys(fila).find(
        k => k.toUpperCase() === nombre.toUpperCase()
    );

    return clave ? fila[clave] : null;
}

// =====================================================
// CORREGIR CARACTERES
// =====================================================

function repararTexto(texto) {
    if (!texto) return "";

    return String(texto)
        .replace(/V[�?]a/gi, "Vía")
        .replace(/Penetraci[�?]n/gi, "Penetración")
        .replace(/VÃ­a/gi, "Vía")
        .replace(/PenetraciÃ³n/gi, "Penetración")
        .replace(/Ã¡/g, "á")
        .replace(/Ã©/g, "é")
        .replace(/Ã­/g, "í")
        .replace(/Ã³/g, "ó")
        .replace(/Ãº/g, "ú")
        .replace(/Ã±/g, "ñ")
        .replace(/Ã/g, "Á")
        .replace(/Ã‰/g, "É")
        .replace(/Ã/g, "Í")
        .replace(/Ã“/g, "Ó")
        .replace(/Ãš/g, "Ú")
        .replace(/Ã‘/g, "Ñ")
        .trim();
}

function fechaLegible(valor) {
    const texto = String(valor || "").trim();

    if (/^\d{8}$/.test(texto)) {
        return `${texto.slice(6, 8)}/${texto.slice(4, 6)}/${texto.slice(0, 4)}`;
    }

    if (/^\d{4}-\d{2}-\d{2}/.test(texto)) {
        return `${texto.slice(8, 10)}/${texto.slice(5, 7)}/${texto.slice(0, 4)}`;
    }

    return texto;
}

function fechaISO(valor) {
    const texto = String(valor || "").trim();

    if (/^\d{8}$/.test(texto)) {
        return `${texto.slice(0, 4)}-${texto.slice(4, 6)}-${texto.slice(6, 8)}`;
    }

    if (/^\d{4}-\d{2}-\d{2}/.test(texto)) {
        return texto.slice(0, 10);
    }

    return texto;
}

// =====================================================
// MENSAJES Y PROGRESO
// =====================================================

function mostrarMensaje(mensaje, error = false) {
    const estado = elemento("estado-csv");
    const loading = elemento("loading");
    const contenedorError = elemento("error");

    if (estado) {
        estado.textContent = mensaje;
        estado.className = error ? "message error" : "";
    }

    if (loading) {
        loading.textContent = mensaje;
        loading.classList.toggle("hidden", !mensaje || error);
    }

    if (contenedorError) {
        contenedorError.textContent = error ? mensaje : "";
        contenedorError.classList.toggle("hidden", !error);
    }

    console.log(mensaje);
}

// =====================================================
// INDEXEDDB - BASE DE DATOS LOCAL
// =====================================================

function abrirBaseLocal() {
    return new Promise((resolve, reject) => {
        const solicitud = indexedDB.open(CACHE_DB, 1);

        solicitud.onupgradeneeded = () => {
            const db = solicitud.result;

            if (!db.objectStoreNames.contains(CACHE_STORE)) {
                db.createObjectStore(CACHE_STORE, {
                    keyPath: "id"
                });
            }
        };

        solicitud.onsuccess = () => resolve(solicitud.result);
        solicitud.onerror = () => reject(solicitud.error);
    });
}

async function obtenerCache() {
    const db = await abrirBaseLocal();

    return new Promise((resolve, reject) => {
        const transaccion = db.transaction(CACHE_STORE, "readonly");

        const solicitud = transaccion
            .objectStore(CACHE_STORE)
            .get("principal");

        solicitud.onsuccess = () => {
            db.close();
            resolve(solicitud.result || null);
        };

        solicitud.onerror = () => {
            db.close();
            reject(solicitud.error);
        };
    });
}

async function guardarCache(registros) {
    const db = await abrirBaseLocal();

    return new Promise((resolve, reject) => {
        const transaccion = db.transaction(CACHE_STORE, "readwrite");

        transaccion.objectStore(CACHE_STORE).put({
            id: "principal",
            total: registros.length,
            fecha: Date.now(),
            registros: registros
        });

        transaccion.oncomplete = () => {
            db.close();
            resolve(true);
        };

        transaccion.onerror = () => {
            db.close();
            reject(transaccion.error);
        };

        transaccion.onabort = () => {
            db.close();
            reject(transaccion.error);
        };
    });
}

// =====================================================
// CARGAR DATOS DESDE SUPABASE
// =====================================================

async function cargarSupabase() {

    if (location.protocol === "file:") {
        mostrarMensaje("Abre index.html utilizando Live Server.", true);
        return;
    }

    if (!window.supabase) {
        mostrarMensaje("No se pudo cargar la librería de Supabase.", true);
        return;
    }

    let cache = null;

    try {
        mostrarMensaje("Comprobando datos guardados...");

        // 1. Recuperar caché local.
        try {
            cache = await obtenerCache();
        } catch (error) {
            console.warn("No se pudo leer IndexedDB:", error);
        }

        // 2. Comprobar el total actual de Supabase.
        let totalEsperado;

        try {
            const { count, error } = await supabaseClient
                .from("detecciones_sutran")
                .select("id", {
                    count: "exact",
                    head: true
                });

            if (error) throw error;

            totalEsperado = count || 0;

        
} catch (error) {

    console.error("ERROR REAL DE SUPABASE:", error);

    console.error(
        "DETALLES:",
        JSON.stringify(error, Object.getOwnPropertyNames(error), 2)
    );

    alert(
        "ERROR DE SUPABASE:\n" +
        JSON.stringify(error, Object.getOwnPropertyNames(error), 2)
    );

    // Si existe una caché anterior, intentar utilizarla.
    if (cache?.registros?.length) {
        usarDatosCache(cache);
        return;
    }

    throw error;
}


        // 3. Comprobar si la caché sigue vigente.
        const cacheValida =
            cache &&
            cache.registros &&
            cache.total === totalEsperado &&
            Date.now() - cache.fecha < CACHE_TTL;

        if (cacheValida) {
            console.log("Usando datos guardados localmente.");
            usarDatosCache(cache);
            return;
        }

        if (totalEsperado === 0) {
            mostrarMensaje("No hay registros disponibles en Supabase.", true);
            return;
        }

        // 4. Si no existe caché válida, descargar.
        mostrarMensaje("Descargando datos desde Supabase...");

        const registrosTemporales = [];

        const columnas = [
            "id",
            "NRO_DETECCION",
            "FECHA_PAPELETA",
            "REGION",
            "CARRETERA",
            "LATITUD",
            "LONGITUD",
            "LIMITE_VELOCIDAD",
            "VELOCIDAD_DETECTADA",
            "FECHA_CORTE"
        ].join(",");

        const totalBloques = Math.ceil(
            totalEsperado / TAMANO_BLOQUE
        );

        // Descargar hasta 8 bloques simultáneamente.
        for (
            let grupo = 0;
            grupo < totalBloques;
            grupo += CONCURRENCIA
        ) {

            const promesas = [];

            for (
                let i = grupo;
                i < Math.min(grupo + CONCURRENCIA, totalBloques);
                i++
            ) {

                const inicio = i * TAMANO_BLOQUE;

                const fin = Math.min(
                    inicio + TAMANO_BLOQUE - 1,
                    totalEsperado - 1
                );

                promesas.push(
                    supabaseClient
                        .from("detecciones_sutran")
                        .select(columnas)
                        .order("id", { ascending: true })
                        .range(inicio, fin)
                );
            }

            const resultados = await Promise.all(promesas);

            resultados.forEach(resultado => {

                if (resultado.error) {
                    throw resultado.error;
                }

                if (resultado.data) {
                    registrosTemporales.push(...resultado.data);
                }
            });

            const porcentaje = Math.round(
                registrosTemporales.length / totalEsperado * 100
            );

            mostrarMensaje(
                `Descargando: ${porcentaje}% — ${formato(registrosTemporales.length)} de ${formato(totalEsperado)} registros.`
            );
        }

        if (registrosTemporales.length !== totalEsperado) {
            throw new Error(
                `Se esperaban ${totalEsperado} registros y llegaron ${registrosTemporales.length}.`
            );
        }

        console.log("Descarga terminada:", registrosTemporales.length);

        await procesarDatosSupabase(registrosTemporales);

    } catch (error) {

        console.error("Error al cargar Supabase:", error);

        mostrarMensaje(
            "Error al cargar los datos: " +
            (error.message || "Comprueba la conexión."),
            true
        );
    }
}

// =====================================================
// USAR DATOS GUARDADOS EN EL NAVEGADOR
// =====================================================

function usarDatosCache(cache) {

    datos = cache.registros;

    datosConsultaFiltrados = [...datos];
    datosExploracionFiltrados = [...datos];

    ponerTexto("datos-total", formato(datos.length));
    ponerTexto("datos-columnas", "9");

    mostrarMensaje(
        `Datos recuperados del navegador: ${formato(datos.length)} registros.`
    );

    iniciarAplicacion();
}

// =====================================================
// PROCESAR DATOS DE SUPABASE
// =====================================================

async function procesarDatosSupabase(registros) {

    mostrarMensaje("Procesando los registros descargados...");

    datos = [];

    let filasInvalidas = 0;

    registros.forEach(fila => {

        const limite = numero(campo(fila, "LIMITE_VELOCIDAD"));
        const velocidad = numero(campo(fila, "VELOCIDAD_DETECTADA"));

        const nroDeteccion = campo(fila, "NRO_DETECCION");

        if (
            nroDeteccion === null ||
            nroDeteccion === undefined ||
            nroDeteccion === ""
        ) {
            filasInvalidas++;
            return;
        }

        if (
            !Number.isFinite(limite) ||
            !Number.isFinite(velocidad)
        ) {
            filasInvalidas++;
            return;
        }

        const fechaPapeleta = campo(fila, "FECHA_PAPELETA");

        datos.push({

            NRO_DETECCION: String(nroDeteccion),

            FECHA_PAPELETA: fechaPapeleta,

            REGION: String(campo(fila, "REGION") || "")
                .trim()
                .toUpperCase(),

            CARRETERA: repararTexto(
                campo(fila, "CARRETERA")
            ),

            LATITUD: numero(campo(fila, "LATITUD")),

            LONGITUD: numero(campo(fila, "LONGITUD")),

            LIMITE_VELOCIDAD: limite,

            VELOCIDAD_DETECTADA: velocidad,

            FECHA_CORTE: campo(fila, "FECHA_CORTE"),

            EXCESO_VELOCIDAD: velocidad - limite,

            FECHA_ISO: fechaISO(fechaPapeleta)
        });
    });

    console.log("Filas recibidas:", registros.length);
    console.log("Filas válidas:", datos.length);
    console.log("Filas descartadas:", filasInvalidas);

    if (!datos.length) {
        mostrarMensaje("No se encontraron registros válidos.", true);
        return;
    }

    calcularNiveles();

    datosConsultaFiltrados = [...datos];
    datosExploracionFiltrados = [...datos];

    ponerTexto("datos-total", formato(datos.length));
    ponerTexto("datos-columnas", "9");

    // Guardar los datos procesados antes de iniciar la aplicación.
    try {
        await guardarCache(datos);
        console.log("Datos guardados correctamente en IndexedDB.");
    } catch (error) {
        console.warn("No se pudo guardar la caché:", error);
    }

    mostrarMensaje(
        `Supabase conectado correctamente: ${formato(datos.length)} registros cargados.`
    );

    iniciarAplicacion();
}

// =====================================================
// CALCULAR NIVELES DE EXCESO
// =====================================================

function calcularNiveles() {

    const excesos = datos
        .map(fila => fila.EXCESO_VELOCIDAD)
        .sort((a, b) => a - b);

    const tercil1 = excesos[
        Math.floor(excesos.length / 3)
    ];

    const tercil2 = excesos[
        Math.floor(excesos.length * 2 / 3)
    ];

    datos.forEach(fila => {

        if (fila.EXCESO_VELOCIDAD <= tercil1) {
            fila.NIVEL_EXCESO = "BAJO";
        } else if (fila.EXCESO_VELOCIDAD <= tercil2) {
            fila.NIVEL_EXCESO = "MEDIO";
        } else {
            fila.NIVEL_EXCESO = "ALTO";
        }
    });
}

// =====================================================
// INICIAR APLICACIÓN
// =====================================================

function iniciarAplicacion() {

    mostrarDashboard();

    prepararFiltros();

    mostrarConsultas();

    mostrarDatosCSV();

    prepararEventos();

    actualizarMapa();

    ponerTexto("datos-total", formato(datos.length));
    ponerTexto("datos-columnas", "9");

    console.log("Aplicación iniciada correctamente.");
}

// =====================================================
// NAVEGACIÓN Y EVENTOS
// =====================================================

function prepararEventos() {

    if (eventosPreparados) return;

    eventosPreparados = true;

    document.querySelectorAll(".menu-link").forEach(enlace => {

        enlace.addEventListener("click", evento => {

            evento.preventDefault();

            const destino = enlace.dataset.page;

            if (!destino) return;

            document.querySelectorAll(".menu-link").forEach(item => {
                item.classList.remove("active");
            });

            enlace.classList.add("active");

            document.querySelectorAll(".page").forEach(pagina => {
                pagina.classList.add("hidden");
            });

            elemento(destino)?.classList.remove("hidden");

            ponerTexto(
                "page-title",
                enlace.textContent.trim().replace(/^[^\wÁÉÍÓÚÑ]+/, "")
            );

            if (destino === "dashboard") {
                mostrarDashboard();
            }

            if (destino === "geografico") {
                setTimeout(() => {
                    crearMapa();

                    if (mapa) {
                        mapa.invalidateSize();
                    }
                }, 300);
            }

            if (destino === "estadisticas") {
                setTimeout(() => mostrarEstadisticas(), 100);
            }

            if (destino === "machine") {
                setTimeout(() => mostrarMachineLearning(), 100);
            }
        });
    });

    elemento("btn-buscar")?.addEventListener("click", ejecutarConsulta);
    elemento("btn-limpiar")?.addEventListener("click", limpiarFiltros);

    elemento("pagina-anterior")?.addEventListener("click", () => {

        if (paginaConsultas > 1) {
            paginaConsultas--;
            mostrarConsultas();
        }
    });

    elemento("pagina-siguiente")?.addEventListener("click", () => {

        const total = Math.ceil(
            datosConsultaFiltrados.length / FILAS_POR_PAGINA
        );

        if (paginaConsultas < total) {
            paginaConsultas++;
            mostrarConsultas();
        }
    });

    elemento("btn-exportar-consultas")?.addEventListener("click", () => {
        descargarCSV(datosConsultaFiltrados, "consultas_sutran.csv");
    });

    elemento("btn-buscar-dato")?.addEventListener("click", buscarEnDatos);
    elemento("buscar-dato")?.addEventListener("input", buscarEnDatos);

    elemento("datos-anterior")?.addEventListener("click", () => {

        if (paginaDatos > 1) {
            paginaDatos--;
            mostrarDatosCSV();
        }
    });

    elemento("datos-siguiente")?.addEventListener("click", () => {

        const total = Math.ceil(
            datosExploracionFiltrados.length / FILAS_POR_PAGINA
        );

        if (paginaDatos < total) {
            paginaDatos++;
            mostrarDatosCSV();
        }
    });

    elemento("btn-descargar-csv")?.addEventListener("click", () => {
        descargarCSV(datos, "sutran_datos_completos.csv");
    });
}

// =====================================================
// CONTEO DE REGISTROS
// =====================================================

function contarPor(campoNombre) {

    const conteo = {};

    datos.forEach(fila => {

        const clave = fila[campoNombre] || "SIN DATO";

        conteo[clave] = (conteo[clave] || 0) + 1;
    });

    return Object.fromEntries(
        Object.entries(conteo).sort((a, b) => b[1] - a[1])
    );
}

// =====================================================
// PROMEDIOS
// =====================================================

function promedioPor(campoNombre, valorCampo) {

    const acumulado = {};

    datos.forEach(fila => {

        const clave = fila[campoNombre];
        const valor = fila[valorCampo];

        if (!clave || !Number.isFinite(valor)) return;

        if (!acumulado[clave]) {
            acumulado[clave] = {
                suma: 0,
                cantidad: 0
            };
        }

        acumulado[clave].suma += valor;
        acumulado[clave].cantidad++;
    });

    return Object.entries(acumulado)
        .map(([nombre, valores]) => ({
            nombre,
            promedio: valores.suma / valores.cantidad
        }))
        .sort((a, b) => b.promedio - a.promedio);
}

// =====================================================
// CREAR GRÁFICOS
// =====================================================

function crearGrafico(id, tipo, etiquetas, series) {

    const canvas = elemento(id);

    if (!canvas || typeof Chart === "undefined") return;

    if (graficos[id]) {
        graficos[id].destroy();
    }

    graficos[id] = new Chart(canvas, {

        type: tipo,

        data: {
            labels: etiquetas,

            datasets: series.map(serie => ({
                ...serie,
                borderWidth: 1,
                borderRadius: tipo === "bar" ? 5 : 0
            }))
        },

        options: {

            responsive: true,

            maintainAspectRatio: false,

            plugins: {
                legend: {
                    display: tipo !== "bar",
                    position: "bottom"
                }
            },

            scales: tipo === "bar" || tipo === "line" ? {
                y: {
                    beginAtZero: true
                }
            } : {}
        }
    });
}

// =====================================================
// DASHBOARD
// =====================================================

function mostrarDashboard() {

    if (!datos.length) return;

    const regiones = contarPor("REGION");

    let velocidadMaxima = 0;
    let sumaExcesos = 0;

    datos.forEach(fila => {

        velocidadMaxima = Math.max(
            velocidadMaxima,
            fila.VELOCIDAD_DETECTADA
        );

        sumaExcesos += fila.EXCESO_VELOCIDAD;
    });

    const promedioExceso = sumaExcesos / datos.length;

    ponerTexto("total-registros", formato(datos.length));
    ponerTexto("total-regiones", formato(Object.keys(regiones).length));
    ponerTexto("exceso-promedio", formato(promedioExceso) + " km/h");
    ponerTexto("velocidad-maxima", formato(velocidadMaxima) + " km/h");

    const regionesGrafico = Object.entries(regiones).slice(0, 12);

    crearGrafico(
        "grafico-regiones",
        "bar",
        regionesGrafico.map(item => item[0]),
        [{
            label: "Detecciones",
            data: regionesGrafico.map(item => item[1])
        }]
    );

    const niveles = contarPor("NIVEL_EXCESO");

    crearGrafico(
        "grafico-niveles",
        "doughnut",
        Object.keys(niveles),
        [{
            label: "Registros",
            data: Object.values(niveles)
        }]
    );

    mostrarTablaDashboard();
}

// =====================================================
// TABLA DEL DASHBOARD
// =====================================================

function mostrarTablaDashboard() {

    const tabla = elemento("tabla-inicio");

    if (!tabla) return;

    tabla.innerHTML = "";

    datos.slice(0, 10).forEach(fila => {

        const tr = document.createElement("tr");

        const valores = [
            fechaLegible(fila.FECHA_PAPELETA),
            fila.REGION,
            fila.CARRETERA,
            formato(fila.LIMITE_VELOCIDAD),
            formato(fila.VELOCIDAD_DETECTADA),
            formato(fila.EXCESO_VELOCIDAD)
        ];

        valores.forEach(valor => {
            const td = document.createElement("td");
            td.textContent = valor ?? "-";
            tr.appendChild(td);
        });

        tabla.appendChild(tr);
    });
}

// =====================================================
// PREPARAR FILTROS
// =====================================================

function llenarSelect(id, opciones) {

    const select = elemento(id);

    if (!select) return;

    const textoInicial = select.options[0]?.textContent || "Todos";

    select.innerHTML = "";

    const inicial = document.createElement("option");

    inicial.value = "";
    inicial.textContent = textoInicial;

    select.appendChild(inicial);

    opciones.forEach(opcion => {

        const option = document.createElement("option");

        option.value = opcion;
        option.textContent = opcion;

        select.appendChild(option);
    });
}

function prepararFiltros() {

    llenarSelect(
        "filtro-region",
        [...new Set(datos.map(f => f.REGION))].sort()
    );

    llenarSelect(
        "filtro-carretera",
        [...new Set(datos.map(f => f.CARRETERA))].sort()
    );
}

// =====================================================
// CONSULTAS
// =====================================================

function ejecutarConsulta() {

    const region = elemento("filtro-region")?.value || "";
    const carretera = elemento("filtro-carretera")?.value || "";
    const nivel = elemento("filtro-nivel")?.value || "";

    const desde = elemento("filtro-fecha-desde")?.value || "";
    const hasta = elemento("filtro-fecha-hasta")?.value || "";

    const exceso = elemento("filtro-exceso")?.value || "";

    if (desde && hasta && desde > hasta) {
        alert("La fecha inicial no puede ser posterior a la fecha final.");
        return;
    }

    datosConsultaFiltrados = datos.filter(fila => {

        if (region && fila.REGION !== region) return false;
        if (carretera && fila.CARRETERA !== carretera) return false;
        if (nivel && fila.NIVEL_EXCESO !== nivel) return false;
        if (desde && fila.FECHA_ISO < desde) return false;
        if (hasta && fila.FECHA_ISO > hasta) return false;

        if (
            exceso !== "" &&
            fila.EXCESO_VELOCIDAD < Number(exceso)
        ) {
            return false;
        }

        return true;
    });

    paginaConsultas = 1;

    mostrarConsultas();
}

// =====================================================
// LIMPIAR FILTROS
// =====================================================

function limpiarFiltros() {

    [
        "filtro-region",
        "filtro-carretera",
        "filtro-nivel",
        "filtro-fecha-desde",
        "filtro-fecha-hasta",
        "filtro-exceso"
    ].forEach(id => {

        if (elemento(id)) {
            elemento(id).value = "";
        }
    });

    datosConsultaFiltrados = [...datos];

    paginaConsultas = 1;

    mostrarConsultas();
}

// =====================================================
// MOSTRAR RESULTADOS DE CONSULTAS
// =====================================================

function mostrarConsultas() {

    const tabla = elemento("tabla-consultas");

    if (!tabla) return;

    tabla.innerHTML = "";

    const inicio = (paginaConsultas - 1) * FILAS_POR_PAGINA;

    datosConsultaFiltrados
        .slice(inicio, inicio + FILAS_POR_PAGINA)
        .forEach(fila => {

            const tr = document.createElement("tr");

            const valores = [
                fila.NRO_DETECCION,
                fechaLegible(fila.FECHA_PAPELETA),
                fila.REGION,
                fila.CARRETERA,
                formato(fila.LIMITE_VELOCIDAD),
                formato(fila.VELOCIDAD_DETECTADA),
                formato(fila.EXCESO_VELOCIDAD),
                fila.NIVEL_EXCESO
            ];

            valores.forEach(valor => {

                const td = document.createElement("td");
                td.textContent = valor ?? "-";
                tr.appendChild(td);
            });

            tabla.appendChild(tr);
        });

    const totalPaginas = Math.max(
        1,
        Math.ceil(datosConsultaFiltrados.length / FILAS_POR_PAGINA)
    );

    ponerTexto(
        "cantidad-resultados",
        `${formato(datosConsultaFiltrados.length)} registros encontrados`
    );

    ponerTexto(
        "pagina-actual",
        `Página ${paginaConsultas} de ${totalPaginas}`
    );

    if (elemento("pagina-anterior")) {
        elemento("pagina-anterior").disabled = paginaConsultas <= 1;
    }

    if (elemento("pagina-siguiente")) {
        elemento("pagina-siguiente").disabled =
            paginaConsultas >= totalPaginas;
    }
}

// =====================================================
// ESTADÍSTICAS
// =====================================================

function mostrarEstadisticas() {

    if (!datos.length) return;

    const carreteras = contarPor("CARRETERA");

    const principalesCarreteras = Object.entries(carreteras).slice(0, 10);

    crearGrafico(
        "grafico-carreteras",
        "bar",
        principalesCarreteras.map(item => item[0]),
        [{
            label: "Detecciones",
            data: principalesCarreteras.map(item => item[1])
        }]
    );

    const regionesVelocidad = promedioPor(
        "REGION",
        "VELOCIDAD_DETECTADA"
    );

    crearGrafico(
        "grafico-velocidades",
        "bar",
        regionesVelocidad.map(f => f.nombre),
        [{
            label: "Velocidad promedio (km/h)",
            data: regionesVelocidad.map(f => f.promedio)
        }]
    );

    const rangos = [
        "0-10",
        "11-20",
        "21-30",
        "31-40",
        "41-50",
        "51-60",
        "61-80",
        "Más de 80"
    ];

    const distribucion = new Array(rangos.length).fill(0);

    datos.forEach(fila => {

        const exceso = fila.EXCESO_VELOCIDAD;

        if (exceso <= 10) distribucion[0]++;
        else if (exceso <= 20) distribucion[1]++;
        else if (exceso <= 30) distribucion[2]++;
        else if (exceso <= 40) distribucion[3]++;
        else if (exceso <= 50) distribucion[4]++;
        else if (exceso <= 60) distribucion[5]++;
        else if (exceso <= 80) distribucion[6]++;
        else distribucion[7]++;
    });

    crearGrafico(
        "grafico-excesos",
        "bar",
        rangos,
        [{
            label: "Cantidad de detecciones",
            data: distribucion
        }]
    );

    const excesoCarretera = promedioPor(
        "CARRETERA",
        "EXCESO_VELOCIDAD"
    ).slice(0, 10);

    crearGrafico(
        "grafico-promedio-carretera",
        "bar",
        excesoCarretera.map(f => f.nombre),
        [{
            label: "Exceso promedio (km/h)",
            data: excesoCarretera.map(f => f.promedio)
        }]
    );
}

// =====================================================
// MAPA
// =====================================================

function obtenerPuntosValidos() {

    return datos.filter(fila =>

        Number.isFinite(fila.LATITUD) &&
        Number.isFinite(fila.LONGITUD) &&

        fila.LATITUD >= -19 &&
        fila.LATITUD <= 0 &&

        fila.LONGITUD >= -82 &&
        fila.LONGITUD <= -68
    );
}

function actualizarMapa() {

    if (!datos.length) return;

    const validos = obtenerPuntosValidos();

    ponerTexto(
        "total-puntos-mapa",
        `${formato(validos.length)} ubicaciones válidas`
    );

    if (!validos.length) return;

    const limites = validos.reduce((resultado, fila) => ({

        latMin: Math.min(resultado.latMin, fila.LATITUD),
        latMax: Math.max(resultado.latMax, fila.LATITUD),
        lonMin: Math.min(resultado.lonMin, fila.LONGITUD),
        lonMax: Math.max(resultado.lonMax, fila.LONGITUD)

    }), {

        latMin: Infinity,
        latMax: -Infinity,
        lonMin: Infinity,
        lonMax: -Infinity
    });

    ponerTexto("latitud-minima", formato(limites.latMin));
    ponerTexto("latitud-maxima", formato(limites.latMax));
    ponerTexto("longitud-minima", formato(limites.lonMin));
    ponerTexto("longitud-maxima", formato(limites.lonMax));

    if (!mapaCreado || !capaMapa) return;

    capaMapa.clearLayers();

    const paso = Math.max(
        1,
        Math.ceil(validos.length / MAX_PUNTOS_MAPA)
    );

    for (let i = 0; i < validos.length; i += paso) {

        const fila = validos[i];

        const marcador = L.circleMarker(
            [fila.LATITUD, fila.LONGITUD],
            {
                radius: 4,
                color: "#2457c5",
                fillColor: "#3478f6",
                fillOpacity: 0.55,
                weight: 1
            }
        );

        const popup = document.createElement("div");

        const campos = [
            ["Detección", fila.NRO_DETECCION],
            ["Región", fila.REGION],
            ["Carretera", fila.CARRETERA],
            ["Velocidad", formato(fila.VELOCIDAD_DETECTADA) + " km/h"],
            ["Límite", formato(fila.LIMITE_VELOCIDAD) + " km/h"],
            ["Exceso", formato(fila.EXCESO_VELOCIDAD) + " km/h"]
        ];

        campos.forEach(([nombre, valor]) => {

            const linea = document.createElement("p");
            const negrita = document.createElement("strong");

            negrita.textContent = nombre + ": ";

            linea.appendChild(negrita);

            linea.appendChild(
                document.createTextNode(String(valor ?? "-"))
            );

            popup.appendChild(linea);
        });

        marcador.bindPopup(popup);
        marcador.addTo(capaMapa);
    }
}

function crearMapa() {

    if (typeof L === "undefined") {
        console.error("Leaflet no está cargado.");
        return;
    }

    if (!elemento("mapa-peru")) return;

    if (mapaCreado) {
        mapa.invalidateSize();
        actualizarMapa();
        return;
    }

    mapa = L.map("mapa-peru").setView(
        [-9.19, -75.015],
        5
    );

    L.tileLayer(
        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
            attribution: "&copy; OpenStreetMap"
        }
    ).addTo(mapa);

    capaMapa = L.layerGroup().addTo(mapa);

    mapaCreado = true;

    actualizarMapa();
}

// =====================================================
// MACHINE LEARNING
// =====================================================

function mostrarMachineLearning() {

    if (!datos.length) return;

    crearGrafico(
        "grafico-modelos",
        "bar",
        ["K-Means", "AGNES"],
        [{
            label: "Coeficiente Silhouette",
            data: [0.7348, 0.7361]
        }]
    );

    const matriz = [
        [7094, 2460, 1973],
        [4019, 2367, 3463],
        [1429, 1898, 7301]
    ];

    crearGrafico(
        "grafico-knn",
        "bar",
        ["BAJO", "MEDIO", "ALTO"],
        [
            {
                label: "Predicción BAJO",
                data: matriz.map(fila => fila[0])
            },
            {
                label: "Predicción MEDIO",
                data: matriz.map(fila => fila[1])
            },
            {
                label: "Predicción ALTO",
                data: matriz.map(fila => fila[2])
            }
        ]
    );
}

// =====================================================
// BUSCAR EN EL EXPLORADOR
// =====================================================

function buscarEnDatos() {

    const busqueda = (
        elemento("buscar-dato")?.value || ""
    ).trim().toLowerCase();

    datosExploracionFiltrados = datos.filter(fila => {

        if (!busqueda) return true;

        return [
            fila.NRO_DETECCION,
            fila.FECHA_PAPELETA,
            fila.REGION,
            fila.CARRETERA,
            fila.LATITUD,
            fila.LONGITUD,
            fila.LIMITE_VELOCIDAD,
            fila.VELOCIDAD_DETECTADA,
            fila.FECHA_CORTE
        ].some(valor =>
            String(valor ?? "")
                .toLowerCase()
                .includes(busqueda)
        );
    });

    paginaDatos = 1;

    mostrarDatosCSV();
}

// =====================================================
// MOSTRAR DATOS
// =====================================================

function mostrarDatosCSV() {

    const tabla = elemento("tabla-datos");

    if (!tabla) return;

    tabla.innerHTML = "";

    const inicio = (paginaDatos - 1) * FILAS_POR_PAGINA;

    datosExploracionFiltrados
        .slice(inicio, inicio + FILAS_POR_PAGINA)
        .forEach(fila => {

            const tr = document.createElement("tr");

            const valores = [
                fila.NRO_DETECCION,
                fechaLegible(fila.FECHA_PAPELETA),
                fila.REGION,
                fila.CARRETERA,
                fila.LATITUD,
                fila.LONGITUD,
                fila.LIMITE_VELOCIDAD,
                fila.VELOCIDAD_DETECTADA,
                fechaLegible(fila.FECHA_CORTE)
            ];

            valores.forEach(valor => {

                const td = document.createElement("td");
                td.textContent = valor ?? "-";
                tr.appendChild(td);
            });

            tabla.appendChild(tr);
        });

    const totalPaginas = Math.max(
        1,
        Math.ceil(datosExploracionFiltrados.length / FILAS_POR_PAGINA)
    );

    ponerTexto(
        "cantidad-datos",
        `${formato(datosExploracionFiltrados.length)} registros encontrados`
    );

    ponerTexto(
        "datos-pagina",
        `Página ${paginaDatos} de ${totalPaginas}`
    );

    if (elemento("datos-anterior")) {
        elemento("datos-anterior").disabled = paginaDatos <= 1;
    }

    if (elemento("datos-siguiente")) {
        elemento("datos-siguiente").disabled =
            paginaDatos >= totalPaginas;
    }
}

// =====================================================
// DESCARGAR CSV
// =====================================================

function descargarCSV(registros, nombreArchivo) {

    if (!registros.length) {
        alert("No hay registros para descargar.");
        return;
    }

    const columnas = [
        "NRO_DETECCION",
        "FECHA_PAPELETA",
        "REGION",
        "CARRETERA",
        "LATITUD",
        "LONGITUD",
        "LIMITE_VELOCIDAD",
        "VELOCIDAD_DETECTADA",
        "FECHA_CORTE"
    ];

    const contenido = [
        columnas.join(";"),

        ...registros.map(fila =>
            columnas.map(columna => {

                const valor = String(fila[columna] ?? "");

                return `"${valor.replace(/"/g, '""')}"`;

            }).join(";")
        )

    ].join("\n");

    const blob = new Blob(
        ["\uFEFF" + contenido],
        {
            type: "text/csv;charset=utf-8;"
        }
    );

    const url = URL.createObjectURL(blob);

    const enlace = document.createElement("a");

    enlace.href = url;
    enlace.download = nombreArchivo;

    document.body.appendChild(enlace);

    enlace.click();

    enlace.remove();

    setTimeout(() => {
        URL.revokeObjectURL(url);
    }, 1000);
}

// =====================================================
// INICIAR PROGRAMA
// =====================================================

cargarSupabase();
