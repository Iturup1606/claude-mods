// Состояние сессии backup-guard: какие файлы уже сохранены в этой сессии и сколько копий сделано.
export type BackupDone = string[]

declare module 'claude-code' {
  interface PluginState {
    'backup-guard': { done: BackupDone; count: number }
  }
}
