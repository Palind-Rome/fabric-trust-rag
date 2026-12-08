/**
 * 本机偏好存储（当前机构身份、数据源模式）。
 * 隐私模式或禁用站点数据时 localStorage 可能不可用，读写失败一律按「无记录」处理。
 */
export function readPreference<T extends string>(key: string, guard: (value: unknown) => value is T): T | null {
  try {
    const value = window.localStorage.getItem(key);
    return guard(value) ? value : null;
  } catch {
    return null;
  }
}

export function writePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 存储不可用时只影响刷新后的偏好恢复，不影响当前会话
  }
}
