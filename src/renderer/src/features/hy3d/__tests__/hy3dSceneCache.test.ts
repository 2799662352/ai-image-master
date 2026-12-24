// Ported from the project’s Web canvas implementation (sora-ui #376, #379, #381).
/**
 * hy3dSceneCache 单测（2026-12-23 方案 C：场景模板秒开）。
 * 钉住：模板命中克隆共享几何/材质/贴图、克隆带共享标记（dispose 免死）、
 * 骨骼克隆重绑到克隆节点、LRU 数量淘汰、同 key 覆盖释放旧模板、
 * 预解析并发合并、失败静默、discard 释放。
 */
import * as THREE from 'three';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  putHy3dSceneTemplate,
  hasHy3dSceneTemplate,
  cloneHy3dSceneTemplate,
  cloneHy3dTemplate,
  hasHy3dSharedResources,
  discardHy3dSceneTemplate,
  clearHy3dSceneTemplates,
  warmHy3dSceneTemplate,
  estimateHy3dSceneBytes,
} from '../hy3dSceneCache';

const URL = (n: string) => `https://cos.example/models/${n}.glb?sign=x`;

function makeModel(): THREE.Object3D {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  const material = new THREE.MeshBasicMaterial({ color: 0xff0000 });
  const mesh = new THREE.Mesh(geometry, material);
  const root = new THREE.Group();
  root.add(mesh);
  return root;
}

beforeEach(() => {
  clearHy3dSceneTemplates();
});

describe('模板命中与克隆', () => {
  it('put 后 has=true；clone 共享几何/材质但节点独立', () => {
    const root = makeModel();
    expect(putHy3dSceneTemplate(URL('a'), root)).toBe(true);
    expect(hasHy3dSceneTemplate(URL('a'))).toBe(true);
    // 换签名同 key 命中。
    const clone = cloneHy3dSceneTemplate(URL('a').replace('sign=x', 'sign=y'));
    expect(clone).not.toBeNull();
    expect(clone).not.toBe(root);
    const srcMesh = root.children[0] as THREE.Mesh;
    const cloneMesh = clone!.children[0] as THREE.Mesh;
    expect(cloneMesh).not.toBe(srcMesh);
    expect(cloneMesh.geometry).toBe(srcMesh.geometry);
    expect(cloneMesh.material).toBe(srcMesh.material);
  });

  it('克隆带共享标记；未命中返回 null；非 http URL 不入库', () => {
    const clone = cloneHy3dTemplate(makeModel());
    expect(hasHy3dSharedResources(clone)).toBe(true);
    // userData 随 clone 复制：导演台内部再克隆同样免 dispose。
    expect(hasHy3dSharedResources(clone.clone())).toBe(true);
    expect(cloneHy3dSceneTemplate(URL('missing'))).toBeNull();
    expect(putHy3dSceneTemplate('blob:https://x/y', makeModel())).toBe(false);
    expect(hasHy3dSceneTemplate('blob:https://x/y')).toBe(false);
  });

  it('克隆体改材质/变换不影响模板和其它克隆', () => {
    putHy3dSceneTemplate(URL('a'), makeModel());
    const c1 = cloneHy3dSceneTemplate(URL('a'))!;
    const c2 = cloneHy3dSceneTemplate(URL('a'))!;
    const m1 = c1.children[0] as THREE.Mesh;
    m1.material = new THREE.MeshNormalMaterial();
    c1.position.x = 5;
    const m2 = c2.children[0] as THREE.Mesh;
    expect(m2.material).toBeInstanceOf(THREE.MeshBasicMaterial);
    expect(c2.position.x).toBe(0);
  });

  it('SkinnedMesh 克隆重绑骨骼到克隆节点（摆姿势不串台）', () => {
    const root = new THREE.Group();
    const bone = new THREE.Bone();
    root.add(bone);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(4), 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(4), 4));
    const skinned = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
    skinned.add(bone);
    skinned.bind(new THREE.Skeleton([bone]));
    root.add(skinned);
    putHy3dSceneTemplate(URL('rig'), root);
    const clone = cloneHy3dSceneTemplate(URL('rig'))!;
    const clonedSkinned = clone.children.find(o => (o as THREE.SkinnedMesh).isSkinnedMesh) as THREE.SkinnedMesh;
    const clonedBone = clonedSkinned.skeleton.bones[0];
    expect(clonedBone).not.toBe(bone);
    // 克隆骨骼在克隆树内。
    let found = false;
    clone.traverse(o => { if (o === clonedBone) found = true; });
    expect(found).toBe(true);
    // 动克隆骨骼不影响模板骨骼。
    clonedBone.quaternion.setFromEuler(new THREE.Euler(0.5, 0, 0));
    expect(bone.quaternion.x).toBe(0);
  });
});

describe('LRU / 覆盖 / discard', () => {
  it('超过 4 个按 LRU 淘汰最旧', () => {
    for (const n of ['a', 'b', 'c', 'd']) putHy3dSceneTemplate(URL(n), makeModel());
    // 访问 a 使其变最新。
    cloneHy3dSceneTemplate(URL('a'));
    putHy3dSceneTemplate(URL('e'), makeModel());
    expect(hasHy3dSceneTemplate(URL('b'))).toBe(false); // 最久未访问
    expect(hasHy3dSceneTemplate(URL('a'))).toBe(true);
    expect(hasHy3dSceneTemplate(URL('e'))).toBe(true);
  });

  it('同 key 覆盖：旧模板资源被 dispose', () => {
    const old = makeModel();
    const oldMesh = old.children[0] as THREE.Mesh;
    const spy = vi.spyOn(oldMesh.geometry, 'dispose');
    putHy3dSceneTemplate(URL('a'), old);
    putHy3dSceneTemplate(URL('a'), makeModel());
    expect(spy).toHaveBeenCalled();
  });

  it('discard 后未命中且资源释放', () => {
    const root = makeModel();
    const mesh = root.children[0] as THREE.Mesh;
    const spy = vi.spyOn(mesh.geometry, 'dispose');
    putHy3dSceneTemplate(URL('a'), root);
    discardHy3dSceneTemplate(URL('a'));
    expect(hasHy3dSceneTemplate(URL('a'))).toBe(false);
    expect(spy).toHaveBeenCalled();
  });

  it('estimateHy3dSceneBytes 统计几何 attribute 字节', () => {
    const root = makeModel();
    expect(estimateHy3dSceneBytes(root)).toBe(9 * 4);
  });
});

describe('warmHy3dSceneTemplate 预解析', () => {
  it('同 key 并发合并为一次 parse', async () => {
    let resolveParse!: (root: THREE.Object3D) => void;
    const parse = vi.fn(() => new Promise<THREE.Object3D>(r => { resolveParse = r; }));
    const p1 = warmHy3dSceneTemplate(URL('a'), parse);
    const p2 = warmHy3dSceneTemplate(URL('a'), parse);
    resolveParse(makeModel());
    await Promise.all([p1, p2]);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(hasHy3dSceneTemplate(URL('a'))).toBe(true);
  });

  it('parse 失败静默返回 null，不入库', async () => {
    const result = await warmHy3dSceneTemplate(URL('bad'), () => Promise.reject(new Error('parse fail')));
    expect(result).toBeNull();
    expect(hasHy3dSceneTemplate(URL('bad'))).toBe(false);
  });

  it('已有模板直接返回，不再 parse', async () => {
    putHy3dSceneTemplate(URL('a'), makeModel());
    const parse = vi.fn();
    await warmHy3dSceneTemplate(URL('a'), parse as never);
    expect(parse).not.toHaveBeenCalled();
  });
});