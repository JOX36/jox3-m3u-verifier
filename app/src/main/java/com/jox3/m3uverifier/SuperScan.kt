package com.jox3.m3uverifier

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Súper lista: prueba cientos o miles de canales en vivo de varias cuentas.
 *
 * La interfaz (superlist.js) arma el plan: qué direcciones probar y de qué cuenta es cada una.
 * Aquí se prueban (SignalProbe, versión rápida) con una conexión a la vez por cuenta, porque casi
 * todas las cuentas permiten una sola, y las cuentas van en paralelo. Cada resultado se guarda en
 * disco al momento: si el teléfono corta el proceso, al continuar se salta lo ya probado.
 */
object SuperScan {
    class Item(val index: Int, val acc: Int, val url: String)
    class Plan(val id: String, val quick: Boolean, val accCount: Int, val items: List<Item>)

    @Volatile var plan: Plan? = null
    @Volatile var running = false
    @Volatile var stopRequested = false
    @Volatile var startedAt = 0L
    @Volatile var finishedAt = 0L
    val done = AtomicInteger()
    val ok = AtomicInteger()
    private val doneIdx = HashSet<Int>()
    private val results = ArrayList<String>()           // "[índice,{medidas}]" en orden de llegada
    private var accDone = IntArray(0)
    private var accTotal = IntArray(0)
    private val lock = Any()

    private fun dir(ctx: Context) = File(ctx.filesDir, "superscan").apply { mkdirs() }
    private fun file(ctx: Context, id: String) = File(dir(ctx), id.replace(Regex("[^A-Za-z0-9_-]"), "_") + ".jsonl")

    /** Prepara un plan. Si es el mismo de antes (mismo id), recupera lo ya probado para no repetirlo. */
    fun prepare(ctx: Context, json: String): String {
        if (running) return "busy"
        val o = JSONObject(json)
        val id = o.getString("id")
        val arr = o.getJSONArray("items")
        val items = ArrayList<Item>(arr.length())
        for (i in 0 until arr.length()) {
            val it = arr.getJSONArray(i)               // [cuenta, dirección]
            items.add(Item(i, it.getInt(0), it.getString(1)))
        }
        val accCount = o.getInt("accounts")
        synchronized(lock) {
            plan = Plan(id, o.optBoolean("quick", true), accCount, items)
            results.clear(); doneIdx.clear(); done.set(0); ok.set(0)
            accDone = IntArray(accCount); accTotal = IntArray(accCount)
            items.forEach { accTotal[it.acc]++ }
            // Lo que ya estaba probado de este mismo plan.
            readFile(ctx, id).forEach { (i, res) ->
                if (i in items.indices && doneIdx.add(i)) {
                    results.add("[$i,$res]")
                    done.incrementAndGet()
                    accDone[items[i].acc]++
                    if (res.contains("\"ok\":true")) ok.incrementAndGet()
                }
            }
            // Planes viejos: solo se guarda el último.
            dir(ctx).listFiles()?.forEach { f -> if (f != file(ctx, id)) f.delete() }
        }
        stopRequested = false
        finishedAt = 0L
        return ""
    }

    fun pending(): List<Item> = synchronized(lock) { plan?.items?.filter { it.index !in doneIdx } ?: emptyList() }

    fun record(ctx: Context, item: Item, res: JSONObject) {
        val text = res.toString()
        synchronized(lock) {
            if (!doneIdx.add(item.index)) return
            results.add("[${item.index},$text]")
            done.incrementAndGet()
            accDone[item.acc]++
            if (res.optBoolean("ok")) ok.incrementAndGet()
            val id = plan?.id ?: return
            try { file(ctx, id).appendText("${item.index}\t$text\n") } catch (e: Exception) { }
        }
    }

    fun status(): String = synchronized(lock) {
        val p = plan
        JSONObject().apply {
            put("id", p?.id ?: "")
            put("running", running)
            put("total", p?.items?.size ?: 0)
            put("done", done.get())
            put("ok", ok.get())
            put("startedAt", startedAt)
            put("finishedAt", finishedAt)
            put("acc", JSONArray().apply { for (i in accDone.indices) put(JSONArray().put(accDone[i]).put(accTotal[i])) })
        }.toString()
    }

    /** Resultados desde la posición "from" (la interfaz los pide de a poco mientras avanza). */
    fun results(from: Int): String = synchronized(lock) {
        if (from >= results.size) "[]" else results.subList(from.coerceAtLeast(0), results.size).joinToString(",", "[", "]")
    }

    /** Lo guardado en disco de un plan, aunque la app se haya cerrado del todo. */
    fun saved(ctx: Context, id: String): String =
        readFile(ctx, id).joinToString(",", "[", "]") { (i, res) -> "[$i,$res]" }

    fun discard(ctx: Context) {
        if (running) return
        synchronized(lock) { plan = null; results.clear(); doneIdx.clear(); done.set(0); ok.set(0) }
        dir(ctx).listFiles()?.forEach { it.delete() }
    }

    private fun readFile(ctx: Context, id: String): List<Pair<Int, String>> {
        val f = file(ctx, id)
        if (!f.exists()) return emptyList()
        return try {
            f.readLines().mapNotNull { line ->
                val tab = line.indexOf('\t')
                if (tab <= 0) null else line.substring(0, tab).toIntOrNull()?.let { it to line.substring(tab + 1) }
            }.filter { it.second.startsWith("{") && it.second.endsWith("}") }
        } catch (e: Exception) { emptyList() }
    }
}

