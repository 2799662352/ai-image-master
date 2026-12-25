// Ported from the project’s Web canvas implementation (sora-ui #376, #379, #381).
import type { ModelJob } from '../../../../shared/hy3d';

export type Hy3dViewPreset = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

export const HY3D_VIEW_PRESETS: ReadonlyArray<{ id: Hy3dViewPreset; label: string }> = [
  { id: 'front', label: '正面' },
  { id: 'back', label: '背面' },
  { id: 'left', label: '左侧' },
  { id: 'right', label: '右侧' },
  { id: 'top', label: '顶部' },
  { id: 'bottom', label: '底部' },
];

/** 视角 → 单位方向（three.js 右手系：+Z 朝观察者 = 正面；+Y 上）。 */
export const HY3D_VIEW_DIRECTIONS: Record<Hy3dViewPreset, [number, number, number]> = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
};

/** 相机距离 = 包围球半径 × 该系数（保证整模型入画且留边）。 */
export const HY3D_VIEW_DISTANCE_FACTOR = 2.2;

export type Hy3dShadingMode = 'realistic' | 'clay' | 'wireframe' | 'normal' | 'uv';

export const HY3D_SHADING_MODES: ReadonlyArray<{ id: Hy3dShadingMode; label: string }> = [
  { id: 'realistic', label: '写实' },
  { id: 'clay', label: '灰模' },
  { id: 'wireframe', label: '线框' },
  { id: 'normal', label: '法线' },
  { id: 'uv', label: 'UV' },
];

export function hy3dLoadError(error: unknown) {
  const status = (error as { response?: { status?: number } })?.response?.status ?? (error as { status?: number })?.status;
  if (status === 401 || status === 403) return '模型地址访问被拒（HTTP ' + status + '），请刷新地址后重试';
  if (status === 404) return '找不到模型文件（HTTP 404）';
  if (status) return '模型下载失败（HTTP ' + status + '）';
  if (error instanceof TypeError || (error instanceof Error && /network|fetch|aborted/i.test(error.message))) {
    return '模型下载中断或跨域受限，请检查网络后重试';
  }
  return '无法解析模型，请检查 GLB 格式和文件完整性';
}

/** 存储状态必须基于真实产物，不能仅凭任务来源推断可下载。 */
export function hy3dStorageLabel(
  job: Pick<ModelJob, 'status' | 'transfer' | 'local' | 'localFbx' | 'files'> &
    Partial<Pick<ModelJob, 'localKind'>>,
) {
  const hasOutput = Boolean(job.local || job.localFbx || job.localKind || job.files.length);
  if (!hasOutput) {
    if (job.status === 'queued' || job.status === 'processing') return '生成中';
    if (job.status === 'uncertain') return '待核对';
    return '无产物';
  }
  if (job.transfer === 'failed') return '转存失败';
  if (job.transfer === 'pending') return '转存中';
  if (job.transfer === 'succeeded') return '已转存';
  return job.local || job.localFbx || job.localKind ? '已在本机' : '可下载';
}
