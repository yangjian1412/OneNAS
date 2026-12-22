import { NativeModules } from 'react-native'

export interface UpdateStatus {
  bytesDownloaded: number
  totalBytes: number
  status: 'pending' | 'running' | 'successful' | 'failed' | 'unknown' | string
  reason: string
}

interface UpdateModule {
  cleanupOldApks(): void
  downloadUpdateApk(url: string, fileName: string): Promise<number>
  queryUpdate(id: number): Promise<UpdateStatus>
  cancelUpdate(id: number): void
  installUpdate(id: number): Promise<boolean>
}

const module_: UpdateModule | undefined = NativeModules.UpdateModule

export function appUpdateAvailable(): boolean {
  return !!module_
}

/** App 内下载更新包（原生 UpdateModule，下载到应用专属目录，不进用户 Downloads） */
export function updateModule(): UpdateModule | undefined {
  return module_
}
