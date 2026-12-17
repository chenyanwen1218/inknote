/** 站内地址加上站点前缀（部署在 /inknote/ 这样的子路径下时要用）。站外地址原样返回 */
export function withBase(path: string): string {
  const base = import.meta.env.BASE_URL || '/'
  if (/^(https?:|data:|blob:|mailto:)/i.test(path)) return path
  return base.replace(/\/*$/, '/') + path.replace(/^\//, '')
}
