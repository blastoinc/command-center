package dev.blasto.command.center

import android.app.*
import android.content.Intent
import android.os.Build
import android.speech.RecognizerIntent
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private lateinit var bridge: MethodChannel
    private var voice: MethodChannel.Result? = null
    private var known = emptySet<String>()

    override fun configureFlutterEngine(engine: FlutterEngine) {
        super.configureFlutterEngine(engine)
        bridge = MethodChannel(engine.dartExecutor.binaryMessenger, "dev.blasto.command.center/native")
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS"), 42)
        bridge.setMethodCallHandler { call, reply ->
            when (call.method) {
                "session" -> reply.success(getSharedPreferences("workspace", MODE_PRIVATE).getString("session", null))
                "listen" -> {
                    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.arguments as String)
                    voice = reply
                    try { startActivityForResult(intent, 43) }
                    catch (e: Exception) { voice = null; reply.error("voice", null, null) }
                }
                "attention" -> {
                    val manager = getSystemService(NotificationManager::class.java)
                    if (Build.VERSION.SDK_INT >= 26) {
                        manager.createNotificationChannel(NotificationChannel("urgent", "Command Center Mobile", NotificationManager.IMPORTANCE_HIGH))
                        val ids = mutableSetOf<String>()
                        for (item in call.argument<List<Map<String,Any>>>("items").orEmpty()) {
                            val id = item["id"] as String
                            ids.add(id)
                            if (known.contains(id) || !manager.areNotificationsEnabled()) continue
                            val action = Intent(this, MainActivity::class.java).putExtra("review", id)
                            val open = PendingIntent.getActivity(this, id.hashCode(), action, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                            manager.notify(id, 1, Notification.Builder(this, "urgent")
                                .setSmallIcon(android.R.drawable.ic_dialog_info)
                                .setContentTitle("Command Center Mobile").setContentText(item["title"] as String)
                                .setContentIntent(open).setAutoCancel(true)
                                .addAction(Notification.Action.Builder(null, call.argument<String>("open"), open).build()).build())
                        }
                        for (id in known - ids) manager.cancel(id, 1)
                        known = ids
                    }
                    reply.success(null)
                }
                else -> reply.notImplemented()
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.getStringExtra("review")?.let { bridge.invokeMethod("notification", it) }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 43) {
            voice?.success(data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull())
            voice = null
        }
    }
}
