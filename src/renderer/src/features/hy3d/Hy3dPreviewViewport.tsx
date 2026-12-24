// Ported from the project’s Web canvas implementation (sora-ui #376, #379, #381).
import { buildShaderGrid, type ShaderGrid } from '../../components/shared/image-editors/director/directorGrid';
import { disposeShading, shadingMaterial, type ShadingResources } from './hy3dShading';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import * as THREE from 'three';
import {clone as cloneSkeleton} from 'three/addons/utils/SkeletonUtils.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { hy3dLoadError } from './hy3dPreviewModel';
import { loadHy3dScene } from './loadHy3dScene';
import { cloneHy3dSceneTemplate, hasHy3dSharedResources } from './hy3dSceneCache';
import { ViewHelper } from 'three/addons/helpers/ViewHelper.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  HY3D_VIEW_DIRECTIONS,
  type Hy3dShadingMode,
  type Hy3dViewPreset,
} from './hy3dPreviewModel';

export interface Hy3dViewportHandle {
  setView(view: Hy3dViewPreset): void;
  setShading(mode: Hy3dShadingMode): void;
  snapshot(): Promise<Blob>;
  getModel(): THREE.Object3D;
  configure(options: ViewerOptions): void;
  transport(clip:number,play:boolean,speed:number,seek?:number):void;
  skeleton(show:boolean):void;
  adjustPbr(temperature:number):void;
}

export interface ViewerOptions { grid: boolean; spin: boolean; exposure: number }
export interface MeshStats { vertices: number; triangles: number; uv: boolean; bones:number; clips:{name:string;duration:number}[] }

interface Props {
  modelUrl: string;
  fbx?:boolean;
  onTime?:(t:number)=>void;
  onLoaded: (stats: MeshStats) => void;
  onMove: () => void;
  onError?: (message: string) => void;
}

interface MeshRecord {
  mesh: THREE.Mesh;
  original: THREE.Material | THREE.Material[];
}

interface ViewerState extends ShadingResources {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  orbit: OrbitControls;
  frameId: number;
  center: THREE.Vector3;
  size: THREE.Vector3;
  grid: ShaderGrid;
  axes: ViewHelper;
  root?: THREE.Object3D;
  fitted?: Hy3dViewPreset;
  draw: () => void;
  meshes: MeshRecord[];
  mixer?:THREE.AnimationMixer;
  active?:THREE.AnimationAction;
  helper?:THREE.SkeletonHelper;
  tinted?: Map<THREE.Material,THREE.Material>;
  disposed: boolean;
}

function applyShading(state: ViewerState, mode: Hy3dShadingMode): void {
  const override = shadingMaterial(state, mode);
  for (const { mesh, original } of state.meshes) {
    mesh.material = mode === 'uv' && !mesh.geometry.attributes.uv ? original : override ?? original;
  }
}

function placeCamera(s: ViewerState, view: Hy3dViewPreset) {
  s.fitted = view;
  const dir = new THREE.Vector3(...HY3D_VIEW_DIRECTIONS[view]);
  const { camera, orbit, size, center } = s;
  const width = dir.x ? size.z : size.x;
  const height = dir.y ? size.z : size.y;
  const depth = dir.x ? size.x : dir.y ? size.y : size.z;
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  const distance = depth / 2 + Math.max(width / camera.aspect, height) * 0.56 / Math.tan(halfFov);
  // 清掉上一视角残留的惯性，保持 OrbitControls 的世界上轴不变。
  const spinning = orbit.autoRotate;
  orbit.autoRotate = orbit.enableDamping = false;
  orbit.update();
  s.axes.animating = false;
  camera.position.copy(center).addScaledVector(dir, distance);
  orbit.target.copy(center);
  orbit.update();
  orbit.enableDamping = true;
  orbit.autoRotate = spinning;
  s.draw();
}

