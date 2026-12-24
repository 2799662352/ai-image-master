import { LoadingManager } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { readModel, buffer, request } from './api'
import { cloneHy3dSceneTemplate, warmHy3dSceneTemplate } from './hy3dSceneCache'

export async function loadHy3dScene(id: string, fbx = false) {
  const cached = cloneHy3dSceneTemplate(id)
  if (cached) return cached
  const model = await warmHy3dSceneTemplate(id, async () => {
    const manager = new LoadingManager()
    manager.setURLModifier((uri) => {
      if (!/^(blob:|data:)/.test(uri)) throw Error('模型需要内嵌贴图')
      return uri
    })
    if (fbx) {
      const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js')
      const bytes = buffer(await request<Uint8Array>('fbx', { id }))
      // FBX sidecars must not trigger arbitrary local or remote fetches.
      manager.setURLModifier((uri) =>
        /^(blob:|data:)/.test(uri) ? uri : 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=',
      )
      return new FBXLoader(manager).parse(bytes, '')
    }
    const data = await readModel(id)
    const gltf = await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).parseAsync(data, '')
    gltf.scene.animations = gltf.animations
    return gltf.scene
  })
  if (!model) throw Error(fbx ? 'FBX 载入失败' : 'GLB 载入失败')
  return cloneHy3dSceneTemplate(id) ?? model
}
