import { nearestAlignedFrames, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import { probeVideoFile, swapOutputForVideo } from "./creatorParts.jsx";

// 上传（XHR 进度 + 取消 + 互斥）与视频元数据探测，供创作台各上传入口共用。
export function useCreatorUploads({
  set, creative, showCharacter, submitting,
  firstFrame, lastFrame, setFirstFrame, setLastFrame, setRefs,
  uploadAbortRef, uploadActiveRef, frameTargetRef, setUploadState,
}) {
  const { t } = useI18n();
  const cancelledMessage = t("上传已取消。");
  const applyCharacterVideoMetadata = (metadata) => {
    if (!showCharacter || !metadata?.width || !metadata?.height) return false;
    const size = swapOutputForVideo(metadata.width, metadata.height);
    set({
      customRes: true,
      customWidth: size.width,
      customHeight: size.height,
      aspect: size.aspect,
      ...(metadata.duration > 0
        ? { frames: Math.min(5000, nearestAlignedFrames(metadata.duration * 24)) }
        : {}),
      audio: "forced",
      pins: "",
      keyframeUntil: "",
    });
    toast(
      t("已按参考视频 {width}×{height} · {seconds} 秒设置 {outWidth}×{outHeight} 输出，并将音频设为沿用原声。", {
        width: metadata.width,
        height: metadata.height,
        seconds: Number(metadata.duration || 0).toFixed(1),
        outWidth: size.width,
        outHeight: size.height,
      }),
      "success",
      7000
    );
    return true;
  };

  const cancelUpload = () => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
  };

  // 用 XHR 才能拿到上传进度；fetch 无法感知 2GB 大文件传到哪里。
  const uploadOne = (file, { index = 0, count = 1 } = {}) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    uploadAbortRef.current = xhr;
    xhr.open("POST", `/api/upload?filename=${encodeURIComponent(file.name)}`);
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      setUploadState({
        name: file.name, size: file.size, loaded: event.loaded, total: event.total,
        index, count,
      });
    };
    xhr.onload = () => {
      uploadAbortRef.current = null;
      let payload = null;
      try { payload = JSON.parse(xhr.responseText); } catch { /* handled below */ }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(payload?.error || t("上传失败（HTTP {status}）", { status: xhr.status })));
        return;
      }
      if (!payload || typeof payload.path !== "string") {
        reject(new Error(t("上传失败：服务端返回的格式不对，请检查地址是否正确。")));
        return;
      }
      resolve(payload);
    };
    xhr.onerror = () => {
      uploadAbortRef.current = null;
      reject(new Error(t("上传失败：网络连接中断。")));
    };
    xhr.onabort = () => {
      uploadAbortRef.current = null;
      reject(new Error(cancelledMessage));
    };
    xhr.send(file);
  });

  // 所有上传入口共用：互斥、显示文件大小/进度/当前文件、允许取消。
  const runUpload = async (files, handler) => {
    if (uploadActiveRef.current) {
      toast(t("正在上传素材，请等待完成或取消后再试。"), "warning", 3200);
      return;
    }
    if (submitting) {
      toast(t("任务提交中，请稍后再上传素材。"), "warning", 3200);
      return;
    }
    uploadActiveRef.current = true;
    const list = Array.isArray(files) ? files : [files];
    try {
      for (let i = 0; i < list.length; i += 1) {
        const file = list[i];
        if (!file) continue;
        setUploadState({ name: file.name, size: file.size, loaded: 0, total: file.size, index: i + 1, count: list.length });
        try {
          const payload = await uploadOne(file, { index: i + 1, count: list.length });
          await handler(file, payload);
        } catch (error) {
          if (error.message === cancelledMessage) {
            toast(cancelledMessage, "warning", 2800);
            break;
          }
          toast(t(error.message), "error");
        }
      }
    } finally {
      uploadActiveRef.current = false;
      uploadAbortRef.current = null;
      setUploadState(null);
    }
  };

  const onExtendFile = (file) => {
    if (!file) return;
    runUpload(file, async (item, payload) => {
      set({ extendClip: payload.path, extendClipName: item.name, extendClipUrl: payload.url || "" });
      const isLatent = /\.safetensors$/i.test(item.name || "");
      toast(t(isLatent ? "已添加续写潜变量。" : "已添加续写前续视频。"), "success", 3600);
    });
  };

  const onDubFile = (file) => {
    if (!file) return;
    runUpload(file, async (item, payload) => {
      set({ dub: payload.path, dubName: item.name, dubUrl: payload.url || "" });
      toast(t("已添加配音源视频。"), "success", 3600);
    });
  };

  const onUpscaleFile = (file) => {
    if (!file) return;
    runUpload(file, async (item, payload) => {
      set({
        upscaleSource: payload.path,
        upscaleSourceName: item.name,
        upscaleSourceKind: payload.kind === "video" ? "video" : "image",
        upscaleSourceUrl: payload.url || "",
        upscaleSourceSize: payload.size || 0,
      });
      toast(t("已添加超分源文件。"), "success", 3200);
    });
  };

  const onLocalAsset = (file, field) => {
    if (!file) return;
    runUpload(file, async (item, payload) => {
      set({ [field]: payload.path });
      toast(t(field === "canvas" ? "已添加画布素材。" : "已添加遮罩素材。"), "success", 3200);
    });
  };

  const onFiles = (fileList, frameSetter = null) => {
    runUpload([...fileList], async (file, payload) => {
      const ext = file.name.split(".").pop().toLowerCase();
      const kind = /^(mp4|mov|webm|mkv)$/.test(ext) ? "video"
        : /^(wav|mp3|flac|ogg|m4a)$/.test(ext) ? "audio" : "image";
      if (creative.mode === "fl2va" && kind === "image") {
        const target = frameSetter || frameTargetRef.current;
        frameTargetRef.current = null;
        const item = { path: payload.path, url: payload.url, name: file.name };
        if (target) target(item);
        else if (!firstFrame) setFirstFrame(item);
        else if (!lastFrame) setLastFrame(item);
      } else {
        let metadata = null;
        if (kind === "video" && showCharacter) {
          metadata = await probeVideoFile(file);
          applyCharacterVideoMetadata(metadata);
        }
        setRefs((prev) => [...prev, {
          path: payload.path,
          url: payload.url,
          name: file.name,
          kind,
          ...(metadata?.width && metadata?.height
            ? { width: metadata.width, height: metadata.height, duration: metadata.duration }
            : {}),
        }]);
      }
    });
  };

  return {
    applyCharacterVideoMetadata,
    cancelUpload,
    runUpload,
    onExtendFile,
    onDubFile,
    onUpscaleFile,
    onLocalAsset,
    onFiles,
  };
}
