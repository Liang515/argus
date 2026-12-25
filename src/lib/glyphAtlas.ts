import type { WebglAddon } from "@xterm/addon-webgl";

/** 用到的 addon-webgl 0.19 內部欄位（公開 API 沒有「重新載入貼圖」）。 */
interface WebglInternals {
  _renderer?: {
    _glyphRenderer?: { value?: { _atlasTextures?: { version: number }[] } };
  };
}

/**
 * 修補 addon-webgl 0.19 的亂碼：各分頁共用的字形圖集滿 16 頁後會把 4 頁合併成 1 頁並重新編號，
 * 但是否重新上傳貼圖只比對版本號，而每張合併頁的版本都是 1，第二次合併起就會拿舊貼圖畫字。
 *
 * 合併時（事件會轉發給每個分頁）同步把貼圖標成過期，同一幀就會重新上傳；
 * 但這一幀裡先算好的字仍指向舊位置，所以還要請呼叫端在下一幀整個重畫。
 * 不能用 clearTextureAtlas()：它清掉共用的圖集，卻只重畫呼叫的那個分頁。
 *
 * 上游 0.20 已修正，升級後可以移除這個檔案。
 */
export function repairAtlasAfterMerge(
  webgl: Pick<WebglAddon, "onRemoveTextureAtlasCanvas">,
  redraw: () => void,
  nextFrame: (callback: () => void) => void = (callback) => {
    requestAnimationFrame(callback);
  },
) {
  let scheduled = false;
  return webgl.onRemoveTextureAtlasCanvas(() => {
    const textures = (webgl as unknown as WebglInternals)._renderer?._glyphRenderer?.value
      ?._atlasTextures;
    for (const texture of textures ?? []) texture.version = -1;
    // 一次合併會送出 4 次事件，只重畫一次
    if (scheduled) return;
    scheduled = true;
    nextFrame(() => {
      scheduled = false;
      redraw();
    });
  });
}
