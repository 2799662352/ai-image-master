/** 设置页「外部 MCP 接入」在主进程与渲染端之间传递的状态。刻意不含口令。 */
export interface ExternalMcpSnapshot {
  enabled: boolean
  /** 本次启动实际监听的地址;MCP 服务尚未起来时为 null。 */
  url: string | null
  /** false 表示默认端口被占、本次退到了临时端口,重启后地址可能再变。 */
  stablePort: boolean
}
