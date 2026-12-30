export const cache = {
  get(key, fallback = null) {
    return safeReadJson(key, fallback);
  },
  set(key, value) {
    return safeWriteJson(key, value);
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  },
  getAttemptsHistory,
  saveAttemptRecord,
  getMistakeNotebook,
  upsertMistakesFromSession,
  clearMistakeEntry,
  exportAppBackup
};
