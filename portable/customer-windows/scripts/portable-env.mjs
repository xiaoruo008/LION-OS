import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { existsSync } from 'node:fs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home=path.join(root,'customer-data');
const acceptance=process.argv[2]==='start' && process.argv.includes('--offline')
  ? process.argv.map(a=>/^--self-check=(run-[a-zA-Z0-9]{6})\.(create|recover)$/.exec(a)).find(Boolean):undefined;
export const data=acceptance?path.join(home,'acceptance',acceptance[1],'sample'):home;
export const stack = path.join(root, 'runtime', 'local-stack');
export const node = path.join(root, 'runtime', 'node', 'node.exe');
export const electron = path.join(root, 'runtime', 'electron', 'electron.exe');
export const python = path.join(stack, 'python', 'python.exe');
export const ffmpeg = path.join(stack, 'runtimes', 'ffmpeg', 'ffmpeg-9.1-essentials_build', 'bin');
export const hermes = path.join(root, 'runtime', 'hermes');
export const llama = path.join(stack, 'runtimes', 'llama-cpu');
export const llamaCuda = path.join(stack, 'runtimes', 'llama-cuda');
export const visionCuda = path.join(stack, 'runtimes', 'llama-vision-cuda');
export const visionVulkan = path.join(stack, 'runtimes', 'llama-vision-vulkan');
export const visionCpu = path.join(stack, 'runtimes', 'llama-vision-cpu');
export const ctranslateCuda = path.join(stack, 'runtimes', 'ctranslate2-cuda');
export const nvencCompatibility = path.join(stack, 'runtimes', 'ffmpeg-nvenc', 'ffmpeg.exe');
export const localModel = 'qwen2.5-1.5b-instruct-q4_k_m.gguf';
export const highTextModel = 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf';
export const highVisionModel = 'models/vlm/Qwen3VL-4B-Instruct-Q4_K_M.gguf';
export const highVisionProjector = 'models/vlm/mmproj-Qwen3VL-4B-Instruct-F16.gguf';
export const highVisionModelLite = 'models/vlm/Qwen3VL-2B-Instruct-Q4_K_M.gguf';
export const highVisionProjectorLite = 'models/vlm/mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf';
export const windows = process.env.SystemRoot || path.join(process.env.SystemDrive || 'C:', 'Windows');

