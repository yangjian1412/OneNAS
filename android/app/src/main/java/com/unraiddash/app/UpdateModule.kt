package com.unraiddash.app

import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableNativeMap
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

/**
 * App 内自更新：下载 GitHub release 的 APK 到应用专属目录（getExternalFilesDir/updates，
 * 不进用户 Downloads、不需要存储权限），完成后用 FileProvider 拉起系统安装器。
 * 下载实现与 DownloadManagerModule 同款（HttpURLConnection + .part 改名），公开 URL 无鉴权头。
 */
class UpdateModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {

  override fun getName() = "UpdateModule"

  private class Task {
    @Volatile var status = "pending"
    @Volatile var bytesDownloaded = 0L
    @Volatile var totalBytes = 0L
    @Volatile var fileName = ""
    @Volatile var reason = ""
    @Volatile var cancelled = false
  }

  private val nextId = AtomicLong(1)
  private val tasks = ConcurrentHashMap<Long, Task>()
  private val executor = Executors.newCachedThreadPool()

  private fun updatesDir(): File {
    val dir = context.getExternalFilesDir("updates") ?: File(context.filesDir, "updates")
    if (!dir.exists()) dir.mkdirs()
    return dir
  }

  /** 开始新下载前清掉旧的更新包，免得攒一堆 apk */
  @ReactMethod
  fun cleanupOldApks() {
    try {
      updatesDir().listFiles { f -> f.name.endsWith(".apk") || f.name.endsWith(".part") }
        ?.forEach { it.delete() }
    } catch (_: Exception) {
    }
  }

  @ReactMethod
  fun downloadUpdateApk(url: String, fileName: String, promise: Promise) {
    val id = nextId.getAndIncrement()
    val task = Task()
    task.fileName = fileName.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "update.apk" }
    tasks[id] = task
    executor.execute { download(id, task, url) }
    promise.resolve(id.toDouble())
  }

  private fun download(id: Long, task: Task, url: String) {
    var connection: HttpURLConnection? = null
    val directory = updatesDir()
    val target = File(directory, task.fileName)
    val partial = File(directory, "${task.fileName}.part")
    try {
      connection = URL(url).openConnection() as HttpURLConnection
      connection.connectTimeout = 15000
      connection.readTimeout = 60000
      connection.instanceFollowRedirects = true // GitHub release 下载会 302 到 objects.githubusercontent.com
      connection.connect()
      val responseCode = connection.responseCode
      if (responseCode !in 200..299) throw IllegalStateException("HTTP $responseCode")

      task.status = "running"
      task.totalBytes = connection.contentLengthLong
      BufferedInputStream(connection.inputStream).use { input ->
        FileOutputStream(partial, false).use { output ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            if (task.cancelled || Thread.currentThread().isInterrupted) throw InterruptedException()
            val count = input.read(buffer)
            if (count < 0) break
            output.write(buffer, 0, count)
            task.bytesDownloaded += count
          }
        }
      }
      if (target.exists()) target.delete()
      if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
        Files.move(partial.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
      } else if (!partial.renameTo(target)) {
        throw IllegalStateException("Cannot finalize download")
      }
      task.status = "successful"
    } catch (_: InterruptedException) {
      partial.delete()
      task.status = "failed"
      task.reason = "Cancelled"
    } catch (error: Exception) {
      partial.delete()
      task.status = "failed"
      task.reason = error.message ?: error.javaClass.simpleName
    } finally {
      connection?.disconnect()
      if (task.cancelled) tasks.remove(id)
    }
  }

  @ReactMethod
  fun queryUpdate(downloadId: Double, promise: Promise) {
    val task = tasks[downloadId.toLong()]
    val result = WritableNativeMap()
    if (task == null) {
      result.putInt("bytesDownloaded", 0)
      result.putInt("totalBytes", 0)
      result.putString("status", "unknown")
      result.putString("reason", "Task not found")
    } else {
      result.putDouble("bytesDownloaded", task.bytesDownloaded.toDouble())
      result.putDouble("totalBytes", task.totalBytes.toDouble())
      result.putString("status", task.status)
      result.putString("reason", task.reason)
    }
    promise.resolve(result)
  }

  @ReactMethod
  fun cancelUpdate(downloadId: Double) {
    val id = downloadId.toLong()
    tasks[id]?.cancelled = true
    try {
      tasks[id]?.fileName?.let { File(updatesDir(), it).delete() }
      File(updatesDir(), "${tasks[id]?.fileName}.part").delete()
    } catch (_: Exception) {
    }
    tasks.remove(id)
  }

  /** 下载完成后拉起系统安装器（需要 REQUEST_INSTALL_PACKAGES，用户可能取消安装） */
  @ReactMethod
  fun installUpdate(downloadId: Double, promise: Promise) {
    try {
      val task = tasks[downloadId.toLong()]
      if (task == null || task.status != "successful") {
        promise.reject("NOT_READY", "download not finished")
        return
      }
      val file = File(updatesDir(), task.fileName)
      if (!file.exists()) {
        promise.reject("NO_FILE", "apk not found on disk")
        return
      }
      val uri = FileProvider.getUriForFile(context, "${context.packageName}.updatefileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      context.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERROR", e.message ?: "unknown")
    }
  }
}
