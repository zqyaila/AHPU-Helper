import { onScopeDispose, ref, shallowRef } from 'vue'

/** 每个数据源独立重试，只有最后一次请求能更新值、错误和加载态。 */
export function useResource<T>(initial: T) {
  const data = shallowRef<T>(initial)
  const loading = ref(false)
  const error = ref('')
  let generation = 0

  function clear() {
    generation++
    data.value = initial
    error.value = ''
    loading.value = false
  }

  async function load(read: () => Promise<T>, reset = false) {
    if (reset) clear()
    const active = ++generation
    loading.value = true
    error.value = ''
    try {
      const result = await read()
      if (active === generation) data.value = result
    } catch (err) {
      if (active === generation) error.value = err instanceof Error ? err.message || '加载失败' : String(err || '加载失败')
    } finally {
      if (active === generation) loading.value = false
    }
  }

  onScopeDispose(() => { generation++ })
  return { data, loading, error, load, clear }
}
