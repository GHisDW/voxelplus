import {
  AppSettings,
  CreateInstancePayload,
  DownloadProgressEvent,
  EnvironmentCheckResult,
  InstanceMetadata,
  JavaRuntime,
  LaunchResult,
  LogEntry,
  ModInfo,
  ModrinthProject,
  ModrinthVersion,
  ProcessStatus,
  ProcessStatusEvent,
  ResourcePackInfo,
  ShaderPackInfo,
  SystemScanResult,
  PlayerProfile,
  WalletState,
  WalletTransaction,
  AchievementDefinition,
  AchievementProgress,
  CosmeticDefinition,
  CosmeticEffect,
  CosmeticOwnership,
  VPackValidationResult,
  StockerRunResult,
  StockerSaveData,
  CookieClickerSaveData,
  ArcadeRewardResult,
  UpdateAssetInfo,
  UpdateInfo,
  UpdateInstallResult,
  UpdateProgressEvent,
  UpdateRuntimeInfo,
  JavaInstallProgressEvent,
  CloudAccountStatus,
  CloudAuthResult,
  CloudSyncResult
} from '../../../electron/types';

// Access the contextBridge exposed API
const electronApi = (window as any).voxelApi;

export const api = {
  // Settings
  getAppSettings: (): Promise<AppSettings> => electronApi.getAppSettings(),
  setAppSettings: (settings: Partial<AppSettings>): Promise<AppSettings> => electronApi.setAppSettings(settings),
  resetEverything: (): Promise<boolean> => electronApi.resetEverything(),

  // System & Environment
  scanSystem: (): Promise<SystemScanResult> => electronApi.scanSystem(),
  runEnvironmentCheck: (): Promise<EnvironmentCheckResult> => electronApi.runEnvironmentCheck(),
  getPlatform: (): Promise<string> => electronApi.getPlatform(),

  // Java
  scanJava: (): Promise<JavaRuntime[]> => electronApi.scanJava(),
  testJava: (path: string): Promise<JavaRuntime | null> => electronApi.testJava(path),
  installJava: (version: 8 | 17 | 21 | 25 = 21): Promise<{ success: boolean; runtime?: JavaRuntime; error?: string }> => electronApi.installJava(version),

  // Instances
  listInstances: (): Promise<InstanceMetadata[]> => electronApi.listInstances(),
  getInstance: (id: string): Promise<InstanceMetadata | null> => electronApi.getInstance(id),
  createInstance: (payload: CreateInstancePayload): Promise<InstanceMetadata> => electronApi.createInstance(payload),
  updateInstance: (id: string, updates: Partial<InstanceMetadata>): Promise<InstanceMetadata | null> => electronApi.updateInstance(id, updates),
  duplicateInstance: (id: string): Promise<InstanceMetadata | null> => electronApi.duplicateInstance(id),
  deleteInstance: (id: string): Promise<boolean> => electronApi.deleteInstance(id),
  openInstanceFolder: (id: string): Promise<boolean> => electronApi.openInstanceFolder(id),

  // Process Controls (PLAY / STOP)
  launchInstance: (id: string): Promise<LaunchResult> => electronApi.launchInstance(id),
  stopInstance: (id: string): Promise<boolean> => electronApi.stopInstance(id),
  getInstanceStatus: (id: string): Promise<ProcessStatus> => electronApi.getInstanceStatus(id),

  // Content (Mods, Resource Packs, Shaders)
  scanMods: (instanceId: string): Promise<ModInfo[]> => electronApi.scanMods(instanceId),
  toggleMod: (instanceId: string, filename: string, enable: boolean): Promise<boolean> => electronApi.toggleMod(instanceId, filename, enable),
  removeMod: (instanceId: string, filename: string): Promise<boolean> => electronApi.removeMod(instanceId, filename),
  scanResourcePacks: (instanceId: string): Promise<ResourcePackInfo[]> => electronApi.scanResourcePacks(instanceId),
  removeResourcePack: (instanceId: string, filename: string): Promise<boolean> => electronApi.removeResourcePack(instanceId, filename),
  scanShaders: (instanceId: string): Promise<ShaderPackInfo[]> => electronApi.scanShaders(instanceId),
  removeShader: (instanceId: string, filename: string): Promise<boolean> => electronApi.removeShader(instanceId, filename),
  importFile: (instanceId: string, filePath: string, type: 'mod' | 'resourcepack' | 'shader'): Promise<{ success: boolean; filename: string; error?: string }> => electronApi.importFile(instanceId, filePath, type),

  // Modrinth
  searchModrinth: (params: any): Promise<{ hits: ModrinthProject[]; total_hits: number }> => electronApi.searchModrinth(params),
  getModrinthProject: (slugOrId: string): Promise<ModrinthProject | null> => electronApi.getModrinthProject(slugOrId),
  getModrinthVersions: (slugOrId: string, loaders?: string[], gameVersions?: string[]): Promise<ModrinthVersion[]> => electronApi.getModrinthVersions(slugOrId, loaders, gameVersions),
  installModrinthContent: (instanceId: string, fileUrl: string, filename: string, title: string, type: 'mod' | 'resourcepack' | 'shader'): Promise<{ success: boolean; filename: string; error?: string }> => electronApi.installModrinthContent(instanceId, fileUrl, filename, title, type),

  // Logs
  getLogs: (instanceId?: string, levelFilter?: string, query?: string): Promise<LogEntry[]> => electronApi.getLogs(instanceId, levelFilter, query),
  clearLogs: (instanceId?: string): Promise<void> => electronApi.clearLogs(instanceId),
  exportLogs: (instanceId?: string): Promise<string> => electronApi.exportLogs(instanceId),
  writeLogsToFile: (instanceId: string | undefined, targetPath: string): Promise<boolean> => electronApi.writeLogsToFile(instanceId, targetPath),

  // Import / Export & VPack
  exportInstance: (instanceId: string, targetZipPath: string): Promise<boolean> => electronApi.exportInstance(instanceId, targetZipPath),
  importInstance: (zipPath: string, customName?: string): Promise<InstanceMetadata | null> => electronApi.importInstance(zipPath, customName),
  // Launcher updates
  getUpdateStatus: (): Promise<UpdateRuntimeInfo> => electronApi.getUpdateStatus(),
  checkForUpdates: (force?: boolean): Promise<UpdateInfo> => electronApi.checkForUpdates(force),
  downloadUpdate: (asset: UpdateAssetInfo): Promise<string> => electronApi.downloadUpdate(asset),
  installUpdate: (): Promise<UpdateInstallResult> => electronApi.installUpdate(),
  openReleasePage: (url?: string): Promise<boolean> => electronApi.openReleasePage(url),
  quitApp: (): Promise<boolean> => electronApi.quitApp(),

  validateVPack: (zipPath: string): Promise<VPackValidationResult> => electronApi.validateVPack(zipPath),
  convertModpack: (inputPath: string, outputPath: string): Promise<{ success: boolean; outputPath?: string; physicalFilesCount: number; remoteFilesCount: number; unresolvedCount: number; error?: string }> => electronApi.convertModpack(inputPath, outputPath),
  listRepositoryVPacks: (): Promise<any[]> => electronApi.listRepositoryVPacks(),
  purchaseVPack: (zipPath: string): Promise<{ success: boolean; instance?: InstanceMetadata; error?: string }> => electronApi.purchaseVPack(zipPath),

  // Player & Economy
  getPlayerProfile: (): Promise<PlayerProfile> => electronApi.getPlayerProfile(),
  updatePlayerProfile: (updates: Partial<PlayerProfile>): Promise<PlayerProfile> => electronApi.updatePlayerProfile(updates),
  getWallet: (): Promise<WalletState> => electronApi.getWallet(),
  getWalletTransactions: (): Promise<WalletTransaction[]> => electronApi.getWalletTransactions(),
  getAchievements: (): Promise<{ definitions: AchievementDefinition[]; progress: AchievementProgress[] }> => electronApi.getAchievements(),
  getCosmetics: (): Promise<{ catalogue: CosmeticDefinition[]; owned: CosmeticOwnership[]; effects: CosmeticEffect[] }> => electronApi.getCosmetics(),
  purchaseCosmetic: (cosmeticId: string): Promise<{ success: boolean; error?: string; wallet?: WalletState }> => electronApi.purchaseCosmetic(cosmeticId),
  equipCosmetic: (cosmeticId: string | null, effectId: string | null): Promise<PlayerProfile> => electronApi.equipCosmetic(cosmeticId, effectId),

  // Cloud Accounts
  getCloudStatus: (): Promise<CloudAccountStatus> => electronApi.getCloudStatus(),
  configureCloudApi: (url: string | null): Promise<CloudAccountStatus> => electronApi.configureCloudApi(url),
  cloudLogin: (username: string, password: string): Promise<CloudAuthResult> => electronApi.cloudLogin(username, password),
  cloudRegister: (username: string, password: string): Promise<CloudAuthResult> => electronApi.cloudRegister(username, password),
  cloudRecover: (username: string, code: string, newPassword: string): Promise<CloudAuthResult> => electronApi.cloudRecover(username, code, newPassword),
  cloudLogout: (): Promise<boolean> => electronApi.cloudLogout(),
  cloudSyncNow: (): Promise<CloudSyncResult> => electronApi.cloudSyncNow(),
  cloudListApiKeys: (): Promise<unknown[]> => electronApi.cloudListApiKeys(),
  cloudCreateApiKey: (label: string, scopes: string[]): Promise<{ apiKey: unknown; rawKey: string }> => electronApi.cloudCreateApiKey(label, scopes),
  cloudRevokeApiKey: (id: string): Promise<boolean> => electronApi.cloudRevokeApiKey(id),

  // Arcade
  getStockerData: (): Promise<StockerSaveData> => electronApi.getStockerData(),
  recordStockerRun: (run: StockerRunResult): Promise<ArcadeRewardResult> => electronApi.recordStockerRun(run),
  getCookieData: (): Promise<CookieClickerSaveData> => electronApi.getCookieData(),
  saveCookieData: (data: CookieClickerSaveData): Promise<ArcadeRewardResult> => electronApi.saveCookieData(data),

  // Dialogs
  selectFolderDialog: (): Promise<string | null> => electronApi.selectFolderDialog(),
  selectFileDialog: (filters?: any): Promise<string | null> => electronApi.selectFileDialog(filters),
  selectSaveFileDialog: (defaultName: string, filters?: any): Promise<string | null> => electronApi.selectSaveFileDialog(defaultName, filters),

  // Real-time Event Subscriptions
  onLog: (callback: (entry: LogEntry) => void) => electronApi.onLog(callback),
  onProcessStatus: (callback: (event: ProcessStatusEvent) => void) => electronApi.onProcessStatus(callback),
  onDownloadProgress: (callback: (event: DownloadProgressEvent) => void) => electronApi.onDownloadProgress(callback),
  onAchievementUnlocked: (callback: (data: { achievementName: string; rewardVP: number; isWinCondition: boolean }) => void) => electronApi.onAchievementUnlocked(callback),
  onUpdateProgress: (callback: (event: UpdateProgressEvent) => void) => electronApi.onUpdateProgress(callback),
  onJavaInstallProgress: (callback: (event: JavaInstallProgressEvent) => void) => electronApi.onJavaInstallProgress(callback)
};

