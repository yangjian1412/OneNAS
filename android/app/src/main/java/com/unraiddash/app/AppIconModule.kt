package com.unraiddash.app

import android.content.ComponentName
import android.content.pm.PackageManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * 桌面图标切换：AndroidManifest 里有 4 个 activity-alias（LauncherDefault / Alt2 / Alt3 / Alt4），
 * 都带 MAIN/LAUNCHER filter 且 targetActivity=.MainActivity。切换 = 启用选中的 alias、禁用其余的。
 * 桌面图标由「当前启用的那个 alias」的 icon 决定，所以任何时刻必须恰好启用一个。
 */
class AppIconModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "AppIcon"

  private data class LauncherAlias(val variant: String, val alias: String, val manifestDefault: Boolean)

  companion object {
    // variant id -> alias 类名 -> manifest 里的默认启用状态（Default=true，其余 false）
    private val ALIASES = listOf(
      LauncherAlias("default", "LauncherDefault", true),
      LauncherAlias("alt2", "LauncherAlt2", false),
      LauncherAlias("alt3", "LauncherAlt3", false),
      LauncherAlias("alt4", "LauncherAlt4", false),
    )
  }

  private fun component(alias: String) =
      ComponentName(reactContext.packageName, "${reactContext.packageName}.$alias")

  private fun isEnabled(pm: PackageManager, entry: LauncherAlias): Boolean {
    return when (pm.getComponentEnabledSetting(component(entry.alias))) {
      PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
      PackageManager.COMPONENT_ENABLED_STATE_DISABLED -> false
      else -> entry.manifestDefault // DEFAULT = 跟随 manifest
    }
  }

  @ReactMethod
  fun getIconVariant(promise: Promise) {
    try {
      val pm = reactContext.packageManager
      val found = ALIASES.firstOrNull { isEnabled(pm, it) }
      promise.resolve(found?.variant ?: "default")
    } catch (e: Exception) {
      promise.reject("ERROR", e.message ?: "unknown")
    }
  }

  @ReactMethod
  fun setIconVariant(variant: String, promise: Promise) {
    try {
      val pm = reactContext.packageManager
      val target = ALIASES.firstOrNull { it.variant == variant }
      if (target == null) {
        promise.reject("BAD_VARIANT", "unknown icon variant: $variant")
        return
      }
      // 先启用目标、再禁用其余：任何时刻都至少有一个 LAUNCHER 入口，
      // 否则桌面会短暂找不到启动入口
      pm.setComponentEnabledSetting(
        component(target.alias),
        PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
        PackageManager.DONT_KILL_APP,
      )
      for (entry in ALIASES) {
        if (entry.variant == variant) continue
        pm.setComponentEnabledSetting(
          component(entry.alias),
          PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
          PackageManager.DONT_KILL_APP,
        )
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERROR", e.message ?: "unknown")
    }
  }
}