function disposeRoot(root: THREE.Object3D) {
  // 场景模板克隆：几何/材质/贴图归 hy3dSceneCache 模板持有，这里不能销毁。
  if (hasHy3dSharedResources(root)) return;
  const textures = new Set<THREE.Texture>();
  root.traverse(obj => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const mat of [mesh.material].flat()) {
      for (const value of Object.values(mat)) if (value instanceof THREE.Texture) textures.add(value);
      mat.dispose();
    }
  });
  textures.forEach(tex => {
    tex.dispose();
    (tex.image as ImageBitmap | undefined)?.close?.();
  });
}

const Hy3dPreviewViewport = forwardRef<Hy3dViewportHandle, Props>(function Hy3dPreviewViewport(props, ref) {
  const mountRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<ViewerState | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const { modelUrl } = props;

  useImperativeHandle(ref, () => ({
    setView(view) { if (stateRef.current) placeCamera(stateRef.current, view); },
    setShading(mode) {
      const s = stateRef.current;
      if (s) { applyShading(s, mode); s.draw(); }
    },
    transport(index,play,speed,seek){
      const s=stateRef.current
      const clip=s?.root?.animations[index]
      if(!s?.root||!clip)return
      s.mixer??=new THREE.AnimationMixer(s.root)
      if(s.active?.getClip()!==clip){
        s.mixer.stopAllAction()
        s.active=s.mixer.clipAction(clip).reset().play()
      }
      const action=s.active
      action.paused=!play;action.timeScale=speed
      if(seek!==undefined)action.time=Math.min(clip.duration,Math.max(0,seek))
      s.mixer.update(0);s.draw()
    },
    skeleton(show){
      const s=stateRef.current
      if(!s?.root)return
      if(show&&!s.helper){
        s.helper=new THREE.SkeletonHelper(s.root)
        s.helper.renderOrder=1000
        const mat=s.helper.material as THREE.LineBasicMaterial
        mat.depthTest=false;mat.depthWrite=false;mat.transparent=true
        s.scene.add(s.helper)
      }
      if(s.helper)s.helper.visible=show
      s.draw()
    },
    adjustPbr(temperature){
      const s=stateRef.current
      if(!s)return
      for(const mat of s.tinted?.values()??[])mat.dispose()
      const tinted=s.tinted=new Map<THREE.Material,THREE.Material>()
      const adjust=(original:THREE.Material)=>{
        if(!temperature)return original
        if(!tinted.has(original)){
          const m=original.clone() as THREE.MeshStandardMaterial
          m.color?.multiply(new THREE.Color(1+temperature*.032,1,1-temperature*.032))
          tinted.set(original,m)
        }
        return tinted.get(original)!
      }
      for(const {mesh,original} of s.meshes)mesh.material=Array.isArray(original)?original.map(adjust):adjust(original)
      s.draw()
    },
    getModel() {
      const state = stateRef.current!
      // 独立对象树用于导出，恢复原材质。复用只读几何，不改当前着色。
      const copy = cloneSkeleton(state.root!)
      let i = 0
      copy.traverse(o => {
        if ((o as THREE.Mesh).isMesh) {
          const raw=state.meshes[i++].original
          const restore=(m:THREE.Material)=>state.tinted?.get(m)??m
          ;(o as THREE.Mesh).material=Array.isArray(raw)?raw.map(restore):restore(raw)
        }
      })
      return copy
    },
    configure({ grid, spin, exposure }) {
      const s = stateRef.current;
      if (!s) return;
      s.grid.mesh.visible = grid;
      s.orbit.autoRotate = spin;
      if (spin) s.fitted = undefined;
      s.renderer.toneMappingExposure = exposure;
      s.draw();
    },
    async snapshot() {
      const { renderer, scene, camera, draw } = stateRef.current!;
      renderer.render(scene, camera);
      const result = new Promise<Blob>((resolve, reject) =>
        renderer.domElement.toBlob(blob => blob ? resolve(blob) : reject(new Error('截图失败')), 'image/png'));
      draw();
      return result;
    },
  }), []);

  useEffect(() => {
    const mount = mountRef.current!;
    let dispose = () => {};
    try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    mount.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const backdrop = document.createElement('canvas');
    backdrop.width = backdrop.height = 512;
    const ctx = backdrop.getContext('2d')!;
    const gradient = ctx.createRadialGradient(256, 200, 0, 256, 200, 360);
    gradient.addColorStop(0, '#303033');
    gradient.addColorStop(1, '#0c0c0e');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 512, 512);
    const bg = new THREE.CanvasTexture(backdrop);
    bg.colorSpace = THREE.SRGBColorSpace;
    scene.background = bg;
    const room = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(room, 0.04);
    scene.environment = env.texture;
    room.dispose();
    pmrem.dispose();
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(3, 5, 4);
    const grid = buildShaderGrid();
    const uniforms = grid.material.uniforms;
    uniforms.uMinorStep.value = 0.125;
    uniforms.uMajorStep.value = 0.625;
    uniforms.uMinorColor.value.setHex(0x969699);
    uniforms.uMajorColor.value.setHex(0xa3a3a6);
    uniforms.uFadeStart.value = 1.2;
    uniforms.uFadeEnd.value = 5;
    uniforms.uOpacityMul.value = 0.62;
    grid.material.side = THREE.FrontSide;
    scene.add(grid.mesh, key, new THREE.AmbientLight(0xffffff, 0.35));

    const camera = new THREE.PerspectiveCamera(36, 1, 0.005, 100);
    camera.position.set(0, 1, 3);
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.autoRotateSpeed = 3;
    orbit.dampingFactor = 0.12;
    orbit.minDistance = 0.025;
    const axes = new ViewHelper(camera, renderer.domElement);
    axes.location.top = 0;
    axes.setLabels('X', 'Y', 'Z');
    axes.traverse(child => {
      const sprite = child as THREE.Sprite;
      if (!sprite.isSprite || sprite.material.opacity >= 1) return;
      // ViewHelper 默认背向端点为黑色，暗背景上改用淡灰。
      // three r180+ 可能用 OffscreenCanvas；getContext 失败时跳过改色，不能让整个视口初始化抛掉。
      const map = sprite.material.map;
      const image = map?.image as { getContext?: (id: '2d') => CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null; width?: number; height?: number } | undefined;
      const ctx = image?.getContext?.('2d');
      if (!map || !ctx || !image) return;
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = '#c8cacf';
      ctx.fillRect(0, 0, image.width ?? 0, image.height ?? 0);
      sprite.material.opacity = 0.62;
      map.needsUpdate = true;
    });
    axes.center = orbit.target;
    const s: ViewerState = {
      renderer, scene, camera, orbit, grid, axes, frameId: 0, center: new THREE.Vector3(),
      size: new THREE.Vector3(), meshes: [], shadingCache: {}, uvTexture: null, disposed: false,
      draw() {
        if (!s.disposed && !s.frameId) s.frameId = requestAnimationFrame(render);
      },
    };
    stateRef.current = s;
    let previous = 0;
    function render(time: number) {
      s.frameId = 0;
      const delta = Math.min(0.05, (time - previous) / 1000);
      previous = time;
      if(s.mixer&&s.active&&!s.active.paused){
        s.mixer.update(delta)
        latest.current.onTime?.(s.active.time)
      }
      if (axes.animating) axes.update(delta);
      else orbit.update(delta);
      renderer.render(scene, camera);
      renderer.autoClear = false;
      axes.render(renderer);
      renderer.autoClear = true;
      if (axes.animating || orbit.autoRotate || (s.active&&!s.active.paused)) s.draw();
    }
    function onAxis(e: MouseEvent) {
      const rect = renderer.domElement.getBoundingClientRect();
      if (e.clientX >= rect.right - 128 && e.clientY <= rect.top + 128 && axes.handleClick(e)) {
        latest.current.onMove();
        s.draw();
      }
    }
    renderer.domElement.addEventListener('click', onAxis);
    orbit.addEventListener('change', s.draw);
    orbit.addEventListener('start', () => { axes.animating = false; s.fitted = undefined; latest.current.onMove(); });
    function resize() {
      const w = mount.clientWidth, h = mount.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      const previousAspect=camera.aspect
      camera.aspect = w / h;
      if(s.root&&!s.fitted){
        const factor=Math.max(1,1.35/camera.aspect)/Math.max(1,1.35/previousAspect)
        camera.position.sub(orbit.target).multiplyScalar(factor).add(orbit.target)
      }
      camera.updateProjectionMatrix();
      if (s.fitted) placeCamera(s, s.fitted);
      else s.draw();
    }
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(mount);
    function mountModel(root: THREE.Object3D) {
      try {
        s.root = root;
        const box = new THREE.Box3().setFromObject(root);
        if(box.isEmpty()){
          root.updateMatrixWorld(true)
          root.traverse(child=>{if((child as THREE.Bone).isBone)box.expandByPoint(child.getWorldPosition(new THREE.Vector3()))})
        }
        const size = box.getSize(s.size);
        const scale = 2 / Math.max(size.x, size.y, size.z);
        if (!Number.isFinite(scale)) throw new Error('Invalid bounds');
        // 只变换容器，导出时保留原模型尺寸和坐标。
        const frame = new THREE.Group();
        frame.add(root);
        frame.scale.setScalar(scale);
        frame.position.copy(box.getCenter(new THREE.Vector3())).multiplyScalar(-scale);
        size.multiplyScalar(scale);
        frame.position.y += size.y / 2;
        scene.add(frame);
        s.center.set(0, size.y / 2, 0);
        root.animations=root.animations.filter(c=>c.duration>0&&c.tracks.length>0)
        const stats:MeshStats = { vertices: 0, triangles: 0, uv: false,bones:0,clips:root.animations.map((c,i)=>({name:c.name||'动作 '+(i+1),duration:c.duration})) };
        root.traverse(obj => {
          if((obj as THREE.Bone).isBone)stats.bones++
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          s.meshes.push({ mesh, original: mesh.material });
          const g = mesh.geometry;
          stats.vertices += g.attributes.position.count;
          stats.triangles += Math.floor((g.index?.count ?? g.attributes.position.count) / 3);
          stats.uv ||= !!g.attributes.uv;
        });
        if (!stats.triangles&&!stats.bones) throw new Error('No mesh');
        if(!stats.triangles&&stats.bones){
          s.helper=new THREE.SkeletonHelper(root)
          scene.add(s.helper)
        }
        placeCamera(s, 'front');
        orbit.autoRotate = false;
        const d = camera.position.distanceTo(s.center);
        camera.position.copy(s.center).addScaledVector(new THREE.Vector3(.46,.28,1).normalize(),d*1.13);
        orbit.update();
        s.fitted = undefined;
        cancelAnimationFrame(s.frameId);
        render(performance.now());
        latest.current.onLoaded(stats);
      } catch (err) {
        if (!s.disposed) latest.current.onError?.(hy3dLoadError(err));
      }
    }

    // 模板已就绪（生成完成预解析 / 上次打开入缓存）：同步挂载，首帧即模型，无加载动画。
    const warm = cloneHy3dSceneTemplate(modelUrl);
    if (warm) mountModel(warm);
    else void loadHy3dScene(modelUrl,props.fbx).then(root => {
      if (s.disposed) { disposeRoot(root); return; }
      mountModel(root);
    }).catch(err => {
      if (!s.disposed) latest.current.onError?.(hy3dLoadError(err));
    });

    dispose = () => {
      s.disposed = true;
      cancelAnimationFrame(s.frameId);
      observer.disconnect();
      renderer.domElement.removeEventListener('click', onAxis);
      orbit.dispose();
      axes.dispose();
      grid.dispose();
      applyShading(s, 'realistic');
      s.mixer?.stopAllAction()
      s.helper?.dispose()
      for(const mat of s.tinted?.values()??[])mat.dispose()
      if (s.root) disposeRoot(s.root);
      disposeShading(s);
      bg.dispose();
      env.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      stateRef.current = null;
    };
    } catch (err) {
      latest.current.onError?.(hy3dLoadError(err));
    }
    return () => dispose();
  }, [modelUrl,props.fbx]);
  return <div ref={mountRef} data-testid="hy3d-preview-viewport" style={{ width: '100%', height: '100%' }} />;
});

export default Hy3dPreviewViewport;
