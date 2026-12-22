import { NativeModules } from 'react-native'

/** 桌面图标 variant id，与 AndroidManifest 的 activity-alias / AppIconModule 对应 */
export type AppIconVariant = 'default' | 'alt2' | 'alt3' | 'alt4'

interface AppIconModule {
  getIconVariant(): Promise<string>
  setIconVariant(variant: string): Promise<boolean>
}

const module_: AppIconModule | undefined = NativeModules.AppIcon

export function appIconAvailable(): boolean {
  return !!module_
}

/** 读取当前生效的图标（真值在 PackageManager 的组件启用状态里，不存 JS 侧） */
export async function getIconVariant(): Promise<AppIconVariant> {
  if (!module_) return 'default'
  try {
    const v = await module_.getIconVariant()
    return (['default', 'alt2', 'alt3', 'alt4'] as const).includes(v as AppIconVariant) ? (v as AppIconVariant) : 'default'
  } catch {
    return 'default'
  }
}

export async function setIconVariant(variant: AppIconVariant): Promise<void> {
  if (!module_) throw new Error('AppIcon 模块不可用')
  await module_.setIconVariant(variant)
}
