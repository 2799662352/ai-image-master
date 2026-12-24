declare module 'gltf-validator' {
  export function validateBytes(
    data: Uint8Array,
    opts: { maxIssues: number },
  ): Promise<{
    issues: {
      numErrors: number
      numWarnings: number
      messages: { code: string; message: string; severity: number; pointer?: string }[]
    }
    info?: {
      totalTriangleCount?: number
      totalVertexCount?: number
      animationCount?: number
      drawCallCount?: number
    }
  }>
}
