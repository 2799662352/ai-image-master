import { LoadingManager } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { readModel } from './api'
import { cloneHy3dSceneTemplate, warmHy3dSceneTemplate } from './hy3dSceneCache'

export async function loadHy3dScene(id: string) {
  const cached = cloneHy3dSceneTemplate(id)
  if (cached) return cached
  const model = await warmHy3dSceneTemplate(id, async () => {
    const data = await readModel(id)
    const manager = new LoadingManager()
    manager.setURLModifier((uri) => {
      if (!/^(blob:|data:)/.test(uri)) throw Error('模型需要内嵌贴图')
      return uri
    })
    const gltf = await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).parseAsync(data, '')
    return gltf.scene
  })
  if (!model) throw Error('GLB 载入失败')
  return cloneHy3dSceneTemplate(id) ?? model
}