/** Servicio con aviso fijo: sigue probando con la pantalla apagada o la app en segundo plano. */
class SuperScanService : Service() {
    companion object {
        const val ACTION_STOP = "com.jox3.m3uverifier.SUPER_STOP"
        private const val CHANNEL = "super_scan"
        private const val NOTIF_ID = 4201
        private const val PAUSE_QUICK_MS = 250L
        private const val PAUSE_FULL_MS = 600L

        fun start(ctx: Context) {
            ContextCompat.startForegroundService(ctx, Intent(ctx, SuperScanService::class.java))
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var worker: Thread? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            SuperScan.stopRequested = true
            return START_NOT_STICKY
        }
        startInForeground(progressNotification())
        if (worker?.isAlive == true) return START_NOT_STICKY
        val plan = SuperScan.plan ?: run { stopSelf(); return START_NOT_STICKY }
        SuperScan.running = true
        SuperScan.stopRequested = false
        SuperScan.startedAt = System.currentTimeMillis()
        acquireLocks()
        worker = Thread { scan(plan) }.apply { name = "super-scan"; start() }
        return START_NOT_STICKY
    }

    private fun scan(plan: SuperScan.Plan) {
        val byAcc = SuperScan.pending().groupBy { it.acc }
        val pool = Executors.newFixedThreadPool(byAcc.size.coerceIn(1, 4))
        val pause = if (plan.quick) PAUSE_QUICK_MS else PAUSE_FULL_MS
        val cancelled = { SuperScan.stopRequested }
        // Una fila por cuenta: dentro de cada cuenta, un canal a la vez.
        byAcc.values.forEach { queue ->
            pool.execute {
                for (item in queue) {
                    if (SuperScan.stopRequested) break
                    val res = try {
                        if (plan.quick) SignalProbe.probeQuick(item.url, cancelled) else SignalProbe.probe(item.url, cancelled)
                    } catch (e: Throwable) { JSONObject().put("ok", false).put("error", "Error inesperado") }
                    if (res.optBoolean("cancelled")) break
                    SuperScan.record(this, item, res)
                    try { Thread.sleep(pause) } catch (e: InterruptedException) { break }
                }
            }
        }
        pool.shutdown()
        while (!pool.awaitTermination(2, TimeUnit.SECONDS)) notifyProgress()
        SuperScan.running = false
        SuperScan.finishedAt = System.currentTimeMillis()
        releaseLocks()
        val finished = SuperScan.done.get() >= plan.items.size
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        if (canNotify()) {
            try {
                (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_ID + 1, doneNotification(finished))
            } catch (e: Exception) { }
        }
        stopSelf()
    }

    // Android 15+: los servicios de este tipo tienen un tope de horas al día. Se guarda y se para.
    override fun onTimeout(startId: Int, fgsType: Int) {
        SuperScan.stopRequested = true
    }

    override fun onDestroy() {
        SuperScan.stopRequested = true
        releaseLocks()
        super.onDestroy()
    }

    // ═══ Aviso ═══

    private fun startInForeground(n: Notification) {
        ensureChannel()
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
        ServiceCompat.startForeground(this, NOTIF_ID, n, type)
    }

    private fun notifyProgress() {
        if (!canNotify()) return
        try { (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_ID, progressNotification()) } catch (e: Exception) { }
    }

    private fun openApp(): PendingIntent = PendingIntent.getActivity(
        this, 42, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    private fun progressNotification(): Notification {
        val total = SuperScan.plan?.items?.size ?: 0
        val done = SuperScan.done.get()
        val stop = PendingIntent.getService(
            this, 43, Intent(this, SuperScanService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Armando súper lista")
            .setContentText("Probados ${fmt(done)} de ${fmt(total)} canales · ${fmt(SuperScan.ok.get())} con señal")
            .setProgress(total.coerceAtLeast(1), done, total == 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openApp())
            .addAction(0, "Detener", stop)
            .build()
    }

    private fun doneNotification(finished: Boolean): Notification =
        NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(if (finished) "Súper lista lista" else "Súper lista en pausa")
            .setContentText(
                if (finished) "${fmt(SuperScan.ok.get())} canales con señal. Ábrela para guardar el archivo M3U."
                else "Probados ${fmt(SuperScan.done.get())} canales. Ábrela para continuar."
            )
            .setAutoCancel(true)
            .setContentIntent(openApp())
            .build()

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Súper lista", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Progreso mientras se prueban los canales de la súper lista"
            })
        }
    }

    private fun canNotify() = ExpiryAlerts.canNotify(this)
    private fun fmt(n: Int) = String.format(java.util.Locale.forLanguageTag("es-CO"), "%,d", n)

    // ═══ Que el teléfono no se duerma mientras prueba ═══

    @SuppressLint("WakelockTimeout")
    private fun acquireLocks() {
        try {
            wakeLock = (getSystemService(POWER_SERVICE) as PowerManager)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jox3:superscan").apply { acquire(8 * 60 * 60 * 1000L) }
        } catch (e: Exception) { }
        try {
            @Suppress("DEPRECATION")
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
            wifiLock = (applicationContext.getSystemService(WIFI_SERVICE) as WifiManager)
                .createWifiLock(mode, "jox3:superscan").apply { acquire() }
        } catch (e: Exception) { }
    }

    private fun releaseLocks() {
        try { wakeLock?.takeIf { it.isHeld }?.release() } catch (e: Exception) { }
        try { wifiLock?.takeIf { it.isHeld }?.release() } catch (e: Exception) { }
        wakeLock = null; wifiLock = null
    }
}