export function deploymentEnv(hardware, { forceCpu = false, offline = false } = {}) {
  const system = path.join(windows, 'System32');
  const freeVram = Math.max(0, ...(hardware?.nvidia ?? []).map(gpu => gpu.freeMiB || 0));
  const useCuda = !forceCpu && freeVram >= 3072 && (existsSync(path.join(llamaCuda, 'llama-cli.exe')) || existsSync(path.join(visionCuda,'llama-cli.exe')));
  const textGpu=existsSync(path.join(llamaCuda, 'llama-cli.exe'))?llamaCuda:visionCuda;
  const useHighText = useCuda && freeVram >= 6144 && existsSync(path.join(stack, 'models', 'llm', highTextModel));
  // 视觉运行时：优先 Vulkan 构建（新版 llama.cpp 才认 qwen3vl 架构），其次 CUDA 构建。
  const visionGpu = existsSync(path.join(visionVulkan, 'llama-mtmd-cli.exe')) ? visionVulkan : visionCuda;
  // 模型能力阶梯：4B 在结构化判定上稳定，2B 仅作退档。
  const [visionModel, visionProjector] = existsSync(path.join(stack, highVisionModel)) &&
    existsSync(path.join(stack, highVisionProjector))
    ? [highVisionModel, highVisionProjector]
    : [highVisionModelLite, highVisionProjectorLite];
  const useHighVision = useCuda && freeVram >= 4096 && existsSync(path.join(stack, visionModel)) &&
    existsSync(path.join(stack, visionProjector)) && existsSync(path.join(visionGpu, 'llama-mtmd-cli.exe')) &&
    existsSync(path.join(visionCpu, 'llama-mtmd-cli.exe'));
  const cpuVision = !useHighVision && existsSync(path.join(visionCpu, 'llama-mtmd-cli.exe')) &&
    existsSync(path.join(stack, highVisionModelLite)) && existsSync(path.join(stack, highVisionProjectorLite));
  const workerCuda = !forceCpu && freeVram >= 5120 && existsSync(path.join(ctranslateCuda, 'cudnn64_9.dll'));
  const base = {};
  for (const name of [
    'SystemRoot', 'windir', 'ComSpec', 'SystemDrive', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)',
    'CommonProgramFiles', 'USERNAME', 'USERDOMAIN', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'PATHEXT',
  ]) if (process.env[name]) base[name] = process.env[name];
  return {
    ...base,
    ...((offline || process.env.LION_ORDER_BOARD==='1') && !acceptance && /^[0-9a-f]{64}$/.test(process.env.LION_ORDER_SESSION??'') ?
      {LION_ORDER_SESSION:process.env.LION_ORDER_SESSION,
        ...(process.env.LION_AUTOMATION==='1'&&process.env.LION_ORDER_BOARD==='1'&&process.env.LION_REVIEW_WITNESS==='1' ?
          {LION_AUTOMATION:'1',LION_ORDER_BOARD:'1',LION_REVIEW_WITNESS:'1'}:{}),
        ...(!offline&&process.env.LION_ORDER_BOARD==='1'&&process.env.LION_SESSION_LONGXIA?{LION_SESSION_LONGXIA:process.env.LION_SESSION_LONGXIA}:{})} : {}),
    ...(acceptance && offline ? {LION_OFFLINE_ACCEPTANCE:acceptance[2]} : {}),
    PATH: [system, windows, path.join(system, 'Wbem'), path.join(system, 'WindowsPowerShell', 'v1.0'), ffmpeg,
      ...(workerCuda ? [ctranslateCuda] : [])].join(';'),
    TEMP: path.join(data, 'tmp'), TMP: path.join(data, 'tmp'),
    USERPROFILE: path.join(data, 'profile'), HOME: path.join(data, 'profile'),
    LOCALAPPDATA: path.join(data, 'profile', 'Local'), APPDATA: path.join(data, 'profile', 'Roaming'),
    LION_APP_DATA: data, LION_DATA_ROOT: path.join(data, 'data'), LION_LOGS_ROOT: path.join(data, 'logs'),
    LION_WORKSPACE_ROOT: data, LION_ASSETS_ROOT: stack, LION_LOCAL_STACK: stack,
    LION_FFMPEG: path.join(ffmpeg, 'ffmpeg.exe'), LION_FFPROBE: path.join(ffmpeg, 'ffprobe.exe'),
    LION_EDITOR_EXE: [
      path.join(process.env.LOCALAPPDATA || '', 'JianyingPro','Apps','JianyingPro.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'JianyingPro','JianyingPro.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'CapCut','Apps','CapCut.exe')
    ].find(p=>path.isAbsolute(p)&&existsSync(p)) || '',
    LION_CAPCUT_INSTALLED: process.env.LOCALAPPDATA && existsSync(path.join(process.env.LOCALAPPDATA,'CapCut','Apps','CapCut.exe'))?'1':'0',
    LION_PORTABLE_HERMES_SCRIPT: path.join(root, 'scripts', 'hermes-local.mjs'), LION_HERMES_CLI: node,
    HERMES_HOME: path.join(data, 'hermes'), LION_PORTABLE_MODEL: useHighText ? highTextModel : localModel,
    LION_PORTABLE_MODEL_LOCK: path.join(data, 'model.lock'),
    LION_LLAMA_BIN_DIR: useCuda ? textGpu : llama, LION_MODEL_GPU: useCuda ? '1' : '0',
    LION_VISION_BIN_DIR: useHighVision ? visionGpu : cpuVision ? visionCpu : llama,
    LION_VISION_CPU_BIN_DIR: useHighVision ? visionCpu : llama,
    LION_LOCAL_TEXT_MODEL_ID: useHighText ? 'qwen3-4b-instruct-2507' : 'qwen2.5-1.5b-instruct',
    LION_LOCAL_VISION_MODEL_ID: useHighVision ? (visionModel === highVisionModel ? 'qwen3-vl-4b-instruct' : 'qwen3-vl-2b-instruct') : 'smolvlm2-500m',
    LION_VLM_FILE: useHighVision ? visionModel : 'models/vlm/SmolVLM2-500M-Video-Instruct-Q8_0.gguf',
    LION_VLM_PROJECTOR: useHighVision ? visionProjector : 'models/vlm/mmproj-SmolVLM2-500M-Video-Instruct-Q8_0.gguf',
    ...(cpuVision ? { LION_VISION_CPU_BIN_DIR: visionCpu, LION_VLM_FILE: highVisionModelLite,
      LION_VLM_PROJECTOR: highVisionProjectorLite, LION_LOCAL_VISION_MODEL_ID:'qwen3-vl-2b-instruct' } : {}),
    ...(workerCuda ? { LION_CTRANSLATE2_CUDA: ctranslateCuda } : {}),
    ...(!forceCpu && hardware?.nvencExecutable ? { LION_FFMPEG_NVENC: hardware.nvencExecutable } : {}),
    LION_TTS_ENGINE: 'WINDOWS_SAPI', LION_PORTABLE_MODEL_LOG: path.join(data, 'logs', 'adapter_calls.jsonl'),
    ...(existsSync(path.join(root,'runtime','comfyui'))? { LION_COMFYUI_WORKFLOW: path.join(root, 'core', 'workflows', 'content_factory', 'ugc_txt2img_916.json') }:{}),
    LION_PORTABLE_MODEL_WORK: path.join(data, 'tmp', 'voices'), IMAGEIO_FFMPEG_EXE: path.join(ffmpeg, 'ffmpeg.exe'),
    LIONOS_BUDGET_APPROVED: '0', LION_TEST_FEEDBACK: '0', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
    PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', PYTHONUTF8: '1',
    HUGGINGFACE_HUB_CACHE: path.join(data, 'cache', 'huggingface'),
    MODEL_SCOPE_CACHE: path.join(data, 'cache', 'modelscope'), UV_OFFLINE: '1', PIP_NO_INDEX: '1',
    ...(offline ? { HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
      ALL_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1', LION_EXPLICIT_OFFLINE: '1' } : {}),
  };
}
